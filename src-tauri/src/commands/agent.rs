//! The desktop application owns the single-session local pipe and all disk I/O.
use super::sync::SyncMainWindow;
use crate::agent_protocol::{self, Request, MAX_REPLY, MAX_REQUEST};
use crate::domain::error::AppError;
use crate::services::{
    agent_notes::{revoked, Access, Grant},
    background::run_blocking,
};
use crate::state::AppState;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::AsyncReadExt,
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    time::timeout,
};

struct Session {
    grant: Arc<Grant>,
    task: tauri::async_runtime::JoinHandle<()>,
}
#[derive(Default)]
pub(crate) struct AgentAccess(Mutex<Option<Session>>);
impl AgentAccess {
    fn grant(&self) -> Option<Arc<Grant>> {
        self.0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .map(|s| s.grant.clone())
    }
    fn active(&self, id: &str) -> bool {
        self.grant().is_some_and(|grant| grant.access.session == id)
    }
    pub fn revoke(&self) {
        if let Some(session) = self.0.lock().unwrap_or_else(|p| p.into_inner()).take() {
            session.task.abort();
        }
    }
    fn remove(&self, session: &str) {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if slot
            .as_ref()
            .is_some_and(|s| s.grant.access.session == session)
        {
            if let Some(s) = slot.take() {
                s.task.abort();
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn agent_status(
    _caller: SyncMainWindow,
    app: AppHandle,
) -> Result<Option<Access>, AppError> {
    run_blocking("agent_status", move || {
        let state = app.state::<AppState>();
        let Some(grant) = state.agent.grant() else {
            return Ok(None);
        };
        if !is_current(&state, &grant)
            || state
                .workspace_scope_for(Some(&grant.access.workspace_id))
                .and_then(|scope| grant.checked(&scope.root))
                .is_err()
        {
            state.agent.remove(&grant.access.session);
            return Ok(None);
        }
        Ok(Some(grant.access.clone()))
    })
    .await
}

fn is_current(state: &AppState, grant: &Grant) -> bool {
    !state.quit.is_active()
        && state.agent.active(&grant.access.session)
        && state.current_workspace_id().as_ref() == Some(&grant.access.workspace_id)
}

#[tauri::command]
pub(crate) async fn agent_enable(
    _caller: SyncMainWindow,
    app: AppHandle,
    workspace_id: String,
    expected_workspace_root: String,
    folder: String,
    allow_create: bool,
) -> Result<Access, AppError> {
    let target = app.clone();
    let grant = run_blocking("agent_enable", move || {
        let state = target.state::<AppState>();
        if workspace_id.is_empty()
            || expected_workspace_root.trim().is_empty()
            || state.current_workspace_id().as_ref() != Some(&workspace_id)
        {
            return Err(revoked());
        }
        let scope = state.workspace_scope_for(Some(&workspace_id))?;
        super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
        Grant::new(&scope.root, workspace_id, folder, allow_create)
    })
    .await?;
    let state = app.state::<AppState>();
    let mut slot = state.agent.0.lock().unwrap_or_else(|p| p.into_inner());
    if slot.is_some() {
        return Err(AppError::invalid_argument("请先撤销旧授权"));
    }
    if state.quit.is_active()
        || state.current_workspace_id().as_ref() != Some(&grant.access.workspace_id)
    {
        return Err(revoked());
    }
    if !std::env::current_exe()?
        .with_file_name("quicknote-cli.exe")
        .is_file()
    {
        return Err(AppError::invalid_argument(
            "缺少配套的 quicknote-cli.exe，请使用完整安装包或便携包",
        ));
    }
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .max_instances(1)
        .create(agent_protocol::endpoint()?)
        .map_err(|_| AppError::internal("本机连接暂不可用，请稍后重试"))?;
    let info = grant.access.clone();
    let grant = Arc::new(grant);
    let task = tauri::async_runtime::spawn(serve(app.clone(), server, grant.clone()));
    *slot = Some(Session { grant, task });
    Ok(info)
}

#[tauri::command]
pub(crate) fn agent_revoke(_caller: SyncMainWindow, state: tauri::State<'_, AppState>) {
    state.agent.revoke();
}

async fn serve(app: AppHandle, mut pipe: NamedPipeServer, grant: Arc<Grant>) {
    loop {
        if pipe.connect().await.is_err() {
            break;
        }
        if agent_protocol::check_peer(&pipe, true).is_ok() {
            if let Ok(Ok(data)) = timeout(
                Duration::from_secs(8),
                agent_protocol::read_frame(&mut pipe, MAX_REQUEST),
            )
            .await
            {
                let response = match serde_json::from_slice::<Request>(&data) {
                    Ok(request) => execute(app.clone(), grant.clone(), request).await,
                    Err(_) => Err(AppError::invalid_argument("不支持此命令")),
                };
                let message = match response {
                    Ok(data) => json!({"ok":true,"data":data}),
                    Err(error) => {
                        json!({"ok":false,"error":{"code":error.code,"message":error.message}})
                    }
                };
                let bytes = message.to_string();
                let body = if bytes.len() <= MAX_REPLY {
                    bytes.as_bytes()
                } else {
                    br#"{"ok":false,"error":{"code":"REPLY_TOO_LARGE","message":"Response exceeds output limit"}}"#
                };
                let _result = timeout(Duration::from_secs(8), async {
                    agent_protocol::send_frame(&mut pipe, body, MAX_REPLY).await?;
                    pipe.read_u8().await
                })
                .await;
            }
        }
        if pipe.disconnect().is_err() || !is_current(&app.state::<AppState>(), &grant) {
            break;
        }
    }
    let state = app.state::<AppState>();
    state.agent.remove(&grant.access.session);
    let _ = app.emit("quicknote-agent-closed", ());
}

async fn execute(app: AppHandle, grant: Arc<Grant>, request: Request) -> Result<Value, AppError> {
    run_blocking("agent_request", move || {
        let state = app.state::<AppState>();
        let current = || is_current(&state, &grant);
        if !current() {
            return Err(revoked());
        }
        let scope = state.workspace_scope_for(Some(&grant.access.workspace_id))?;
        let capture = matches!(request, Request::Capture { .. });
        let _repo = state.repo_locks.try_acquire(scope.root.path())?;
        let lock = state.note_locks.for_path(scope.root.path());
        let _files = capture.then(|| lock.lock().unwrap_or_else(|p| p.into_inner()));
        let data = grant.apply(&scope.root, request, current)?;
        if capture {
            crate::services::search::invalidate(&scope.partition);
            if app.emit("quicknote-workspace-changed", ()).is_err() {
                log::warn!("新建笔记后未能通知主窗口刷新");
            }
        }
        Ok(data)
    })
    .await
}

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::domain::error::AppError;
use crate::services::{
    background::run_blocking,
    note_files::{self, Copies, DropPlan, FilePlan},
};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

#[derive(Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    workspace_id: String,
    workspace_root: String,
    note_path: String,
}
struct Drop {
    ticket: String,
    paths: Vec<PathBuf>,
    expires: Instant,
    approved: Option<(Target, Option<String>, DropPlan)>,
    copies: Option<Copies>,
}
#[derive(Default)]
pub struct Drops(Mutex<Option<Drop>>);

#[derive(Clone, Serialize)]
struct NativeDrop {
    ticket: String,
    x: f64,
    y: f64,
}

pub(crate) fn stage(app: &AppHandle, paths: &[PathBuf], x: f64, y: f64) {
    let Some(drops) = app.try_state::<Drops>() else {
        return;
    };
    let mut pending = drops.0.lock().unwrap_or_else(|e| e.into_inner());
    if pending
        .as_ref()
        .is_some_and(|drop| drop.approved.is_some() && drop.expires > Instant::now())
    {
        return;
    }
    let ticket = uuid::Uuid::new_v4().to_string();
    *pending = Some(Drop {
        ticket: ticket.clone(),
        paths: paths
            .iter()
            .take(note_files::MAX_BATCH + 1)
            .cloned()
            .collect(),
        expires: Instant::now() + Duration::from_secs(600),
        approved: None,
        copies: None,
    });
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        "quicknote-attachment-drop",
        NativeDrop { ticket, x, y },
    );
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Preview,
    Copy,
    Commit,
    Discard,
}
#[tauri::command]
pub async fn note_attachment_drop(
    app: AppHandle,
    window: WebviewWindow,
    ticket: String,
    action: Action,
    target: Target,
) -> Result<Vec<FilePlan>, AppError> {
    if window.label() != "main" {
        return Err(AppError::invalid_argument("请在工作区笔记中插入附件"));
    }
    run_blocking("note_attachment_drop", move || {
        let stale = || AppError::invalid_argument("附件选择已变化，请重新拖入");
        let drops = app.state::<Drops>();
        let mut pending = drops.0.lock().unwrap_or_else(|e| e.into_inner());
        let drop = pending
            .as_mut()
            .filter(|d| d.ticket == ticket)
            .ok_or_else(stale)?;
        if let Some((original, _, _)) = &drop.approved {
            if *original != target {
                return Err(stale());
            }
        }
        if action == Action::Discard {
            if let Some(copies) = drop.copies.take() {
                copies.discard()?;
            }
            *pending = None;
            return Ok(Vec::new());
        }
        if action == Action::Commit {
            if drop.copies.is_none() {
                return Err(stale());
            }
            *pending = None;
            return Ok(Vec::new());
        }
        if drop.expires < Instant::now()
            || drop.copies.is_some()
            || target.workspace_root.trim().is_empty()
        {
            return Err(stale());
        }
        let state = app.state::<AppState>();
        let initial = state.workspace_root_by_id(&target.workspace_id)?;
        let _repo = state.repo_locks.try_acquire(initial.path())?;
        let lock = state.note_locks.for_path(initial.path());
        let _writing = lock.lock().unwrap_or_else(|e| e.into_inner());
        let scope = state.workspace_scope_for(Some(&target.workspace_id))?;
        if scope.root.path() != initial.path() || state.quit.is_active() {
            return Err(stale());
        }
        super::notes::ensure_expected_root(scope.root.path(), Some(&target.workspace_root))?;
        let team = crate::services::team_sync::load_binding(
            &state.workspace_dir(super::team_sync::TEAM_SYNC_DIR, &scope.partition),
        )?
        .map(|binding| binding.id);
        // A team binding maps the whole local root into ONE remote subtree. Its
        // local inclusion rules are independent of a previous whole-repo selection.
        let folders = if team.is_some() {
            None
        } else {
            crate::services::sync::load_folder_scope(&state.data_dir, &scope.partition)?
        };
        if action == Action::Preview {
            let plan = note_files::preview(
                &scope.root,
                &target.note_path,
                &drop.paths,
                folders.as_deref(),
            )?;
            let files = plan.files.clone();
            drop.approved = Some((target, team, plan));
            return Ok(files);
        }
        let (_, approved_team, plan) = drop.approved.as_ref().ok_or_else(stale)?;
        if *approved_team != team {
            return Err(stale());
        }
        drop.copies = Some(note_files::apply(
            &scope.root,
            &target.note_path,
            &drop.paths,
            folders.as_deref(),
            plan,
        )?);
        Ok(plan.files.clone())
    })
    .await
}

//! Vault IPC is main-window only. No caller can choose a database path or
//! obtain the whole decrypted database. Scope is checked again after the KDF.
use serde::{Deserialize, Serialize};
use tauri::{Manager, State, WebviewWindow};
use zeroize::{ZeroizeOnDrop, Zeroizing};

use crate::domain::error::AppError;
use crate::services::background::run_blocking;
use crate::services::vault::{self, Change, Edit, View};
use crate::services::{sync, team_sync};
use crate::state::{AppState, WorkspaceScope};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    workspace_id: String,
    expected_workspace_root: String,
}

#[derive(Deserialize)]
pub(crate) struct Auth {
    #[serde(flatten)]
    target: Target,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    #[serde(flatten)]
    target: Target,
    session_id: String,
}

#[derive(Deserialize)]
pub(crate) struct Entry {
    #[serde(flatten)]
    session: Session,
    id: String,
}

#[derive(Deserialize)]
pub(crate) struct Save {
    #[serde(flatten)]
    session: Session,
    #[serde(flatten)]
    edit: Edit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Lock {
    session_id: String,
}

#[derive(Serialize)]
pub(crate) struct Status {
    exists: bool,
    selective: bool,
}

#[derive(Serialize, ZeroizeOnDrop)]
pub(crate) struct Notes {
    notes: String,
}

#[derive(Serialize, ZeroizeOnDrop)]
pub(crate) struct Secret {
    secret: String,
}

fn main_only(label: &str) -> Result<(), AppError> {
    if label != "main" {
        return Err(vault::locked());
    }
    Ok(())
}

impl Target {
    fn scope(&self, state: &AppState) -> Result<WorkspaceScope, AppError> {
        if self.workspace_id.is_empty()
            || self.expected_workspace_root.trim().is_empty()
            || state.current_workspace_id().as_deref() != Some(&self.workspace_id)
            || state.quit.is_active()
        {
            return Err(vault::locked());
        }
        let scope = state
            .workspace_scope_for(Some(&self.workspace_id))
            .map_err(|_| vault::changed())?;
        super::notes::ensure_expected_root(scope.root.path(), Some(&self.expected_workspace_root))
            .map_err(|_| vault::changed())?;
        Ok(scope)
    }
}

fn selective(state: &AppState, scope: &WorkspaceScope) -> Result<bool, AppError> {
    let team = state.workspace_dir(super::team_sync::TEAM_SYNC_DIR, &scope.partition);
    Ok(team_sync::load_binding(&team)?.is_none()
        && sync::load_folder_scope(&state.data_dir, &scope.partition)?.is_some())
}

async fn dispatch<T: Send + 'static>(
    window: WebviewWindow,
    target: Target,
    action: impl FnOnce(&AppState, &WorkspaceScope, &dyn Fn() -> Result<(), AppError>) -> Result<T, AppError>
        + Send
        + 'static,
) -> Result<T, AppError> {
    main_only(window.label())?;
    run_blocking("vault", move || {
        let state = window.state::<AppState>();
        let scope = target.scope(&state)?;
        let _repo = state.repo_locks.try_acquire(scope.root.path())?;
        let write_lock = state.note_locks.for_path(scope.root.path());
        let _guard = write_lock.lock().map_err(|_| vault::locked())?;
        let current = || {
            if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
                return Err(vault::locked());
            }
            if target.scope(&state)?.root.path() != scope.root.path() {
                return Err(vault::changed());
            }
            Ok(())
        };
        current()?;
        action(&state, &scope, &current)
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_status(window: WebviewWindow, input: Target) -> Result<Status, AppError> {
    dispatch(window, input, |state, scope, _| {
        Ok(Status {
            exists: vault::exists(&scope.root)?,
            selective: selective(state, scope)?,
        })
    })
    .await
}

async fn authenticate(window: WebviewWindow, input: Auth, create: bool) -> Result<View, AppError> {
    let password = Zeroizing::new(input.password);
    dispatch(window, input.target, move |state, scope, current| {
        if create && selective(state, scope)? {
            return Err(AppError::invalid_argument(
                "选择性同步不包含根目录，请切回全部目录后创建保险库",
            ));
        }
        state.vault.open(scope, password, create, current)
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_create(window: WebviewWindow, input: Auth) -> Result<View, AppError> {
    authenticate(window, input, true).await
}

#[tauri::command]
pub(crate) async fn vault_unlock(window: WebviewWindow, input: Auth) -> Result<View, AppError> {
    authenticate(window, input, false).await
}

#[tauri::command]
pub(crate) fn vault_lock(
    window: WebviewWindow,
    state: State<'_, AppState>,
    input: Lock,
) -> Result<(), AppError> {
    main_only(window.label())?;
    state.vault.close(&input.session_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn vault_touch(window: WebviewWindow, input: Session) -> Result<(), AppError> {
    dispatch(window, input.target, move |state, scope, _| {
        state.vault.touch(scope, &input.session_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_read(window: WebviewWindow, input: Entry) -> Result<Notes, AppError> {
    dispatch(window, input.session.target, move |state, scope, _| {
        Ok(Notes {
            notes: state
                .vault
                .notes(scope, &input.session.session_id, &input.id)?,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_reveal(window: WebviewWindow, input: Entry) -> Result<Secret, AppError> {
    dispatch(window, input.session.target, move |state, scope, _| {
        Ok(Secret {
            secret: state
                .vault
                .reveal(scope, &input.session.session_id, &input.id)?,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_copy(window: WebviewWindow, input: Entry) -> Result<(), AppError> {
    #[cfg(windows)]
    let owner = window.hwnd().map_err(|_| vault::locked())?.0 as usize;
    #[cfg(not(windows))]
    let owner = 0;
    dispatch(window, input.session.target, move |state, scope, _| {
        state
            .vault
            .copy(scope, &input.session.session_id, &input.id, owner)
    })
    .await
}

#[tauri::command]
pub(crate) async fn vault_upsert(window: WebviewWindow, input: Save) -> Result<View, AppError> {
    dispatch(
        window,
        input.session.target,
        move |state, scope, current| {
            state.vault.update(
                scope,
                &input.session.session_id,
                Change::Save(input.edit),
                current,
            )
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn vault_delete(window: WebviewWindow, input: Entry) -> Result<View, AppError> {
    dispatch(
        window,
        input.session.target,
        move |state, scope, current| {
            state.vault.update(
                scope,
                &input.session.session_id,
                Change::Delete(input.id),
                current,
            )
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_other_windows_and_requires_explicit_target_on_edits() {
        assert!(main_only("main").is_ok());
        for label in ["quick-capture", "external-17", "main-copy", ""] {
            assert!(main_only(label).is_err());
        }
        let mut fields = serde_json::json!({
            "sessionId":"synthetic", "workspaceId":"local-A",
            "expectedWorkspaceRoot":"C:/synthetic", "id":null,
            "title":"Example", "username":"test", "secret":"fixture-only", "notes":""
        });
        let save: Save = serde_json::from_value(fields.clone()).unwrap();
        assert_eq!(save.session.target.workspace_id, "local-A");
        assert_eq!(save.session.session_id, "synthetic");
        assert!(save.edit.secret.is_some());
        fields
            .as_object_mut()
            .unwrap()
            .remove("expectedWorkspaceRoot");
        assert!(serde_json::from_value::<Save>(fields).is_err());
    }
}

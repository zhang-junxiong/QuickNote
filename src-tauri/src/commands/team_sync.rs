use std::path::Path;

use tauri::State;

use crate::domain::error::{AppError, ErrorCode};
use crate::git::{auth::GitAuth, sync as git_sync, team_objects::validate_scope};
use crate::services::team_sync::{self, TeamBinding, TeamContext, TeamPreview, TeamResult};
use crate::state::{AppState, WorkspaceScope};

use super::sync::SyncMainWindow;

pub(super) const TEAM_SYNC_DIR: &str = "team-sync";

fn binding_changed() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "团队同步绑定已更改，请重新打开同步设置",
    )
}

pub(super) fn require_whole_mode(state: &AppState, partition: &str) -> Result<(), AppError> {
    team_sync::require_whole_mode(&state.workspace_dir(TEAM_SYNC_DIR, partition))
}

fn workspace_at_root(
    state: &AppState,
    workspace_id: &str,
    expected_root: &str,
) -> Result<WorkspaceScope, AppError> {
    if workspace_id.trim().is_empty() {
        return Err(AppError::invalid_argument("工作区 ID 不能为空"));
    }
    if expected_root.trim().is_empty() {
        return Err(AppError::invalid_argument("请确认团队同步的工作区目录"));
    }
    let scope = state.workspace_scope_for(Some(workspace_id))?;
    super::notes::ensure_expected_root(scope.root.path(), Some(expected_root))?;
    Ok(scope)
}

fn load_expected_binding(directory: &Path, binding_id: &str) -> Result<TeamBinding, AppError> {
    team_sync::load_binding(directory)?
        .filter(|binding| binding.id == binding_id)
        .ok_or_else(binding_changed)
}

async fn resolve_bound_auth(state: &AppState, binding: &TeamBinding) -> Result<GitAuth, AppError> {
    let (login, repository, auth) = state
        .cloud
        .resolve_gitee_team_context(
            &binding.account_id,
            &binding.owner,
            &binding.repository,
            Some(&binding.repository_id),
        )
        .await?;
    if login != binding.account_login || repository.clone_url_https != binding.remote_url {
        return Err(binding_changed());
    }
    Ok(auth)
}

fn require_complete_wiki(state: &AppState, scope: &WorkspaceScope) -> Result<(), AppError> {
    super::wiki::require_complete_publications(&state.workspace_dir("wiki", &scope.partition))
}

#[tauri::command]
pub fn team_sync_binding(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Option<TeamBinding>, AppError> {
    if workspace_id.trim().is_empty() {
        return Err(AppError::invalid_argument("工作区 ID 不能为空"));
    }
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    team_sync::load_binding(&state.workspace_dir(TEAM_SYNC_DIR, &scope.partition))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn team_sync_bind(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    account_id: String,
    owner: String,
    repository: String,
    branch: String,
    remote_directory: String,
    expected_binding_id: Option<String>,
    expected_repository_id: Option<String>,
) -> Result<TeamBinding, AppError> {
    let scope = workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let _permit = state.sync_policy.begin_exclusive(&scope.partition, false)?;
    let _repo = state.repo_locks.try_acquire(scope.root.path())?;
    workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let data = state.workspace_dir(TEAM_SYNC_DIR, &scope.partition);
    let previous = team_sync::load_binding(&data)?;
    if expected_repository_id.is_some()
        && (previous.is_some()
            || state.cloud.get_binding(&scope.partition).is_some()
            || state
                .effective_config_for(Some(&scope.id))
                .gitee_remote_url
                .is_some()
            || git_sync::is_repository(scope.root.path()))
    {
        return Err(AppError::invalid_argument(
            "本地目录已有绑定或 Git 仓库，请重新选择",
        ));
    }
    if previous.as_ref().map(|binding| binding.id.as_str()) != expected_binding_id.as_deref() {
        return Err(binding_changed());
    }
    let branch = branch.trim().to_string();
    git_sync::validate_branch(&branch)?;
    validate_scope(&remote_directory)?;
    let (account_login, repository, auth) = state
        .cloud
        .resolve_gitee_team_context(
            &account_id,
            owner.trim(),
            repository.trim(),
            expected_repository_id.as_deref(),
        )
        .await?;
    let binding = TeamBinding {
        id: uuid::Uuid::new_v4().to_string(),
        account_id,
        account_login,
        repository_id: repository.provider_repo_id,
        owner: repository.owner,
        repository: repository.name,
        branch,
        remote_directory,
        remote_url: repository.clone_url_https,
    };
    team_sync::verify_destination(&data, &binding, &auth).await?;
    workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    state
        .cloud
        .require_current_gitee_team_auth(&binding.account_id, &auth)?;
    let current = team_sync::load_binding(&data)?;
    if current.as_ref().map(|binding| binding.id.as_str()) != expected_binding_id.as_deref() {
        return Err(binding_changed());
    }
    team_sync::save_binding(&data, &binding)?;
    Ok(binding)
}

#[tauri::command]
pub fn team_sync_unbind(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    binding_id: String,
) -> Result<(), AppError> {
    let scope = workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let _permit = state.sync_policy.begin_exclusive(&scope.partition, false)?;
    let _repo = state.repo_locks.try_acquire(scope.root.path())?;
    workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let data = state.workspace_dir(TEAM_SYNC_DIR, &scope.partition);
    load_expected_binding(&data, &binding_id)?;
    team_sync::unbind(&data)
}

#[tauri::command]
pub async fn team_sync_preview(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    binding_id: String,
    decisions: Option<team_sync::Decisions>,
) -> Result<TeamPreview, AppError> {
    let scope = workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let _permit = state.sync_policy.begin_exclusive(&scope.partition, false)?;
    let _repo = state.repo_locks.try_acquire(scope.root.path())?;
    workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let directory = state.workspace_dir(TEAM_SYNC_DIR, &scope.partition);
    let binding = load_expected_binding(&directory, &binding_id)?;
    let result = async {
        require_complete_wiki(&state, &scope)?;
        let auth = resolve_bound_auth(&state, &binding).await?;
        workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
        state
            .cloud
            .require_current_gitee_team_auth(&binding.account_id, &auth)?;
        team_sync::preview(
            TeamContext {
                directory: &directory,
                root: &scope.root,
                binding: &binding,
                auth: &auth,
                data_dir: &state.data_dir,
                partition: &scope.partition,
            },
            decisions.as_ref(),
        )
        .await
    }
    .await;
    team_sync::activity::preview(&directory, &binding, result)
}

#[tauri::command]
pub async fn team_sync_execute(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    binding_id: String,
    expected_revision: String,
    decisions: Option<team_sync::Decisions>,
) -> Result<TeamResult, AppError> {
    if expected_revision.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "请先生成并确认当前团队同步预览",
        ));
    }
    let scope = workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let permit = state.sync_policy.begin_exclusive(&scope.partition, true)?;
    let _repo = state.repo_locks.try_acquire(scope.root.path())?;
    workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
    let directory = state.workspace_dir(TEAM_SYNC_DIR, &scope.partition);
    let binding = load_expected_binding(&directory, &binding_id)?;
    let result = async {
        require_complete_wiki(&state, &scope)?;
        let auth = resolve_bound_auth(&state, &binding).await?;
        let reverify = || {
            let current = workspace_at_root(&state, &workspace_id, &expected_workspace_root)?;
            require_complete_wiki(&state, &current)?;
            let active = load_expected_binding(&directory, &binding_id)?;
            if active.account_id != binding.account_id
                || active.account_login != binding.account_login
                || active.repository_id != binding.repository_id
                || active.owner != binding.owner
                || active.repository != binding.repository
                || active.remote_url != binding.remote_url
                || active.branch != binding.branch
                || active.remote_directory != binding.remote_directory
            {
                return Err(binding_changed());
            }
            state
                .cloud
                .require_current_gitee_team_auth(&binding.account_id, &auth)
        };
        reverify()?;
        let cancel = permit.cancel_signal()?;
        let note_locks = state.note_locks.for_path(scope.root.path());
        team_sync::execute(
            TeamContext {
                directory: &directory,
                root: &scope.root,
                binding: &binding,
                auth: &auth,
                data_dir: &state.data_dir,
                partition: &scope.partition,
            },
            &expected_revision,
            decisions.as_ref(),
            &cancel,
            &note_locks,
            reverify,
        )
        .await
    }
    .await;
    team_sync::activity::executed(&directory, &binding, result)
}

use super::sync::SyncMainWindow;
use super::team_sync::require_whole_mode;
use tauri::State;

use crate::cloud::model::{
    CloudAccountDto, CloudBindingDto, CloudBindingResult, CloudLoginPoll, CloudLoginStart,
    CloudOrganizationDto, CloudProviderInfo, CloudRepositoryDto, CloudRepositoryPage,
    CloudSyncStatus, CreateCloudRepositoryRequest,
};
use crate::domain::dto::WorkspaceSyncMode;
use crate::domain::error::AppError;
use crate::state::AppState;

#[tauri::command]
pub fn cloud_list_providers(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
) -> Vec<CloudProviderInfo> {
    state.cloud.list_providers()
}

#[tauri::command]
pub async fn cloud_add_gitee_account(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    token: String,
) -> Result<CloudAccountDto, AppError> {
    state.cloud.add_gitee_account(token).await
}

#[tauri::command]
pub async fn cloud_begin_github_login(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
) -> Result<CloudLoginStart, AppError> {
    state.cloud.begin_login().await
}

#[tauri::command]
pub async fn cloud_poll_github_login(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<CloudLoginPoll, AppError> {
    state.cloud.poll_login(&session_id).await
}

#[tauri::command]
pub async fn cloud_cancel_github_login(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), AppError> {
    state.cloud.cancel_login(&session_id).await;
    Ok(())
}

#[tauri::command]
pub fn cloud_list_accounts(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
) -> Vec<CloudAccountDto> {
    state.cloud.list_accounts()
}

#[tauri::command]
pub fn cloud_logout_account(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), AppError> {
    state.cloud.logout(&account_id)
}

#[tauri::command]
pub async fn cloud_list_repositories(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    account_id: String,
    page: Option<u32>,
    per_page: Option<u32>,
    search: Option<String>,
    workspace_id: Option<String>,
) -> Result<CloudRepositoryPage, AppError> {
    let (_scope, _permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    state
        .cloud
        .list_repositories(
            &account_id,
            page.unwrap_or(1),
            per_page.unwrap_or(50),
            search.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn cloud_list_organizations(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    account_id: String,
    workspace_id: Option<String>,
) -> Result<Vec<CloudOrganizationDto>, AppError> {
    let (_scope, _permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    state.cloud.list_organizations(&account_id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn cloud_repository_choices(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    account_id: String,
    owner: String,
    repo: String,
    repository_id: String,
    branch: Option<String>,
) -> Result<Vec<String>, AppError> {
    let (scope, _permit) = state.begin_remote_workspace(Some(&workspace_id), false)?;
    super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
    let (_, repository, auth) = state
        .cloud
        .selected_repository_auth(&account_id, &owner, &repo, &repository_id)
        .await?;
    let url = repository.clone_url_https;
    match branch {
        None => {
            crate::services::background::run_blocking("list_remote_branches", move || {
                Ok(crate::git::sync::remote_info(&url, Some(&auth))?.branches)
            })
            .await
        }
        Some(branch) => {
            let host = if repository.provider == "github" {
                "github.com"
            } else {
                "gitee.com"
            };
            let transport = crate::git::team_transport::TeamTransport::for_host(&url, &auth, host)?;
            let pack = transport.fetch_branch(&branch, None).await?;
            let parent = state.data_dir.clone();
            crate::services::background::run_blocking("list_remote_folders", move || {
                let objects = crate::git::team_objects::TeamObjectRepo::new(&parent)?;
                objects.accept_metadata_pack(pack.bytes, &pack.head)?;
                objects.directory_choices(&pack.head)
            })
            .await
        }
    }
}

#[tauri::command]
pub async fn cloud_create_repository(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    account_id: String,
    request: CreateCloudRepositoryRequest,
    workspace_id: Option<String>,
) -> Result<CloudRepositoryDto, AppError> {
    let (_scope, _permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    state.cloud.create_repository(&account_id, &request).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Keep the existing flat Tauri payload for repository binding.
pub async fn cloud_bind_workspace(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    account_id: String,
    owner: String,
    repo: String,
    branch: String,
    overwrite: Option<bool>,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
    expected_repository_id: Option<String>,
    initial_folder: Option<String>,
) -> Result<CloudBindingResult, AppError> {
    let (scope, _permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    if let Some(root) = expected_workspace_root.as_deref() {
        super::notes::ensure_expected_root(scope.root.path(), Some(root))?;
    }
    require_whole_mode(&state, &scope.partition)?;
    if state
        .effective_config_for(Some(&scope.id))
        .gitee_remote_url
        .is_some()
    {
        return Err(AppError::invalid_argument(
            "请先断开此工作区的旧 Gitee PAT 远端，再绑定云端仓库",
        ));
    }
    let _guard = state.repo_locks.try_acquire(scope.root.path())?;
    let bind = state.cloud.bind_workspace(
        &scope.root,
        &scope.partition,
        &account_id,
        &owner,
        &repo,
        &branch,
        overwrite.unwrap_or(false),
        expected_repository_id.as_deref(),
    );
    if expected_repository_id.is_none() {
        if initial_folder.is_some() {
            return Err(AppError::invalid_argument("请先选择要接入的仓库"));
        }
        return bind.await;
    }
    if overwrite == Some(true)
        || expected_workspace_root.is_none()
        || state.cloud.get_binding(&scope.partition).is_some()
        || crate::git::sync::is_repository(scope.root.path())
    {
        return Err(AppError::invalid_argument(
            "本地目录已有绑定或 Git 仓库，请重新选择",
        ));
    }
    super::wiki::require_complete_publications(&state.workspace_dir("wiki", &scope.partition))?;
    crate::services::sync::bind_with_initial_scope(
        scope.root.path(),
        &state.data_dir,
        &scope.partition,
        initial_folder,
        bind,
    )
    .await
}

#[tauri::command]
pub fn cloud_get_binding(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Option<CloudBindingDto>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    Ok(state.cloud.get_binding(&scope.partition))
}

#[tauri::command]
pub fn cloud_binding_status(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<CloudSyncStatus, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    Ok(state.cloud.binding_summary(&scope.partition))
}

#[tauri::command]
pub fn cloud_unbind_workspace(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<bool, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    if state.cloud.get_binding(&scope.partition).is_some()
        && state
            .effective_config_for(Some(&scope.id))
            .gitee_remote_url
            .is_some()
    {
        // Mixed historical data must not silently resume the legacy remote.
        state
            .sync_policy
            .set_mode(&scope.partition, WorkspaceSyncMode::Disabled, || {
                require_whole_mode(&state, &scope.partition)
            })?;
    }
    state.sync_policy.while_idle(&scope.partition, || {
        require_whole_mode(&state, &scope.partition)?;
        state.cloud.unbind_workspace(&scope.partition)
    })
}

use tauri::State;

use crate::cloud::model::{
    CloudAccountDto, CloudBindingDto, CloudBindingResult, CloudLoginPoll, CloudLoginStart,
    CloudOrganizationDto, CloudProviderInfo, CloudRepositoryDto, CloudRepositoryPage,
    CloudSyncStatus, CreateCloudRepositoryRequest,
};
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::state::AppState;

#[tauri::command]
pub fn cloud_list_providers(state: State<'_, AppState>) -> Vec<CloudProviderInfo> {
    vec![state.cloud.provider_info()]
}

#[tauri::command]
pub async fn cloud_begin_github_login(
    state: State<'_, AppState>,
) -> Result<CloudLoginStart, AppError> {
    state.cloud.begin_login().await
}

#[tauri::command]
pub async fn cloud_poll_github_login(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<CloudLoginPoll, AppError> {
    state.cloud.poll_login(&session_id).await
}

#[tauri::command]
pub async fn cloud_cancel_github_login(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), AppError> {
    state.cloud.cancel_login(&session_id).await;
    Ok(())
}

#[tauri::command]
pub fn cloud_list_accounts(state: State<'_, AppState>) -> Vec<CloudAccountDto> {
    state.cloud.list_accounts()
}

#[tauri::command]
pub fn cloud_logout_account(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), AppError> {
    state.cloud.logout(&account_id)
}

#[tauri::command]
pub async fn cloud_list_repositories(
    state: State<'_, AppState>,
    account_id: String,
    page: Option<u32>,
    per_page: Option<u32>,
    search: Option<String>,
) -> Result<CloudRepositoryPage, AppError> {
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
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<CloudOrganizationDto>, AppError> {
    state.cloud.list_organizations(&account_id).await
}

#[tauri::command]
pub async fn cloud_create_repository(
    state: State<'_, AppState>,
    account_id: String,
    request: CreateCloudRepositoryRequest,
) -> Result<CloudRepositoryDto, AppError> {
    state.cloud.create_repository(&account_id, &request).await
}

#[tauri::command]
pub async fn cloud_bind_workspace(
    state: State<'_, AppState>,
    account_id: String,
    owner: String,
    repo: String,
    branch: String,
    overwrite: Option<bool>,
) -> Result<CloudBindingResult, AppError> {
    let root = state.workspace_root()?;
    state
        .cloud
        .bind_workspace(
            &root,
            &account_id,
            &owner,
            &repo,
            &branch,
            overwrite.unwrap_or(false),
        )
        .await
}

#[tauri::command]
pub fn cloud_get_binding(state: State<'_, AppState>) -> Result<Option<CloudBindingDto>, AppError> {
    let root = state.workspace_root()?;
    Ok(state.cloud.get_binding(&root))
}

#[tauri::command]
pub fn cloud_binding_status(state: State<'_, AppState>) -> Result<CloudSyncStatus, AppError> {
    let root: WorkspaceRoot = state.workspace_root()?;
    Ok(state.cloud.binding_summary(&root))
}

#[tauri::command]
pub fn cloud_unbind_workspace(state: State<'_, AppState>) -> Result<bool, AppError> {
    let root = state.workspace_root()?;
    state.cloud.unbind_workspace(&root)
}

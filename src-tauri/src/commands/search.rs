use tauri::{Manager, State};

use crate::domain::dto::{SearchHit, SearchOptions};
use crate::domain::error::AppError;
use crate::services::background::run_blocking;
use crate::services::search as search_service;
use crate::state::AppState;

#[tauri::command]
pub async fn search_query(
    state: State<'_, AppState>,
    query: String,
    folder_relative_path: Option<String>,
    limit: Option<u32>,
    workspace_id: Option<String>,
    options: Option<SearchOptions>,
) -> Result<Vec<SearchHit>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let data_dir = state.data_dir.clone();
    run_blocking("search_query", move || {
        search_service::query(
            &data_dir,
            &scope.root,
            &scope.partition,
            &query,
            folder_relative_path.as_deref(),
            limit,
            options.unwrap_or_default(),
        )
    })
    .await
}

#[tauri::command]
pub async fn screenshot_search(
    state: State<'_, AppState>,
    window: tauri::WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    query: String,
    cursor: Option<crate::services::screenshot_search::SearchCursor>,
) -> Result<crate::services::screenshot_search::SearchPage, AppError> {
    if window.label() != "main" || expected_workspace_root.trim().is_empty() {
        return Err(AppError::invalid_argument("请在工作区主窗口搜索截图"));
    }
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
    let resources = window.path().resource_dir().map_err(|cause| {
        AppError::internal("无法定位 QuickNote 的安装目录").with_details(cause.to_string())
    })?;
    let data_dir = state.data_dir.clone();
    run_blocking("screenshot_search", move || {
        crate::services::screenshot_search::search(
            &resources,
            &data_dir,
            &scope.root,
            &scope.id,
            &query,
            cursor,
        )
    })
    .await
}

#[tauri::command]
pub async fn search_rebuild_index(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<usize, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let data_dir = state.data_dir.clone();
    run_blocking("search_rebuild_index", move || {
        search_service::rebuild(&data_dir, &scope.root, &scope.partition)
    })
    .await
}

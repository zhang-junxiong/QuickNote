use tauri::State;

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

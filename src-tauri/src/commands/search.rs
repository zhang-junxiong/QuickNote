use tauri::State;

use crate::domain::dto::SearchHit;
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
) -> Result<Vec<SearchHit>, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("search_query", move || {
        search_service::query(
            &data_dir,
            &root,
            &query,
            folder_relative_path.as_deref(),
            limit,
        )
    })
    .await
}

#[tauri::command]
pub async fn search_rebuild_index(state: State<'_, AppState>) -> Result<usize, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("search_rebuild_index", move || {
        search_service::rebuild(&data_dir, &root)
    })
    .await
}

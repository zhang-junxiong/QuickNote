use tauri::State;

use crate::domain::dto::AssetInfo;
use crate::domain::error::AppError;
use crate::services::assets as asset_service;
use crate::services::background::run_blocking;
use crate::state::AppState;

#[tauri::command]
pub async fn asset_import_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<AssetInfo, AppError> {
    let root = state.workspace_root()?;
    run_blocking("asset_import_file", move || {
        asset_service::import_file(&root, &path)
    })
    .await
}

#[tauri::command]
pub async fn asset_save_clipboard_image(state: State<'_, AppState>) -> Result<AssetInfo, AppError> {
    let root = state.workspace_root()?;
    run_blocking("asset_save_clipboard_image", move || {
        asset_service::save_clipboard_image(&root)
    })
    .await
}

#[tauri::command]
pub async fn asset_stat(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<AssetInfo, AppError> {
    let root = state.workspace_root()?;
    run_blocking("asset_stat", move || {
        asset_service::stat(&root, &relative_path)
    })
    .await
}

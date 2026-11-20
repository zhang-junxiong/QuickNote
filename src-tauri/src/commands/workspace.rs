use std::path::Path;

use tauri::AppHandle;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::domain::dto::{WorkspaceInspection, WorkspaceScan, WorkspaceStatus};
use crate::domain::error::AppError;
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::services::background::run_blocking;
use crate::services::config as config_service;
use crate::services::workspace as workspace_service;
use crate::state::AppState;

fn set_root_internal(state: &AppState, path: &Path) -> Result<WorkspaceStatus, AppError> {
    let root = WorkspaceRoot::new(path)?;
    let mut config = state.current_config();
    config.workspace_root = Some(display_path(root.path()));
    config_service::save(&state.config_path, &config)?;
    state.replace_config(config.clone());
    log::info!("笔记根目录已配置");
    Ok(workspace_service::status(&config))
}

#[tauri::command]
pub fn workspace_get_status(state: State<'_, AppState>) -> Result<WorkspaceStatus, AppError> {
    Ok(workspace_service::status(&state.current_config()))
}

/// 只读检查一个候选目录，供确认对话框展示。不会写入配置。
#[tauri::command]
pub async fn workspace_inspect_root(path: String) -> Result<WorkspaceInspection, AppError> {
    run_blocking("workspace_inspect_root", move || {
        workspace_service::inspect(Path::new(&path))
    })
    .await
}

/// 使用原生目录选择器。取消时返回 null；选择后只返回预览，确认由 `workspace_set_root` 完成。
#[tauri::command]
pub async fn workspace_select_root(
    app: AppHandle,
) -> Result<Option<WorkspaceInspection>, AppError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择 QuickNote 笔记根目录")
            .blocking_pick_folder()
    })
    .await
    .map_err(|error| AppError::internal("打开目录选择器失败").with_details(error.to_string()))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|error| {
        AppError::invalid_argument("选择的目录无效").with_details(error.to_string())
    })?;
    let inspection =
        tauri::async_runtime::spawn_blocking(move || workspace_service::inspect(&path))
            .await
            .map_err(|error| {
                AppError::internal("扫描候选目录失败").with_details(error.to_string())
            })??;
    Ok(Some(inspection))
}

/// 供测试与设置页使用的显式路径入口。
#[tauri::command]
pub fn workspace_set_root(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    set_root_internal(&state, Path::new(&path))
}

#[tauri::command]
pub fn workspace_change_root(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    set_root_internal(&state, Path::new(&path))
}

#[tauri::command]
pub async fn workspace_scan(state: State<'_, AppState>) -> Result<WorkspaceScan, AppError> {
    let root = state.workspace_root()?;
    run_blocking("workspace_scan", move || Ok(workspace_service::scan(&root))).await
}

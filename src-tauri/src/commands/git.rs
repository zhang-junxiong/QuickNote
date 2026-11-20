use tauri::State;

use crate::domain::dto::{GitStatus, SyncPreview};
use crate::domain::error::AppError;
use crate::git::runner;
use crate::services::background::run_blocking;
use crate::state::AppState;

/// 只读仓库状态。不执行任何 Git 写操作。
#[tauri::command]
pub async fn git_get_status(state: State<'_, AppState>) -> Result<GitStatus, AppError> {
    let root = state.workspace_root()?;
    let repo = root.path().to_path_buf();
    run_blocking("git_get_status", move || runner::status(&repo)).await
}

#[tauri::command]
pub fn git_configure_remote(remote_url: String) -> Result<(), AppError> {
    let _ = remote_url;
    Err(AppError::not_implemented("Gitee 远端配置", "M5"))
}

#[tauri::command]
pub fn git_test_remote() -> Result<(), AppError> {
    Err(AppError::not_implemented("Gitee 连接测试", "M5"))
}

#[tauri::command]
pub fn sync_preview() -> Result<SyncPreview, AppError> {
    Err(AppError::not_implemented("同步预览", "M5"))
}

#[tauri::command]
pub fn sync_execute() -> Result<(), AppError> {
    Err(AppError::not_implemented("Gitee 双向同步", "M5"))
}

#[tauri::command]
pub fn sync_cancel() -> Result<(), AppError> {
    Err(AppError::not_implemented("同步取消", "M5"))
}

use std::process::Command;

use tauri::{AppHandle, State};

use crate::domain::dto::HealthInfo;
use crate::domain::error::AppError;
use crate::filesystem::paths::display_path;
use crate::state::AppState;
use crate::windows;

fn git_version_info() -> (bool, Option<String>) {
    match Command::new("git").arg("--version").output() {
        Ok(output) if output.status.success() => (
            true,
            Some(String::from_utf8_lossy(&output.stdout).trim().to_string()),
        ),
        _ => (false, None),
    }
}

#[tauri::command]
pub fn system_health_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<HealthInfo, AppError> {
    let config_dir = state
        .config_path
        .parent()
        .map(display_path)
        .unwrap_or_default();
    let (git_available, git_version) = git_version_info();
    Ok(HealthInfo {
        app_version: app.package_info().version.to_string(),
        tauri_version: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        config_dir,
        log_dir: display_path(&state.log_dir),
        git_available,
        git_version,
    })
}

/// 窗口操作使用 async，避免同步 command 与主线程事件循环死锁。
#[tauri::command]
pub async fn system_show_main_window(app: AppHandle) -> Result<(), AppError> {
    windows::show_main_window(&app);
    Ok(())
}

#[tauri::command]
pub fn system_show_quick_window() -> Result<(), AppError> {
    Err(AppError::not_implemented("独立快速记录窗口", "M4"))
}

#[tauri::command]
pub fn system_register_shortcut(accelerator: String) -> Result<(), AppError> {
    let _ = accelerator;
    Err(AppError::not_implemented("全局快捷键注册", "M4"))
}

#[tauri::command]
pub fn system_unregister_shortcut() -> Result<(), AppError> {
    Err(AppError::not_implemented("全局快捷键注销", "M4"))
}

#[tauri::command]
pub fn system_quit(app: AppHandle) -> Result<(), AppError> {
    log::info!("用户请求退出 QuickNote");
    app.exit(0);
    Ok(())
}

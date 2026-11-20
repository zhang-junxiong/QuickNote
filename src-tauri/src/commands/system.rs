use std::process::Command;

use tauri::{AppHandle, State};

use crate::domain::dto::HealthInfo;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::display_path;
use crate::security::assets::validate_external_url;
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

/// 只允许 http / https / mailto，校验后再交给系统默认程序。
#[tauri::command]
pub async fn system_open_url(url: String) -> Result<(), AppError> {
    validate_external_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || open::that(&url))
        .await
        .map_err(|error| AppError::internal("打开链接任务失败").with_details(error.to_string()))?
        .map_err(|error| {
            AppError::new(ErrorCode::IoError, "无法打开链接").with_details(error.to_string())
        })
}

fn validate_zoom(factor: f64) -> Result<(), AppError> {
    if !factor.is_finite() || !(0.5..=3.0).contains(&factor) {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "缩放比例必须在 0.5–3.0 之间",
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn system_set_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), AppError> {
    validate_zoom(factor)?;
    window
        .set_zoom(factor)
        .map_err(|error| AppError::internal("设置缩放失败").with_details(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_and_rejects_zoom_values() {
        assert!(validate_zoom(1.0).is_ok());
        assert!(validate_zoom(1.25).is_ok());
        assert!(validate_zoom(2.0).is_ok());
        assert!(validate_zoom(0.4).is_err());
        assert!(validate_zoom(3.1).is_err());
        assert!(validate_zoom(f64::NAN).is_err());
    }
}

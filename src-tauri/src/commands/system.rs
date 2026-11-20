use std::process::Command;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::domain::dto::{HealthInfo, ShortcutStatus};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::display_path;
use crate::security::assets::validate_external_url;
use crate::services::config as config_service;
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
pub async fn system_show_quick_window(app: AppHandle) -> Result<(), AppError> {
    windows::show_quick_capture(&app);
    Ok(())
}

#[tauri::command]
pub async fn system_hide_main_window(app: AppHandle) -> Result<(), AppError> {
    windows::hide_main_window(&app);
    Ok(())
}

#[tauri::command]
pub async fn system_close_quick_window(app: AppHandle) -> Result<(), AppError> {
    windows::close_quick_capture(&app);
    Ok(())
}

#[tauri::command]
pub fn system_shortcut_status(app: AppHandle) -> Result<ShortcutStatus, AppError> {
    Ok(windows::shortcut::status(&app))
}

/// 注册新快捷键并持久化；失败时恢复旧快捷键并返回 SHORTCUT_CONFLICT。
#[tauri::command]
pub async fn system_register_shortcut(
    app: AppHandle,
    accelerator: String,
) -> Result<ShortcutStatus, AppError> {
    windows::shortcut::register(&app, &accelerator)?;
    let state = app.state::<AppState>();
    let mut config = state.current_config();
    config.quick_capture_shortcut = accelerator.trim().to_string();
    config_service::save(&state.config_path, &config)?;
    state.replace_config(config);
    Ok(windows::shortcut::status(&app))
}

#[tauri::command]
pub async fn system_unregister_shortcut(app: AppHandle) -> Result<(), AppError> {
    windows::shortcut::unregister(&app)
}

/// 同步前 flush 快速窗口。主窗口由前端先行 flush。
#[tauri::command]
pub async fn system_flush_quick_window(app: AppHandle) -> Result<bool, AppError> {
    if app.get_webview_window("quick-capture").is_none() {
        return Ok(true);
    }
    let generation = app.state::<AppState>().sync_flush.begin();
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.emit("quicknote-request-sync-flush", generation);
    }
    let handle = app.clone();
    let success = tauri::async_runtime::spawn_blocking(move || {
        handle
            .state::<AppState>()
            .sync_flush
            .wait(generation, Duration::from_secs(8))
    })
    .await
    .map_err(|error| AppError::internal("等待快速窗口保存失败").with_details(error.to_string()))?;
    if !success {
        log::warn!("快速窗口未能在同步前完成保存");
    }
    Ok(success)
}

#[tauri::command]
pub fn system_sync_flush_ready(
    app: AppHandle,
    generation: u64,
    success: bool,
    message: Option<String>,
) -> Result<(), AppError> {
    app.state::<AppState>().sync_flush.ack(generation, success);
    if !success {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit(
                "quicknote-sync-flush-failed",
                message.unwrap_or_else(|| "快速窗口保存失败，已取消同步".to_string()),
            );
        }
    }
    Ok(())
}

/// 明确退出命令：先请求所有窗口 flush，全部成功后才真正退出。
#[tauri::command]
pub fn system_quit(app: AppHandle) -> Result<(), AppError> {
    log::info!("用户请求退出 QuickNote");
    windows::request_quit(&app);
    Ok(())
}

#[tauri::command]
pub fn system_request_quit(app: AppHandle) -> Result<(), AppError> {
    windows::request_quit(&app);
    Ok(())
}

#[tauri::command]
pub fn system_quit_ready(
    app: AppHandle,
    label: String,
    success: bool,
    message: Option<String>,
) -> Result<(), AppError> {
    windows::quit_ready(&app, &label, success, message);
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

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::domain::dto::ShortcutStatus;
use crate::domain::error::{AppError, ErrorCode};
use crate::domain::shortcut::parse_accelerator;
use crate::state::AppState;

fn runtime_snapshot(app: &AppHandle) -> (String, bool, Option<String>) {
    let state = app.state::<AppState>();
    let accelerator = state.current_config().quick_capture_shortcut;
    let runtime = state
        .shortcut
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    (accelerator, runtime.registered, runtime.error.clone())
}

pub fn status(app: &AppHandle) -> ShortcutStatus {
    let (accelerator, registered, error) = runtime_snapshot(app);
    ShortcutStatus {
        accelerator,
        registered,
        error,
    }
}

/// 注册（或替换）全局快捷键。失败时尝试恢复旧快捷键，并返回 SHORTCUT_CONFLICT。
pub fn register(app: &AppHandle, accelerator: &str) -> Result<(), AppError> {
    let shortcut = parse_accelerator(accelerator)?;
    let trimmed = accelerator.trim().to_string();
    let state = app.state::<AppState>();
    let previous = state
        .shortcut
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .current
        .clone();

    if let Some(previous) = previous.as_deref() {
        if let Ok(previous_shortcut) = parse_accelerator(previous) {
            let _ = app.global_shortcut().unregister(previous_shortcut);
        }
    }

    match app.global_shortcut().register(shortcut) {
        Ok(()) => {
            let mut runtime = state
                .shortcut
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            runtime.current = Some(trimmed.clone());
            runtime.registered = true;
            runtime.error = None;
            log::info!("全局快捷键已注册：{trimmed}");
            Ok(())
        }
        Err(error) => {
            let restored = previous.as_deref().is_some_and(|previous| {
                parse_accelerator(previous)
                    .map(|shortcut| app.global_shortcut().register(shortcut).is_ok())
                    .unwrap_or(false)
            });
            let message = format!("快捷键 {trimmed} 注册失败，可能已被其他程序占用");
            {
                let mut runtime = state
                    .shortcut
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                runtime.registered = restored;
                // 旧快捷键恢复成功时当前状态是健康的；冲突原因通过命令错误返回给界面。
                runtime.error = if restored {
                    None
                } else {
                    Some(message.clone())
                };
                runtime.current = if restored { previous.clone() } else { None };
            }
            log::warn!("{message}：{error}");
            Err(AppError::new(ErrorCode::ShortcutConflict, message).with_details(error.to_string()))
        }
    }
}

pub fn register_configured(app: &AppHandle) -> Result<(), AppError> {
    let accelerator = app
        .state::<AppState>()
        .current_config()
        .quick_capture_shortcut;
    register(app, &accelerator)
}

pub fn unregister(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let current = state
        .shortcut
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .current
        .clone();
    if let Some(current) = current.as_deref() {
        if let Ok(shortcut) = parse_accelerator(current) {
            app.global_shortcut()
                .unregister(shortcut)
                .map_err(|error| {
                    AppError::internal("注销全局快捷键失败").with_details(error.to_string())
                })?;
        }
    }
    let mut runtime = state
        .shortcut
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    runtime.current = None;
    runtime.registered = false;
    runtime.error = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_accelerator_before_touching_registry() {
        // 纯校验路径：非法输入必须在接触系统注册表前失败。
        assert!(parse_accelerator("Ctrl+Shift+N").is_ok());
        assert!(parse_accelerator("Ctrl+").is_err());
        assert!(parse_accelerator("").is_err());
    }
}

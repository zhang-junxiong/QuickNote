use std::str::FromStr;

use tauri_plugin_global_shortcut::{Modifiers, Shortcut};

use crate::domain::error::{AppError, ErrorCode};

pub const DEFAULT_QUICK_CAPTURE_SHORTCUT: &str = "Ctrl+Shift+N";

/// 解析并校验全局快捷键。
/// 只接受带 Ctrl / Alt / Win 修饰键的组合，避免把普通字母键注册为全局热键。
pub fn parse_accelerator(accelerator: &str) -> Result<Shortcut, AppError> {
    let trimmed = accelerator.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidArgument, "快捷键不能为空"));
    }
    let shortcut = Shortcut::from_str(trimmed).map_err(|error| {
        AppError::new(
            ErrorCode::InvalidArgument,
            format!("无法识别的快捷键：{trimmed}"),
        )
        .with_details(error.to_string())
    })?;
    if shortcut.mods.is_empty()
        || !shortcut
            .mods
            .intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER)
    {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "快捷键必须包含 Ctrl、Alt 或 Super（Win）修饰键",
        ));
    }
    Ok(shortcut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_default_and_aliases() {
        for accelerator in ["Ctrl+Shift+N", "Control+Shift+N", "cmdorctrl+shift+n"] {
            assert!(
                parse_accelerator(accelerator).is_ok(),
                "应接受 {accelerator}"
            );
        }
    }

    #[test]
    fn rejects_empty_and_malformed() {
        for accelerator in ["", "   ", "Ctrl+", "Ctrl+Shift+A+B", "NotAKey"] {
            let error = parse_accelerator(accelerator).expect_err("非法快捷键必须失败");
            assert_eq!(error.code, ErrorCode::InvalidArgument);
        }
    }

    #[test]
    fn rejects_plain_key_without_modifier() {
        let error = parse_accelerator("N").expect_err("无修饰键必须失败");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        let shift_only = parse_accelerator("Shift+N").expect_err("仅 Shift 必须失败");
        assert_eq!(shift_only.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn default_shortcut_is_parseable() {
        assert!(parse_accelerator(DEFAULT_QUICK_CAPTURE_SHORTCUT).is_ok());
    }
}

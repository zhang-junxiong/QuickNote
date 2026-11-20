use std::path::Path;

use crate::domain::dto::{AppConfig, ConfigPatch};
use crate::domain::error::{AppError, ErrorCode};
use crate::domain::shortcut::parse_accelerator;
use crate::filesystem::atomic;

pub fn load(path: &Path) -> AppConfig {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<AppConfig>(&text) {
            Ok(config) => config,
            Err(error) => {
                log::warn!("配置文件解析失败，使用默认配置：{error}");
                AppConfig::default()
            }
        },
        Err(_) => AppConfig::default(),
    }
}

pub fn save(path: &Path, config: &AppConfig) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(config)
        .map_err(|error| AppError::internal("配置序列化失败").with_details(error.to_string()))?;
    atomic::write_atomic(path, text.as_bytes())
}

pub fn validate_patch(patch: &ConfigPatch) -> Result<(), AppError> {
    if let Some(theme) = &patch.theme {
        if !matches!(theme.as_str(), "light" | "dark" | "system") {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                "主题必须是 light、dark 或 system",
            ));
        }
    }
    if let Some(size) = patch.editor_font_size {
        if !(12..=28).contains(&size) {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                "编辑器字号必须在 12–28 之间",
            ));
        }
    }
    if let Some(accelerator) = &patch.quick_capture_shortcut {
        parse_accelerator(accelerator)?;
    }
    Ok(())
}

pub fn apply_patch(config: &mut AppConfig, patch: &ConfigPatch) {
    if let Some(theme) = &patch.theme {
        config.theme = theme.clone();
    }
    if let Some(collapsed) = patch.sidebar_collapsed {
        config.sidebar_collapsed = collapsed;
    }
    if let Some(size) = patch.editor_font_size {
        config.editor_font_size = size;
    }
    if let Some(accelerator) = &patch.quick_capture_shortcut {
        config.quick_capture_shortcut = accelerator.trim().to_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_only_present_fields() {
        let mut config = AppConfig::default();
        let patch = ConfigPatch {
            theme: Some("dark".to_string()),
            sidebar_collapsed: Some(true),
            editor_font_size: None,
            quick_capture_shortcut: None,
        };
        apply_patch(&mut config, &patch);
        assert_eq!(config.theme, "dark");
        assert!(config.sidebar_collapsed);
        assert_eq!(config.editor_font_size, 15);
    }

    #[test]
    fn validates_and_applies_shortcut() {
        let mut config = AppConfig::default();
        assert_eq!(config.quick_capture_shortcut, "Ctrl+Shift+N");
        let patch = ConfigPatch {
            quick_capture_shortcut: Some(" Alt+Shift+Q ".to_string()),
            ..ConfigPatch::default()
        };
        validate_patch(&patch).expect("合法快捷键");
        apply_patch(&mut config, &patch);
        assert_eq!(config.quick_capture_shortcut, "Alt+Shift+Q");

        let invalid = ConfigPatch {
            quick_capture_shortcut: Some("Ctrl+".to_string()),
            ..ConfigPatch::default()
        };
        assert_eq!(
            validate_patch(&invalid).expect_err("非法快捷键").code,
            ErrorCode::InvalidArgument
        );
    }

    #[test]
    fn rejects_unknown_theme_and_size() {
        let theme_patch = ConfigPatch {
            theme: Some("neon".to_string()),
            ..ConfigPatch::default()
        };
        assert_eq!(
            validate_patch(&theme_patch)
                .expect_err("未知主题必须失败")
                .code,
            ErrorCode::InvalidArgument
        );
        let size_patch = ConfigPatch {
            editor_font_size: Some(40),
            ..ConfigPatch::default()
        };
        assert_eq!(
            validate_patch(&size_patch)
                .expect_err("字号越界必须失败")
                .code,
            ErrorCode::InvalidArgument
        );
    }
}

use std::path::Path;

use crate::domain::dto::{AppConfig, ConfigPatch, EditorFormatShortcutsPatch};
use crate::domain::error::{AppError, ErrorCode};
use crate::domain::shortcut::parse_accelerator;
use crate::filesystem::atomic;
use crate::git::sync::{validate_branch, validate_remote_url};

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

fn is_editor_format_shortcut(value: &str) -> bool {
    let Some((modifiers, key)) = value.rsplit_once('+') else {
        return false;
    };
    matches!(
        modifiers,
        "Ctrl" | "Ctrl+Alt" | "Ctrl+Shift" | "Ctrl+Alt+Shift" | "Alt+Shift"
    ) && (matches!(
        key.as_bytes(),
        [b'A'..=b'Z'
        | b'0'..=b'9'
        | b'`'
        | b'\\'
        | b'['
        | b']'
        | b';'
        | b'\''
        | b','
        | b'.'
        | b'/'
        | b'-'
        | b'=']
    ) || matches!(
        key,
        "F1" | "F2" | "F3" | "F4" | "F5" | "F6" | "F7" | "F8" | "F9" | "F10" | "F11" | "F12"
    ))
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
    if let Some(overrides) = &patch.editor_format_shortcuts {
        let EditorFormatShortcutsPatch::Replace(overrides) = overrides else {
            return Err(AppError::invalid_argument(
                "编辑器格式快捷键必须是按命令保存的对象",
            ));
        };
        for (action, shortcut) in overrides {
            if !matches!(
                action.as_str(),
                "bold"
                    | "italic"
                    | "underline"
                    | "strike"
                    | "code"
                    | "clearFormat"
                    | "link"
                    | "table"
            ) {
                return Err(AppError::invalid_argument("无法识别的编辑器格式命令"));
            }
            if !is_editor_format_shortcut(shortcut) {
                return Err(AppError::invalid_argument("编辑器格式快捷键按键组合无效"));
            }
        }
    }
    if let Some(accelerator) = &patch.quick_capture_shortcut {
        parse_accelerator(accelerator)?;
    }
    if let Some(url) = &patch.gitee_remote_url {
        if !url.trim().is_empty() {
            validate_remote_url(url)?;
        }
    }
    if let Some(username) = &patch.gitee_username {
        if username.len() > 256 || username.chars().any(char::is_control) {
            return Err(AppError::invalid_argument("Gitee 用户名无效"));
        }
    }
    if let Some(branch) = &patch.gitee_branch {
        validate_branch(branch)?;
    }
    if let Some(device) = &patch.device_name {
        let trimmed = device.trim();
        if trimmed.is_empty() || trimmed.len() > 64 || trimmed.chars().any(char::is_control) {
            return Err(AppError::invalid_argument("设备名称无效（1–64 个字符）"));
        }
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
    if let Some(collapsed) = patch.note_list_collapsed {
        config.note_list_collapsed = collapsed;
    }
    if let Some(size) = patch.editor_font_size {
        config.editor_font_size = size;
    }
    if let Some(enabled) = patch.editor_auto_pair_brackets {
        config.editor_auto_pair_brackets = enabled;
    }
    if let Some(enabled) = patch.editor_auto_pair_markdown {
        config.editor_auto_pair_markdown = enabled;
    }
    if let Some(enabled) = patch.editor_code_line_numbers {
        config.editor_code_line_numbers = enabled;
    }
    if let Some(enabled) = patch.editor_code_wrap_long_lines {
        config.editor_code_wrap_long_lines = enabled;
    }
    if let Some(enabled) = patch.editor_heading_numbering {
        config.editor_heading_numbering = enabled;
    }
    if let Some(enabled) = patch.editor_chinese_typing_spacing {
        config.editor_chinese_typing_spacing = enabled;
    }
    if let Some(enabled) = patch.editor_chinese_typing_corner_quotes {
        config.editor_chinese_typing_corner_quotes = enabled;
    }
    if let Some(EditorFormatShortcutsPatch::Replace(overrides)) = &patch.editor_format_shortcuts {
        config.editor_format_shortcuts.clone_from(overrides);
    }
    if let Some(accelerator) = &patch.quick_capture_shortcut {
        config.quick_capture_shortcut = accelerator.trim().to_string();
    }
    if let Some(url) = &patch.gitee_remote_url {
        let trimmed = url.trim();
        config.gitee_remote_url = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(username) = &patch.gitee_username {
        let trimmed = username.trim();
        config.gitee_username = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(branch) = &patch.gitee_branch {
        config.gitee_branch = branch.trim().to_string();
    }
    if let Some(device) = &patch.device_name {
        config.device_name = device.trim().to_string();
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
            ..ConfigPatch::default()
        };
        apply_patch(&mut config, &patch);
        assert_eq!(config.theme, "dark");
        assert!(config.sidebar_collapsed);
        assert_eq!(config.editor_font_size, 15);
    }

    #[test]
    fn note_list_and_sidebar_persist_independently_from_legacy_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        // 首次使用采用文件树和正文，旧配置没有这一项时保留原来的三栏。
        assert!(load(&path).note_list_collapsed);
        std::fs::write(&path, r#"{"sidebarCollapsed":true,"theme":"dark"}"#).unwrap();
        let mut config = load(&path);
        assert!(config.sidebar_collapsed);
        assert!(!config.note_list_collapsed);
        for (patch, expected) in [
            (r#"{"noteListCollapsed":true}"#, (true, true)),
            (r#"{"sidebarCollapsed":false}"#, (false, true)),
            (r#"{"noteListCollapsed":false}"#, (false, false)),
        ] {
            apply_patch(&mut config, &serde_json::from_str(patch).unwrap());
            save(&path, &config).unwrap();
            config = load(&path);
            assert_eq!(
                (config.sidebar_collapsed, config.note_list_collapsed),
                expected
            );
            assert_eq!(config.theme, "dark");
        }
    }

    #[test]
    fn editor_pair_preferences_default_off_and_persist_independently() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, r#"{"editorFontSize":19,"theme":"dark"}"#).unwrap();

        let mut config = load(&path);
        assert!(!config.editor_auto_pair_brackets);
        assert!(!config.editor_auto_pair_markdown);
        for (patch, expected) in [
            (r#"{"editorAutoPairBrackets":true}"#, (true, false)),
            (r#"{"editorAutoPairMarkdown":true}"#, (true, true)),
            (r#"{"editorAutoPairBrackets":false}"#, (false, true)),
        ] {
            apply_patch(&mut config, &serde_json::from_str(patch).unwrap());
            save(&path, &config).unwrap();
            config = load(&path);
            assert_eq!(
                (
                    config.editor_auto_pair_brackets,
                    config.editor_auto_pair_markdown
                ),
                expected
            );
        }
        assert_eq!(config.editor_font_size, 19);
        assert_eq!(config.theme, "dark");
    }

    #[test]
    fn editor_display_preferences_inherit_legacy_defaults_and_persist_independently() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let defaults = load(&path);
        assert!(!defaults.editor_code_line_numbers);
        assert!(defaults.editor_code_wrap_long_lines);
        assert!(!defaults.editor_heading_numbering);

        std::fs::write(&path, r#"{"editorFontSize":19,"theme":"dark"}"#).unwrap();
        let mut config = load(&path);
        assert!(!config.editor_code_line_numbers);
        assert!(config.editor_code_wrap_long_lines);
        assert!(!config.editor_heading_numbering);
        for (patch, expected) in [
            (r#"{"editorCodeLineNumbers":true}"#, (true, true, false)),
            (r#"{"editorCodeWrapLongLines":false}"#, (true, false, false)),
            (r#"{"editorHeadingNumbering":true}"#, (true, false, true)),
            (r#"{"editorCodeLineNumbers":false}"#, (false, false, true)),
            (r#"{"editorCodeWrapLongLines":true}"#, (false, true, true)),
            (r#"{"editorHeadingNumbering":false}"#, (false, true, false)),
        ] {
            let patch = serde_json::from_str(patch).unwrap();
            validate_patch(&patch).unwrap();
            apply_patch(&mut config, &patch);
            save(&path, &config).unwrap();
            let persisted: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(persisted["editorCodeLineNumbers"], expected.0);
            assert_eq!(persisted["editorCodeWrapLongLines"], expected.1);
            assert_eq!(persisted["editorHeadingNumbering"], expected.2);
            config = load(&path);
            assert_eq!(
                (
                    config.editor_code_line_numbers,
                    config.editor_code_wrap_long_lines,
                    config.editor_heading_numbering,
                ),
                expected
            );
        }
        assert_eq!(config.editor_font_size, 19);
        assert_eq!(config.theme, "dark");
    }

    #[test]
    fn chinese_typing_preferences_default_off_and_persist_independently() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let defaults = load(&path);
        assert!(!defaults.editor_chinese_typing_spacing);
        assert!(!defaults.editor_chinese_typing_corner_quotes);

        std::fs::write(
            &path,
            r#"{"editorFontSize":19,"editorHeadingNumbering":true,"theme":"dark"}"#,
        )
        .unwrap();
        let mut config = load(&path);
        assert!(!config.editor_chinese_typing_spacing);
        assert!(!config.editor_chinese_typing_corner_quotes);
        for (json, expected) in [
            (r#"{"editorChineseTypingSpacing":true}"#, (true, false)),
            (r#"{"editorChineseTypingCornerQuotes":true}"#, (true, true)),
            (r#"{"editorChineseTypingSpacing":false}"#, (false, true)),
            (
                r#"{"editorChineseTypingCornerQuotes":false}"#,
                (false, false),
            ),
        ] {
            let patch: ConfigPatch = serde_json::from_str(json).unwrap();
            validate_patch(&patch).unwrap();
            apply_patch(&mut config, &patch);
            save(&path, &config).unwrap();
            config = load(&path);
            assert_eq!(
                (
                    config.editor_chinese_typing_spacing,
                    config.editor_chinese_typing_corner_quotes,
                ),
                expected
            );
            let response = serde_json::to_value(&config).unwrap();
            assert_eq!(response["editorChineseTypingSpacing"], expected.0);
            assert_eq!(response["editorChineseTypingCornerQuotes"], expected.1);
        }
        assert_eq!(config.editor_font_size, 19);
        assert!(config.editor_heading_numbering);
        assert_eq!(config.theme, "dark");
        for invalid in [
            r#"{"editorChineseTypingSpacing":"true"}"#,
            r#"{"editorChineseTypingCornerQuotes":1}"#,
        ] {
            assert!(serde_json::from_str::<ConfigPatch>(invalid).is_err());
        }
    }

    #[test]
    fn editor_format_shortcuts_default_replace_and_reset_without_changing_other_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"theme":"dark","editorHeadingNumbering":true,"editorCodeWrapLongLines":false}"#,
        )
        .unwrap();
        let mut config = load(&path);
        assert!(config.editor_format_shortcuts.is_empty());
        assert!(AppConfig::default().editor_format_shortcuts.is_empty());

        let initial = serde_json::json!({"bold": "Ctrl+Alt+B", "italic": "Ctrl+Alt+I"});
        let replaced = serde_json::json!({"table": "Ctrl+,"});
        for (update, expected) in [
            (
                serde_json::json!({"editorFormatShortcuts": initial}),
                initial.clone(),
            ),
            (serde_json::json!({"sidebarCollapsed": true}), initial),
            (
                serde_json::json!({"editorFormatShortcuts": replaced}),
                replaced,
            ),
            (
                serde_json::json!({"editorFormatShortcuts": {}}),
                serde_json::json!({}),
            ),
        ] {
            let patch: ConfigPatch = serde_json::from_value(update).unwrap();
            validate_patch(&patch).unwrap();
            apply_patch(&mut config, &patch);
            save(&path, &config).unwrap();
            config = load(&path);
            let response = serde_json::to_value(&config).unwrap();
            assert_eq!(response["editorFormatShortcuts"], expected);
            assert_eq!(config.theme, "dark");
            assert!(config.editor_heading_numbering);
            assert!(!config.editor_code_wrap_long_lines);
        }
    }

    #[test]
    fn editor_format_shortcut_patch_rejects_bad_shapes_and_noncanonical_keys() {
        let allowed: ConfigPatch = serde_json::from_value(serde_json::json!({
            "editorFormatShortcuts": {
                "bold": "Ctrl+Alt+B",
                "italic": "Ctrl+Shift+I",
                "underline": "Ctrl+Alt+Shift+U",
                "strike": "Alt+Shift+5",
                "code": "Ctrl+`",
                "clearFormat": "Ctrl+\\",
                "link": "Ctrl+F12",
                "table": "Ctrl+,"
            }
        }))
        .unwrap();
        validate_patch(&allowed).unwrap();

        for value in [
            serde_json::json!(null),
            serde_json::json!(["Ctrl+F1"]),
            serde_json::json!("Ctrl+F1"),
            serde_json::json!({"bold": 5}),
            serde_json::json!({"bold": null}),
            serde_json::json!({"rename": "Ctrl+F1"}),
            serde_json::json!({"clear_format": "Ctrl+F1"}),
            serde_json::json!({"code": " Ctrl+A "}),
            serde_json::json!({"italic": "Ctrl+Shift+Alt+A"}),
            serde_json::json!({"italic": "Ctrl+Ctrl+A"}),
            serde_json::json!({"italic": "Shift+A"}),
            serde_json::json!({"italic": "Alt+A"}),
            serde_json::json!({"italic": "Ctrl+a"}),
            serde_json::json!({"link": "Ctrl+F01"}),
            serde_json::json!({"link": "Ctrl+F13"}),
            serde_json::json!({"link": "Meta+F2"}),
            serde_json::json!({"table": "Ctrl+"}),
        ] {
            let patch = serde_json::from_value(serde_json::json!({"editorFormatShortcuts": value}))
                .expect("形状错误也应走应用参数错误");
            assert_eq!(
                validate_patch(&patch).unwrap_err().code,
                ErrorCode::InvalidArgument
            );
        }
    }

    #[test]
    fn validates_sync_configuration() {
        let patch = ConfigPatch {
            gitee_remote_url: Some("https://gitee.com/owner/notes".to_string()),
            gitee_branch: Some("master".to_string()),
            device_name: Some("OFFICE-PC".to_string()),
            ..ConfigPatch::default()
        };
        validate_patch(&patch).expect("合法同步配置");
        let mut config = AppConfig::default();
        apply_patch(&mut config, &patch);
        assert_eq!(config.gitee_branch, "master");
        assert_eq!(config.device_name, "OFFICE-PC");

        let invalid = ConfigPatch {
            gitee_remote_url: Some("http://gitee.com/owner/notes".to_string()),
            ..ConfigPatch::default()
        };
        assert!(validate_patch(&invalid).is_err());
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

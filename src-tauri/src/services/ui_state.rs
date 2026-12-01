use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::domain::error::AppError;
use crate::filesystem::atomic;

/// 仅与本机 UI 相关的轻量状态。独立于工作区配置，不含用户内容或凭据。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    /// 用户已跳过“设置默认应用”引导。
    #[serde(default)]
    pub default_apps_prompt_dismissed: bool,
}

pub fn load(data_dir: &Path) -> UiState {
    let path = state_path(data_dir);
    let Ok(text) = std::fs::read_to_string(path) else {
        return UiState::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub fn save(data_dir: &Path, state: &UiState) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(state).map_err(|error| {
        AppError::internal("界面状态序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&state_path(data_dir), text.as_bytes())
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("ui-state.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_ui_state() {
        let dir = tempfile::tempdir().expect("临时目录");
        assert!(!load(dir.path()).default_apps_prompt_dismissed);
        let state = UiState {
            default_apps_prompt_dismissed: true,
        };
        save(dir.path(), &state).expect("保存");
        assert!(load(dir.path()).default_apps_prompt_dismissed);
    }
}

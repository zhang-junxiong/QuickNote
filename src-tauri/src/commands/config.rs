use tauri::State;

use crate::domain::dto::{AppConfig, ConfigPatch};
use crate::domain::error::AppError;
use crate::services::config as config_service;
use crate::state::AppState;

#[tauri::command]
pub fn config_get(state: State<'_, AppState>) -> Result<AppConfig, AppError> {
    Ok(state.effective_config())
}

#[tauri::command]
pub fn config_update(
    state: State<'_, AppState>,
    patch: ConfigPatch,
) -> Result<AppConfig, AppError> {
    config_service::validate_patch(&patch)?;
    if patch.gitee_remote_url.is_some()
        || patch.gitee_username.is_some()
        || patch.gitee_branch.is_some()
    {
        return Err(AppError::invalid_argument(
            "请通过工作区同步设置修改远端、账号和分支",
        ));
    }
    let config = state.update_config(|config| config_service::apply_patch(config, &patch))?;
    log::info!("应用配置已更新");
    Ok(config)
}

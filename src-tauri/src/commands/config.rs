use tauri::State;

use crate::domain::dto::{AppConfig, ConfigPatch};
use crate::domain::error::AppError;
use crate::services::config as config_service;
use crate::state::AppState;

#[tauri::command]
pub fn config_get(state: State<'_, AppState>) -> Result<AppConfig, AppError> {
    Ok(state.current_config())
}

#[tauri::command]
pub fn config_update(
    state: State<'_, AppState>,
    patch: ConfigPatch,
) -> Result<AppConfig, AppError> {
    config_service::validate_patch(&patch)?;
    let mut config = state.current_config();
    config_service::apply_patch(&mut config, &patch);
    config_service::save(&state.config_path, &config)?;
    state.replace_config(config.clone());
    log::info!("应用配置已更新");
    Ok(config)
}

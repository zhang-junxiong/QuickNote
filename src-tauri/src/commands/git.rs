use std::path::PathBuf;

use tauri::State;

use crate::domain::dto::{AppConfig, ConfigPatch, GitStatus, RemoteInfo, WorkspaceInspection};
use crate::domain::error::AppError;
use crate::git::runner;
use crate::git::sync as git_sync;
use crate::services::background::run_blocking;
use crate::services::config as config_service;
use crate::services::sync as sync_service;
use crate::services::workspace as workspace_service;
use crate::state::AppState;

/// 只读仓库状态。不执行任何 Git 写操作。
#[tauri::command]
pub async fn git_get_status(state: State<'_, AppState>) -> Result<GitStatus, AppError> {
    let root = state.workspace_root()?;
    let repo = root.path().to_path_buf();
    run_blocking("git_get_status", move || runner::status(&repo)).await
}

#[tauri::command]
pub fn git_configure_remote(
    state: State<'_, AppState>,
    remote_url: String,
    username: Option<String>,
    branch: Option<String>,
    device_name: Option<String>,
) -> Result<AppConfig, AppError> {
    let patch = ConfigPatch {
        gitee_remote_url: Some(remote_url),
        gitee_username: username,
        gitee_branch: branch,
        device_name,
        ..ConfigPatch::default()
    };
    config_service::validate_patch(&patch)?;
    let mut config = state.current_config();
    config_service::apply_patch(&mut config, &patch);
    config_service::save(&state.config_path, &config)?;
    state.replace_config(config.clone());
    log::info!("Gitee 仓库配置已更新");
    Ok(config)
}

#[tauri::command]
pub async fn git_test_remote(state: State<'_, AppState>) -> Result<RemoteInfo, AppError> {
    let config = state.current_config();
    let options = sync_service::options_from_config(&config)?;
    let auth = sync_service::load_auth(&config)?;
    run_blocking("git_test_remote", move || {
        git_sync::remote_info(&options.remote_url, auth.as_ref())
    })
    .await
}

#[tauri::command]
pub fn git_disconnect_remote(state: State<'_, AppState>) -> Result<AppConfig, AppError> {
    sync_service::delete_token()?;
    let patch = ConfigPatch {
        gitee_remote_url: Some(String::new()),
        gitee_username: Some(String::new()),
        ..ConfigPatch::default()
    };
    let mut config = state.current_config();
    config_service::apply_patch(&mut config, &patch);
    config.last_sync_at = None;
    config_service::save(&state.config_path, &config)?;
    state.replace_config(config.clone());
    log::info!("已断开 Gitee 仓库配置（本地 Git 仓库保留）");
    Ok(config)
}

/// 克隆远端仓库到用户选择的空目录，随后由前端调用 workspace_set_root 切换工作区。
#[tauri::command]
pub async fn sync_clone_repository(
    state: State<'_, AppState>,
    target_path: String,
    branch: Option<String>,
) -> Result<WorkspaceInspection, AppError> {
    let config = state.current_config();
    let options = sync_service::options_from_config(&config)?;
    let auth = sync_service::load_auth(&config)?;
    let target = PathBuf::from(&target_path);
    let parent = git_sync::default_clone_parent(&target)?;
    let branch = branch
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    run_blocking("sync_clone_repository", move || {
        git_sync::clone_repository(
            &parent,
            &options.remote_url,
            &target,
            branch.as_deref(),
            auth.as_ref(),
        )?;
        workspace_service::inspect(&target)
    })
    .await
}

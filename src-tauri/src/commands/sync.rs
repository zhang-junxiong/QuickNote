use std::path::PathBuf;
use std::sync::atomic::Ordering;

use tauri::State;

use crate::domain::dto::{ConflictDetail, SyncPreview, SyncRecord, SyncResult, SyncStatus};
use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::filesystem::paths::validate_relative;
use crate::git::sync::{self as git_sync, Resolution};
use crate::services::background::run_blocking;
use crate::services::sync as sync_service;
use crate::state::AppState;

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}

fn record_id() -> String {
    format!("{}", chrono::Local::now().timestamp_millis())
}

#[tauri::command]
pub async fn sync_get_status(state: State<'_, AppState>) -> Result<SyncStatus, AppError> {
    let config = state.current_config();
    let root = state.workspace_root().ok();
    let cloud = root
        .as_ref()
        .map(|root| state.cloud.binding_summary(root))
        .unwrap_or_else(|| crate::cloud::model::CloudSyncStatus {
            binding_mode: None,
            account_login: None,
            repository_full_name: None,
            provider: None,
            remote_url: None,
            branch: None,
        });
    let token_configured = cloud.account_login.is_some() || sync_service::token_configured()?;
    let (is_repo, current_branch) = if let Some(root) = root {
        let path = root.path().to_path_buf();
        run_blocking("sync_get_status", move || {
            Ok((
                git_sync::is_repository(&path),
                git_sync::current_branch(&path),
            ))
        })
        .await?
    } else {
        (false, None)
    };
    let configured = config.gitee_remote_url.is_some() || cloud.binding_mode.is_some();
    Ok(SyncStatus {
        configured,
        remote_url: cloud.remote_url.clone().or(config.gitee_remote_url),
        branch: cloud.branch.clone().unwrap_or(config.gitee_branch),
        device_name: config.device_name,
        token_configured,
        is_repo,
        current_branch,
        last_sync_at: config.last_sync_at,
        cloud_provider: cloud.provider,
        cloud_account_login: cloud.account_login,
        cloud_repository: cloud.repository_full_name,
        binding_mode: cloud.binding_mode,
    })
}

/// 只读网络操作：fetch + 差异比较。执行时仍持仓库级互斥锁，避免与同步写操作并发。
#[tauri::command]
pub async fn sync_preview(state: State<'_, AppState>) -> Result<SyncPreview, AppError> {
    let config = state.current_config();
    let root = state.workspace_root()?;
    let (options, auth) = state.cloud.resolve_sync_context(&root, &config).await?;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    let resolutions = sync_service::load_resolutions(&data_dir, &root);
    let last_sync_at = config.last_sync_at.clone();
    run_blocking("sync_preview", move || {
        let _guard = locks.try_acquire(root.path())?;
        git_sync::preview(
            root.path(),
            &options,
            &resolutions,
            auth.as_ref(),
            last_sync_at,
        )
    })
    .await
}

#[tauri::command]
pub async fn sync_execute(state: State<'_, AppState>) -> Result<SyncResult, AppError> {
    let config = state.current_config();
    let root = state.workspace_root()?;
    let (options, auth) = state.cloud.resolve_sync_context(&root, &config).await?;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    let cancel = state.sync_cancel.clone();
    cancel.store(false, Ordering::SeqCst);
    let resolutions = sync_service::load_resolutions(&data_dir, &root);
    let device = config.device_name.clone();
    let history_data_dir = data_dir.clone();
    let history_root = root.clone();
    let binding_root = root.clone();

    let result = run_blocking("sync_execute", move || {
        let _guard = locks.try_acquire(root.path())?;
        git_sync::execute(root.path(), &options, &resolutions, &cancel, auth.as_ref())
    })
    .await;

    match result {
        Ok(result) => {
            let finished_at = now_iso();
            let mut result = result;
            let record = SyncRecord {
                id: record_id(),
                finished_at: finished_at.clone(),
                device: device.clone(),
                result: "success".to_string(),
                added: result.added,
                modified: result.modified,
                deleted: result.deleted,
                pulled: result.pulled,
                pushed: if result.pushed {
                    result.pushed_files
                } else {
                    0
                },
                message: result.message.clone(),
            };
            if let Err(error) =
                sync_service::append_history(&history_data_dir, &history_root, record)
            {
                result
                    .warnings
                    .push(format!("同步历史保存失败：{}", error.message));
            }
            if let Err(error) = sync_service::clear_resolutions(&history_data_dir, &history_root) {
                log::warn!("清理冲突解决方案失败：{error}");
            }
            state
                .cloud
                .touch_binding_sync_time(&binding_root, &finished_at);
            let mut latest = state.current_config();
            latest.last_sync_at = Some(finished_at);
            if let Err(error) = crate::services::config::save(&state.config_path, &latest) {
                log::warn!("保存最近同步时间失败：{error}");
            } else {
                state.replace_config(latest);
            }
            Ok(result)
        }
        Err(error) => {
            let record = SyncRecord {
                id: record_id(),
                finished_at: now_iso(),
                device,
                result: "failed".to_string(),
                added: 0,
                modified: 0,
                deleted: 0,
                pulled: 0,
                pushed: 0,
                message: error.message.clone(),
            };
            if let Err(history_error) =
                sync_service::append_history(&history_data_dir, &history_root, record)
            {
                log::warn!("保存失败同步记录失败：{history_error}");
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub fn sync_cancel(state: State<'_, AppState>) -> Result<(), AppError> {
    state.sync_cancel.store(true, Ordering::SeqCst);
    state.sync_flush.cancel();
    log::info!("用户请求取消同步");
    Ok(())
}

#[tauri::command]
pub async fn sync_get_history(state: State<'_, AppState>) -> Result<Vec<SyncRecord>, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("sync_get_history", move || {
        Ok(sync_service::load_history(&data_dir, &root))
    })
    .await
}

#[tauri::command]
pub async fn sync_conflict_detail(
    state: State<'_, AppState>,
    path: String,
) -> Result<ConflictDetail, AppError> {
    let config = state.current_config();
    let root = state.workspace_root()?;
    let branch = config.gitee_branch;
    let locks = state.repo_locks.clone();
    run_blocking("sync_conflict_detail", move || {
        let _guard = locks.try_acquire(root.path())?;
        git_sync::conflict_detail(root.path(), &branch, &path)
    })
    .await
}

fn sibling_copy_path(
    root: &crate::filesystem::paths::WorkspaceRoot,
    path: &str,
) -> Result<String, AppError> {
    let path_buf = PathBuf::from(path);
    let parent = path_buf
        .parent()
        .map(|value| value.to_string_lossy().replace('\\', "/"));
    let stem = path_buf
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "note".to_string());
    let extension = path_buf
        .extension()
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    for index in 0..100 {
        let candidate_name = if index == 0 {
            format!("{stem} (远端副本){extension}")
        } else {
            format!("{stem} (远端副本-{}){extension}", index + 1)
        };
        let candidate = match &parent {
            Some(parent) if !parent.is_empty() => format!("{parent}/{candidate_name}"),
            _ => candidate_name,
        };
        validate_relative(&candidate)?;
        if !root.join_checked(&candidate)?.exists() {
            return Ok(candidate);
        }
    }
    Err(AppError::invalid_argument("无法生成唯一的冲突副本文件名"))
}

/// 解决一个冲突。所有写操作先备份本地文件，再由下一次同步执行合并。
#[tauri::command]
pub async fn sync_resolve_conflict(
    state: State<'_, AppState>,
    path: String,
    action: String,
    merged_content: Option<String>,
) -> Result<u32, AppError> {
    validate_relative(&path)?;
    if !matches!(
        action.as_str(),
        "keep-local" | "keep-remote" | "save-both" | "save-merged"
    ) {
        return Err(AppError::invalid_argument("未知的冲突解决方式"));
    }
    let config = state.current_config();
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    let branch = config.gitee_branch;
    let locks = state.repo_locks.clone();
    let action_for_task = action.clone();
    run_blocking("sync_resolve_conflict", move || {
        let _guard = locks.try_acquire(root.path())?;
        let mut resolutions = sync_service::load_resolutions(&data_dir, &root);
        match action_for_task.as_str() {
            "keep-local" => {
                resolutions.insert(path.clone(), Resolution::Local);
            }
            "keep-remote" => {
                let bytes = git_sync::remote_file_bytes(root.path(), &branch, &path)?;
                sync_service::backup_local_file(&data_dir, &root, &path)?;
                let target = root.join_checked(&path)?;
                atomic::write_atomic(&target, &bytes)?;
                resolutions.insert(path.clone(), Resolution::Remote);
            }
            "save-both" => {
                let bytes = git_sync::remote_file_bytes(root.path(), &branch, &path)?;
                sync_service::backup_local_file(&data_dir, &root, &path)?;
                let copy_path = sibling_copy_path(&root, &path)?;
                let target = root.join_checked(&copy_path)?;
                atomic::write_atomic(&target, &bytes)?;
                resolutions.insert(path.clone(), Resolution::Local);
            }
            "save-merged" => {
                let content = merged_content
                    .as_deref()
                    .ok_or_else(|| AppError::invalid_argument("合并内容不能为空"))?;
                sync_service::backup_local_file(&data_dir, &root, &path)?;
                let target = root.join_checked(&path)?;
                atomic::write_atomic(&target, content.as_bytes())?;
                resolutions.insert(path.clone(), Resolution::Merged);
            }
            _ => unreachable!(),
        }
        sync_service::save_resolutions(&data_dir, &root, &resolutions)?;
        log::info!("冲突解决方式已记录：{path} -> {action}");
        Ok(resolutions.len() as u32)
    })
    .await
}

#[tauri::command]
pub async fn sync_clear_resolutions(state: State<'_, AppState>) -> Result<(), AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("sync_clear_resolutions", move || {
        sync_service::clear_resolutions(&data_dir, &root)
    })
    .await
}

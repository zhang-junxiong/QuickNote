use std::path::PathBuf;
use std::sync::atomic::Ordering;

use tauri::ipc::{CommandArg, CommandItem, InvokeError};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use crate::domain::dto::{
    ConflictDetail, SyncPreview, SyncRecord, SyncResult, SyncStatus, WorkspaceSyncMode,
};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::validate_relative;
use crate::git::sync as git_sync;
use crate::services::background::run_blocking;
use crate::services::sync as sync_service;
use crate::state::AppState;

use super::team_sync::require_whole_mode;

pub struct SyncMainWindow;

fn require_sync_main(label: &str) -> Result<(), AppError> {
    if label != "main" {
        return Err(AppError::invalid_argument(
            "云端同步只允许在 QuickNote 主窗口操作",
        ));
    }
    Ok(())
}

impl<'de, R: Runtime> CommandArg<'de, R> for SyncMainWindow {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let window = WebviewWindow::from_command(command)?;
        require_sync_main(window.label())?;
        Ok(Self)
    }
}

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}

fn record_id() -> String {
    format!("{}", chrono::Local::now().timestamp_millis())
}

#[tauri::command]
pub fn sync_set_mode(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    mode: WorkspaceSyncMode,
    workspace_id: Option<String>,
) -> Result<WorkspaceSyncMode, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    state.sync_policy.set_mode(&scope.partition, mode, || {
        require_whole_mode(&state, &scope.partition)
    })?;
    Ok(mode)
}

#[tauri::command]
pub async fn sync_get_scope(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Option<Vec<String>>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let data_dir = state.data_dir.clone();
    run_blocking("sync_get_scope", move || {
        sync_service::load_folder_scope(&data_dir, &scope.partition)
    })
    .await
}

#[tauri::command]
pub async fn sync_set_scope(
    _caller: SyncMainWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    folders: Option<Vec<String>>,
) -> Result<Option<Vec<String>>, AppError> {
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
    run_blocking("sync_set_scope", move || {
        let state = app.state::<AppState>();
        state.sync_policy.while_idle(&scope.partition, || {
            require_whole_mode(&state, &scope.partition)?;
            let _repo = state.repo_locks.try_acquire(scope.root.path())?;
            let writes = state.note_locks.for_path(scope.root.path());
            let _writes = writes
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let current = state.workspace_scope_for(Some(&workspace_id))?;
            super::notes::ensure_expected_root(
                current.root.path(),
                Some(&expected_workspace_root),
            )?;
            super::wiki::require_complete_publications(
                &state.workspace_dir("wiki", &scope.partition),
            )?;
            sync_service::set_folder_scope(
                current.root.path(),
                &state.data_dir,
                &scope.partition,
                folders,
            )
        })
    })
    .await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncOverview {
    kind: &'static str,
    last_success: Option<String>,
    failed: bool,
    last_attempt: Option<String>,
    preview_failed: bool,
    cancelled: bool,
    file_included: Option<bool>,
}

fn whole_file_included(
    data: &std::path::Path,
    partition: &str,
    path: Option<&str>,
) -> Option<bool> {
    let path = path.filter(|path| crate::services::notes::is_markdown(path))?;
    let folders = sync_service::load_folder_scope(data, partition).ok()?;
    Some(crate::git::scope::includes_payload(
        folders.as_deref(),
        path,
    ))
}

fn team_overview(
    dir: &std::path::Path,
    binding: &crate::services::team_sync::TeamBinding,
    note: Option<&str>,
) -> Result<LocalSyncOverview, AppError> {
    use crate::services::team_sync::activity::{self, Outcome};
    let current = activity::read(dir, binding)?;
    let last_success = std::fs::symlink_metadata(dir.join(format!("baseline-{}.json", binding.id)))
        .ok()
        .filter(|m| m.is_file() && !crate::services::wiki_model::wiki_link(m))
        .and_then(|m| m.modified().ok())
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    let outcome = current.execution.map(|(_, outcome)| outcome);
    let preview_failed = current.preview_failed_at.is_some();
    Ok(LocalSyncOverview {
        kind: "team",
        last_success,
        last_attempt: current
            .preview_failed_at
            .or_else(|| current.execution.map(|(time, _)| time))
            .map(|at| at.to_rfc3339()),
        failed: preview_failed || outcome == Some(Outcome::Failed),
        cancelled: !preview_failed && outcome == Some(Outcome::Cancelled),
        preview_failed,
        file_included: note
            .filter(|path| crate::services::notes::is_markdown(path))
            .map(crate::git::team_objects::is_public_path),
    })
}

/// Only the local binding and last completed operation. No credentials, git
/// subprocess, provider API, fetch or preview is needed to draw the status bar.
#[tauri::command]
pub async fn sync_local_overview(
    _caller: SyncMainWindow,
    app: AppHandle,
    workspace_id: String,
    expected_workspace_root: String,
    note_path: Option<String>,
) -> Result<LocalSyncOverview, AppError> {
    run_blocking("sync_local_overview", move || {
        let state = app.state::<AppState>();
        if workspace_id.trim().is_empty() || expected_workspace_root.trim().is_empty() {
            return Err(AppError::invalid_argument("工作区无效"));
        }
        let scope = state.workspace_scope_for(Some(&workspace_id))?;
        super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
        let dir = state.workspace_dir(super::team_sync::TEAM_SYNC_DIR, &scope.partition);
        if let Some(binding) = crate::services::team_sync::load_binding(&dir)? {
            return team_overview(&dir, &binding, note_path.as_deref());
        }
        let kind = if !state.workspace_has_sync_binding(&scope) {
            "unbound"
        } else {
            match state.workspace_sync_mode(&scope) {
                WorkspaceSyncMode::Enabled => "whole",
                WorkspaceSyncMode::Disabled => "disabled",
                WorkspaceSyncMode::Paused => "paused",
            }
        };
        let records = sync_service::load_history(&state.data_dir, &scope.partition);
        let last_success = records
            .iter()
            .find(|r| r.result == "success")
            .map(|r| r.finished_at.clone());
        Ok(LocalSyncOverview {
            kind,
            last_success,
            failed: records.first().is_some_and(|r| r.result == "failed"),
            last_attempt: records.first().map(|r| r.finished_at.clone()),
            preview_failed: false,
            cancelled: false,
            file_included: if kind == "unbound" {
                None
            } else {
                whole_file_included(&state.data_dir, &scope.partition, note_path.as_deref())
            },
        })
    })
    .await
}

#[tauri::command]
pub async fn sync_get_status(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<SyncStatus, AppError> {
    let scope = match state.workspace_scope_for(workspace_id.as_deref()) {
        Ok(scope) => Some(scope),
        Err(_) if workspace_id.is_none() => None,
        Err(error) => return Err(error),
    };
    let config = state.effective_config_for(scope.as_ref().map(|scope| scope.id.as_str()));
    let sync_mode = scope.as_ref().map_or(WorkspaceSyncMode::Disabled, |scope| {
        state.workspace_sync_mode(scope)
    });
    let cloud = scope
        .as_ref()
        .map(|scope| state.cloud.binding_summary(&scope.partition))
        .unwrap_or_else(|| crate::cloud::model::CloudSyncStatus {
            binding_mode: None,
            account_login: None,
            account_status: None,
            repository_full_name: None,
            provider: None,
            remote_url: None,
            branch: None,
        });
    let binding = scope
        .as_ref()
        .and_then(|scope| state.cloud.get_binding(&scope.partition));
    let permits_legacy_pat = binding.as_ref().is_none_or(|binding| {
        binding.provider == "gitee" && binding.mode == "pat" && binding.account_id.is_none()
    });
    // PAT 与远端同属一个工作区：其他工作区不得显示或使用它。
    let token_configured = sync_mode == WorkspaceSyncMode::Enabled
        && (cloud.account_status == Some(crate::cloud::model::AccountStatus::Active)
            || (permits_legacy_pat
                && config.gitee_remote_url.is_some()
                && sync_service::token_configured()?));
    let last_sync_at = scope
        .as_ref()
        .and_then(|scope| last_sync_at(&state.data_dir, &scope.partition))
        .or_else(|| binding.and_then(|binding| binding.last_sync_at));
    let (is_repo, current_branch) = if let Some(scope) = &scope {
        let path = scope.root.path().to_path_buf();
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
        sync_mode,
        configured,
        remote_url: cloud.remote_url.clone().or(config.gitee_remote_url),
        branch: cloud.branch.clone().unwrap_or(config.gitee_branch),
        device_name: config.device_name,
        token_configured,
        is_repo,
        current_branch,
        last_sync_at,
        cloud_provider: cloud.provider,
        cloud_account_login: cloud.account_login,
        cloud_repository: cloud.repository_full_name,
        binding_mode: cloud.binding_mode,
    })
}

fn last_sync_at(data_dir: &std::path::Path, partition: &str) -> Option<String> {
    sync_service::load_history(data_dir, partition)
        .into_iter()
        .find(|record| record.result == "success")
        .map(|record| record.finished_at)
}

/// 只读网络操作：fetch + 差异比较。执行时仍持仓库级互斥锁，避免与同步写操作并发。
#[tauri::command]
pub async fn sync_preview(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<SyncPreview, AppError> {
    let (scope, permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    require_whole_mode(&state, &scope.partition)?;
    let config = state.effective_config_for(Some(&scope.id));
    let wiki_local = state.workspace_dir("wiki", &scope.partition);
    super::wiki::require_complete_publications(&wiki_local)?;
    let (mut options, auth) = state
        .cloud
        .resolve_sync_context(&scope.root, &scope.partition, &config)
        .await?;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    let resolutions = sync_service::load_resolutions(&data_dir, &scope.partition);
    let last_sync_at = last_sync_at(&data_dir, &scope.partition);
    let partition = scope.partition;
    let root = scope.root;
    run_blocking("sync_preview", move || {
        let _permit = permit;
        let _guard = locks.try_acquire(root.path())?;
        super::wiki::require_complete_publications(&wiki_local)?;
        options.folders = sync_service::load_folder_scope(&data_dir, &partition)?;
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
pub async fn sync_execute(
    _caller: SyncMainWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
    expected_revision: Option<String>,
) -> Result<SyncResult, AppError> {
    let (scope, permit) = state.begin_remote_workspace(workspace_id.as_deref(), true)?;
    require_whole_mode(&state, &scope.partition)?;
    let config = state.effective_config_for(Some(&scope.id));
    if !state.workspace_has_sync_binding(&scope) {
        return Err(AppError::new(
            ErrorCode::SyncNotConfigured,
            "尚未配置此工作区的远端仓库",
        ));
    }
    if expected_revision
        .as_deref()
        .filter(|revision| !revision.trim().is_empty())
        .is_none()
    {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "请先生成并确认当前同步预览",
        ));
    }
    let wiki_local = state.workspace_dir("wiki", &scope.partition);
    super::wiki::require_complete_publications(&wiki_local)?;
    let (mut options, auth) = state
        .cloud
        .resolve_sync_context(&scope.root, &scope.partition, &config)
        .await?;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    let cancel = permit.cancel_signal()?;
    let permit = std::sync::Arc::new(permit);
    let resolutions = sync_service::load_resolutions(&data_dir, &scope.partition);
    let device = config.device_name.clone();
    let history_data_dir = data_dir.clone();
    let history_partition = scope.partition.clone();
    let binding_partition = scope.partition.clone();
    let partition = scope.partition;
    let workspace_id = scope.id;
    let root = scope.root;

    let blocking_permit = permit.clone();
    let result = run_blocking("sync_execute", move || {
        let _permit = blocking_permit;
        let _guard = locks.try_acquire(root.path())?;
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::OperationCancelled, "同步已取消"));
        }
        super::wiki::require_complete_publications(&wiki_local)?;
        options.folders = sync_service::load_folder_scope(&data_dir, &partition)?;
        git_sync::execute_confirmed(
            root.path(),
            &options,
            &resolutions,
            &cancel,
            auth.as_ref(),
            expected_revision.as_deref(),
            |staged, root_identity, marker_revision| {
                app.state::<AppState>().install_initial_sync(
                    &workspace_id,
                    root.path(),
                    staged,
                    root_identity,
                    marker_revision,
                )
            },
        )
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
                sync_service::append_history(&history_data_dir, &history_partition, record)
            {
                result
                    .warnings
                    .push(format!("同步历史保存失败：{}", error.message));
            }
            if let Err(error) =
                sync_service::clear_resolutions(&history_data_dir, &history_partition)
            {
                log::warn!("清理冲突解决方案失败：{error}");
            }
            state
                .cloud
                .touch_binding_sync_time(&binding_partition, &finished_at);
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
                sync_service::append_history(&history_data_dir, &history_partition, record)
            {
                log::warn!("保存失败同步记录失败：{history_error}");
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub fn sync_cancel(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    state.sync_policy.cancel(&scope.partition);
    state.sync_flush.cancel_workspace(&scope.id);
    log::info!("用户请求取消同步");
    Ok(())
}

#[tauri::command]
pub async fn sync_get_history(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Vec<SyncRecord>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("sync_get_history", move || {
        Ok(sync_service::load_history(&data_dir, &partition))
    })
    .await
}

#[tauri::command]
pub async fn sync_conflict_detail(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    path: String,
    workspace_id: Option<String>,
) -> Result<ConflictDetail, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let permit = state.sync_policy.begin_exclusive(&scope.partition, false)?;
    require_whole_mode(&state, &scope.partition)?;
    let branch = conflict_branch(&state, &scope);
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    let root = scope.root;
    let locks = state.repo_locks.clone();
    run_blocking("sync_conflict_detail", move || {
        let _permit = permit;
        let _guard = locks.try_acquire(root.path())?;
        let folders = sync_service::load_folder_scope(&data_dir, &partition)?;
        git_sync::conflict_detail(root.path(), &branch, &path, folders.as_deref())
    })
    .await
}

fn conflict_branch(state: &AppState, scope: &crate::state::WorkspaceScope) -> String {
    state.cloud.get_binding(&scope.partition).map_or_else(
        || state.effective_config_for(Some(&scope.id)).gitee_branch,
        |binding| binding.branch,
    )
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
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    path: String,
    action: String,
    merged_content: Option<String>,
    workspace_id: Option<String>,
    expected_revision: Option<String>,
) -> Result<u32, AppError> {
    validate_relative(&path)?;
    if action == "save-merged" && path.to_ascii_lowercase().ends_with(".kdbx") {
        return Err(AppError::invalid_argument(
            "密码保险库不能作为文本合并，请保留双方版本",
        ));
    }
    if !matches!(
        action.as_str(),
        "keep-local" | "keep-remote" | "save-both" | "save-merged"
    ) {
        return Err(AppError::invalid_argument("未知的冲突解决方式"));
    }
    let (scope, permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    require_whole_mode(&state, &scope.partition)?;
    let branch = conflict_branch(&state, &scope);
    let root = scope.root;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    let action_for_task = action.clone();
    run_blocking("sync_resolve_conflict", move || {
        let _permit = permit;
        let _guard = locks.try_acquire(root.path())?;
        let folders = sync_service::load_folder_scope(&data_dir, &partition)?;
        git_sync::require_conflict_revision(
            root.path(),
            &branch,
            &path,
            expected_revision.as_deref(),
            folders.as_deref(),
        )?;
        let mut resolutions = sync_service::load_resolutions(&data_dir, &partition);
        match action_for_task.as_str() {
            "keep-local" => {}
            "keep-remote" => {
                let bytes = git_sync::remote_file_for_resolution(root.path(), &branch, &path)?;
                sync_service::backup_local_file(&data_dir, &root, &partition, &path)?;
                let target = root.join_checked(&path)?;
                if let Some(bytes) = bytes {
                    atomic::write_atomic(&target, &bytes)?;
                } else if target.exists() {
                    std::fs::remove_file(&target)?;
                }
            }
            "save-both" => {
                let bytes = git_sync::remote_file_for_resolution(root.path(), &branch, &path)?
                    .ok_or_else(|| {
                        AppError::invalid_argument("远端版本已删除，无法创建远端副本")
                    })?;
                sync_service::backup_local_file(&data_dir, &root, &partition, &path)?;
                let copy_path = sibling_copy_path(&root, &path)?;
                let target = root.join_checked(&copy_path)?;
                atomic::write_atomic(&target, &bytes)?;
            }
            "save-merged" => {
                let content = merged_content
                    .as_deref()
                    .ok_or_else(|| AppError::invalid_argument("合并内容不能为空"))?;
                sync_service::backup_local_file(&data_dir, &root, &partition, &path)?;
                let target = root.join_checked(&path)?;
                atomic::write_atomic(&target, content.as_bytes())?;
            }
            _ => unreachable!(),
        }
        resolutions.insert(
            path.clone(),
            git_sync::reviewed_resolution(root.path(), &branch, &path)?,
        );
        sync_service::save_resolutions(&data_dir, &partition, &resolutions)?;
        log::info!("冲突解决方式已记录：{path} -> {action}");
        Ok(resolutions.len() as u32)
    })
    .await
}

#[tauri::command]
pub async fn sync_clear_resolutions(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let permit = state.sync_policy.begin_exclusive(&scope.partition, false)?;
    require_whole_mode(&state, &scope.partition)?;
    let partition = scope.partition;
    let root = scope.root;
    let data_dir = state.data_dir.clone();
    let locks = state.repo_locks.clone();
    run_blocking("sync_clear_resolutions", move || {
        let _permit = permit;
        let _guard = locks.try_acquire(root.path())?;
        sync_service::clear_resolutions(&data_dir, &partition)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn team_status_keeps_success_and_separates_failure_cancel_and_preview() {
        use crate::services::team_sync::{activity, TeamBinding, TeamResult};
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let b = TeamBinding {
            id: uuid::Uuid::new_v4().to_string(),
            account_id: "a".into(),
            account_login: "a".into(),
            repository_id: "1".into(),
            owner: "o".into(),
            repository: "repo".into(),
            branch: "main".into(),
            remote_directory: "design".into(),
            remote_url: "https://example.invalid/o/repo.git".into(),
        };
        let status = |path| team_overview(data, &b, path).unwrap();
        assert_eq!(status(None).file_included, None);
        assert_eq!(status(Some("docs/m.md")).file_included, Some(true));
        assert_eq!(status(Some(".private/m.md")).file_included, Some(false));
        assert!(status(None).last_success.is_none());
        std::fs::write(data.join(format!("baseline-{}.json", b.id)), b"{}").unwrap();
        let success = status(None).last_success.unwrap();
        let transfer = || {
            Ok(TeamResult {
                uploaded: 1,
                downloaded: 0,
                message: "done".into(),
            })
        };
        activity::executed(data, &b, transfer()).unwrap();
        assert!(!status(None).failed);
        let failure = || AppError::new(ErrorCode::IoError, "fixture");
        activity::executed(data, &b, Err(failure())).unwrap_err();
        let recent = status(None);
        assert!(recent.failed && recent.last_attempt.is_some());
        assert_eq!(recent.last_success, Some(success.clone()));
        activity::preview::<()>(data, &b, Err(failure())).unwrap_err();
        assert!(status(None).preview_failed);
        activity::preview(data, &b, Ok(())).unwrap();
        assert!(status(None).failed);
        activity::executed(
            data,
            &b,
            Err(AppError::new(ErrorCode::OperationCancelled, "cancel")),
        )
        .unwrap_err();
        let recent = status(None);
        assert!(recent.cancelled && !recent.failed);
        assert_eq!(recent.last_success, Some(success));
        activity::executed(data, &b, transfer()).unwrap();
        assert!(!status(None).failed && !status(None).cancelled);
    }

    #[test]
    fn whole_scope_matches_local_policies_even_without_a_remote() {
        let dir = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let data = dir.path();
        sync_service::set_folder_scope(root.path(), data, "workspace", Some(vec!["团队".into()]))
            .unwrap();
        assert_eq!(
            whole_file_included(data, "workspace", Some("团队/已选.md")),
            Some(true)
        );
        assert_eq!(
            whole_file_included(data, "workspace", Some("团队外/未选.md")),
            Some(false)
        );
        assert_eq!(
            whole_file_included(data, "workspace", Some("未选.md")),
            Some(false)
        );
        assert_eq!(
            whole_file_included(data, "other", Some("未选.md")),
            Some(true)
        );
        assert_eq!(
            whole_file_included(data, "other", Some(".git/conf.md")),
            Some(false)
        );
        assert_eq!(whole_file_included(data, "other", None), None);
    }

    #[test]
    fn only_the_main_webview_can_escalate_to_cloud_commands() {
        assert!(require_sync_main("main").is_ok());
        for label in ["external-1", "quick-capture", "main-shadow", ""] {
            assert_eq!(
                require_sync_main(label).unwrap_err().code,
                ErrorCode::InvalidArgument
            );
        }
    }
}

use super::sync::SyncMainWindow;
use super::team_sync::require_whole_mode;
use std::path::PathBuf;
use std::time::Duration;

use tauri::State;

use crate::cloud::model::CloudBindingDto;
use crate::domain::dto::{
    AppConfig, ConfigPatch, GitStatus, RemoteInfo, WorkspaceInspection, WorkspaceRemoteConfig,
};
use crate::domain::error::{AppError, ErrorCode};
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
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    remote_url: String,
    username: Option<String>,
    branch: Option<String>,
    device_name: Option<String>,
    workspace_id: Option<String>,
) -> Result<AppConfig, AppError> {
    let patch = ConfigPatch {
        gitee_remote_url: Some(remote_url),
        gitee_username: username,
        gitee_branch: branch,
        device_name,
        ..ConfigPatch::default()
    };
    config_service::validate_patch(&patch)?;
    let current = state.current_workspace_id();
    let target = match workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(id) => {
            state.workspace_record(id)?;
            id.to_string()
        }
        None => current.clone().ok_or_else(|| {
            AppError::new(
                ErrorCode::WorkspaceNotConfigured,
                "请先选择笔记根目录，再配置 Gitee 仓库",
            )
        })?,
    };
    let scope = state.workspace_scope_for(Some(&target))?;
    state.sync_policy.configure_remote(
        &scope.partition,
        || state.workspace_has_sync_binding(&scope),
        || require_whole_mode(&state, &scope.partition),
        || {
            let verified = state.workspace_scope_for(Some(&scope.id))?;
            if verified.root.path() != scope.root.path() {
                return Err(AppError::new(
                    ErrorCode::ExternalModificationConflict,
                    "工作区根目录已变化，请重新确认远端设置",
                ));
            }
            if state.cloud.get_binding(&scope.partition).is_some() {
                return Err(AppError::invalid_argument(
                    "请先解除此工作区的云端仓库绑定，再配置旧 Gitee PAT 远端",
                ));
            }
            state.update_config(|config| {
                apply_workspace_remote(config, &target, current.as_deref(), &patch)
            })
        },
    )?;
    log::info!("Gitee 仓库配置已更新（按工作区保存）");
    Ok(state.effective_config())
}

/// 只更新目标工作区的远端条目；目标不是当前工作区时不得改写当前顶层配置/owner。
fn apply_workspace_remote(
    config: &mut AppConfig,
    target_id: &str,
    current_id: Option<&str>,
    patch: &ConfigPatch,
) {
    if current_id == Some(target_id) {
        config_service::apply_patch(config, patch);
        config.gitee_owner_workspace = Some(target_id.to_string());
        config.gitee_workspace_remotes.insert(
            target_id.to_string(),
            WorkspaceRemoteConfig {
                remote_url: config.gitee_remote_url.clone(),
                username: config.gitee_username.clone(),
                branch: Some(config.gitee_branch.clone()),
            },
        );
        return;
    }
    // 非当前工作区（例如克隆完成后按登记 UUID 写入）：只写它自己的条目，
    // 顶层当前配置、owner 与设备名都保持不变。
    config.gitee_workspace_remotes.insert(
        target_id.to_string(),
        WorkspaceRemoteConfig {
            remote_url: patch.gitee_remote_url.clone(),
            username: patch.gitee_username.clone(),
            branch: Some(
                patch
                    .gitee_branch
                    .clone()
                    .unwrap_or_else(|| "main".to_string()),
            ),
        },
    );
}

#[tauri::command]
pub async fn git_test_remote(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<RemoteInfo, AppError> {
    let (scope, permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    require_whole_mode(&state, &scope.partition)?;
    let config = state.effective_config_for(Some(&scope.id));
    let (options, auth) = state
        .cloud
        .resolve_sync_context(&scope.root, &scope.partition, &config)
        .await?;
    run_blocking("git_test_remote", move || {
        let _permit = permit;
        git_sync::remote_info(&options.remote_url, auth.as_ref())
    })
    .await
}

#[tauri::command]
pub fn git_disconnect_remote(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<AppConfig, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    state.sync_policy.while_idle(&scope.partition, || {
        require_whole_mode(&state, &scope.partition)?;
        state.update_config(|config| {
            config.gitee_workspace_remotes.remove(&scope.id);
            if config.gitee_owner_workspace.as_deref() == Some(scope.id.as_str()) {
                config.gitee_owner_workspace = None;
                config.gitee_remote_url = None;
                config.gitee_username = None;
                config.last_sync_at = None;
            }
        })
    })?;
    // 解除绑定与主动删除共享兼容凭据是两个操作。其他注册/旧库仍可能使用它。
    log::info!("已断开当前工作区的 Gitee 仓库配置（本地 Git 仓库保留）");
    Ok(state.effective_config_for(Some(&scope.id)))
}

/// 克隆远端仓库到用户选择的空目录，随后由前端调用 workspace_set_root 切换工作区。
/// `workspace_id` 是发起克隆时确认的来源工作区；等待期间切换当前工作区不得改变克隆来源。
#[tauri::command]
pub async fn sync_clone_repository(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    target_path: String,
    branch: Option<String>,
    workspace_id: Option<String>,
    expected_remote_url: Option<String>,
    expected_account_id: Option<String>,
) -> Result<WorkspaceInspection, AppError> {
    let (scope, permit) = state.begin_remote_workspace(workspace_id.as_deref(), false)?;
    require_whole_mode(&state, &scope.partition)?;
    let _guard = state.repo_locks.try_acquire(scope.root.path())?;
    let config = state.effective_config_for(Some(&scope.id));
    let binding = state.cloud.get_binding(&scope.partition);
    let expected_remote_url = expected_remote_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let mut branch = branch
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let remote_url = if let Some(binding) = &binding {
        let legacy_pat =
            binding.mode == "pat" && binding.provider == "gitee" && binding.account_id.is_none();
        if legacy_pat {
            if expected_account_id.is_some() {
                return Err(clone_source_changed());
            }
        } else {
            if binding.account_id.as_deref() != expected_account_id.as_deref()
                || expected_account_id.is_none()
                || branch
                    .as_ref()
                    .is_some_and(|value| value != &binding.branch)
                || expected_remote_url.is_none()
            {
                return Err(clone_source_changed());
            }
            branch = Some(binding.branch.clone());
        }
        binding.remote_url.as_str()
    } else {
        if expected_account_id.is_some() {
            return Err(clone_source_changed());
        }
        config.gitee_remote_url.as_deref().ok_or_else(|| {
            AppError::new(ErrorCode::SyncNotConfigured, "尚未配置此工作区的远端仓库")
        })?
    };
    if let Some(expected) = expected_remote_url {
        if !sync_service::same_remote(remote_url, expected) {
            return Err(clone_source_changed());
        }
    }
    let target = PathBuf::from(&target_path);
    if !target.is_absolute() || state.workspace_for_path(&target).is_some() {
        return Err(AppError::invalid_argument(
            "请选择已登记工作区以外的空目录作为克隆目标",
        ));
    }
    let parent = git_sync::default_clone_parent(&target)?;
    let target_name = target
        .file_name()
        .ok_or_else(|| AppError::invalid_argument("目标目录缺少名称"))?;
    // Reserve the same identity before and after a new directory is created.
    let reserved_target = parent
        .canonicalize()
        .unwrap_or_else(|_| parent.clone())
        .join(target_name);
    let _target_guard = state.repo_locks.try_acquire(&reserved_target)?;
    if state.workspace_for_path(&target).is_some() {
        return Err(AppError::invalid_argument(
            "请选择已登记工作区以外的空目录作为克隆目标",
        ));
    }
    let (options, auth) = state
        .cloud
        .resolve_sync_context(&scope.root, &scope.partition, &config)
        .await?;
    run_blocking("sync_clone_repository", move || {
        let _permit = permit;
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

fn clone_source_changed() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "发起时确认的克隆来源已变化，请重新确认账号、仓库和分支",
    )
}

#[tauri::command]
pub async fn cloud_copy_cloned_binding(
    _caller: SyncMainWindow,
    state: State<'_, AppState>,
    source_workspace_id: String,
    target_workspace_id: String,
    expected_account_id: String,
    expected_remote_url: String,
    expected_branch: String,
) -> Result<CloudBindingDto, AppError> {
    let (source, _permit) = state.begin_remote_workspace(Some(&source_workspace_id), false)?;
    require_whole_mode(&state, &source.partition)?;
    let target = state.workspace_scope_for(Some(&target_workspace_id))?;
    if source.id == target.id {
        return Err(AppError::invalid_argument("克隆绑定的目标必须是独立工作区"));
    }
    let _source_guard = state.repo_locks.try_acquire(source.root.path())?;
    let _target_guard = state.repo_locks.try_acquire(target.root.path())?;
    require_whole_mode(&state, &target.partition)?;
    let binding = state
        .cloud
        .get_binding(&source.partition)
        .ok_or_else(clone_source_changed)?;
    if binding.account_id.as_deref() != Some(expected_account_id.as_str())
        || !sync_service::same_remote(&binding.remote_url, &expected_remote_url)
        || binding.branch != expected_branch
    {
        return Err(clone_source_changed());
    }
    let clone_root = target.root.clone();
    let expected_origin = binding.remote_url;
    let branch_for_check = expected_branch.clone();
    run_blocking("cloud_copy_cloned_binding", move || {
        let checked = runner::run_git(
            clone_root.path(),
            &[
                "config",
                "--local",
                "--no-includes",
                "--get",
                "remote.origin.url",
            ],
            Duration::from_secs(10),
        )?;
        if checked.success
            && !checked.truncated
            && sync_service::same_remote(checked.stdout.trim(), &expected_origin)
            && git_sync::current_branch(clone_root.path()).as_deref()
                == Some(branch_for_check.as_str())
        {
            Ok(())
        } else {
            Err(clone_source_changed())
        }
    })
    .await?;
    state.sync_policy.configure_remote(
        &target.partition,
        || state.workspace_has_sync_binding(&target),
        || require_whole_mode(&state, &target.partition),
        || {
            if state
                .effective_config_for(Some(&target.id))
                .gitee_remote_url
                .is_some()
            {
                return Err(AppError::invalid_argument(
                    "目标工作区已有旧 Gitee PAT 远端，不能复制绑定",
                ));
            }
            let verified = state.workspace_scope_for(Some(&target.id))?;
            if verified.root.path() != target.root.path() {
                return Err(clone_source_changed());
            }
            state.cloud.copy_clone_binding(
                &source.partition,
                &expected_account_id,
                &expected_remote_url,
                &expected_branch,
                &target.partition,
            )
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn remote(remote_url: &str, branch: &str) -> WorkspaceRemoteConfig {
        WorkspaceRemoteConfig {
            remote_url: Some(remote_url.to_string()),
            username: Some("user-a".to_string()),
            branch: Some(branch.to_string()),
        }
    }

    /// F02：克隆完成后按新 UUID 写入绑定，不得改写当前工作区与其他库。
    #[test]
    fn configuring_non_current_workspace_keeps_current_configuration() {
        let mut config = AppConfig {
            gitee_remote_url: Some("R0".to_string()),
            gitee_username: Some("user-a".to_string()),
            gitee_branch: "main".to_string(),
            gitee_owner_workspace: Some("ws-a".to_string()),
            ..AppConfig::default()
        };
        config
            .gitee_workspace_remotes
            .insert("ws-a".to_string(), remote("R0", "main"));
        let patch = ConfigPatch {
            gitee_remote_url: Some("R1".to_string()),
            gitee_username: Some("user-clone".to_string()),
            gitee_branch: Some("clone-branch".to_string()),
            device_name: Some("PC-CLONE".to_string()),
            ..ConfigPatch::default()
        };

        apply_workspace_remote(&mut config, "ws-clone", Some("ws-a"), &patch);

        // 当前工作区与顶层配置原样保留。
        assert_eq!(config.gitee_remote_url.as_deref(), Some("R0"));
        assert_eq!(config.gitee_owner_workspace.as_deref(), Some("ws-a"));
        assert_eq!(
            config
                .gitee_workspace_remotes
                .get("ws-a")
                .unwrap()
                .remote_url
                .as_deref(),
            Some("R0")
        );
        // 新库使用发起克隆时冻结的值。
        let clone = config
            .gitee_workspace_remotes
            .get("ws-clone")
            .expect("克隆绑定");
        assert_eq!(clone.remote_url.as_deref(), Some("R1"));
        assert_eq!(clone.username.as_deref(), Some("user-clone"));
        assert_eq!(clone.branch.as_deref(), Some("clone-branch"));
    }

    /// F02：配置当前工作区时才更新顶层配置与 owner。
    #[test]
    fn configuring_current_workspace_updates_owner_and_top_level() {
        let mut config = AppConfig::default();
        let patch = ConfigPatch {
            gitee_remote_url: Some("R-current".to_string()),
            gitee_username: Some("user-a".to_string()),
            gitee_branch: Some("main".to_string()),
            ..ConfigPatch::default()
        };
        apply_workspace_remote(&mut config, "ws-a", Some("ws-a"), &patch);
        assert_eq!(config.gitee_remote_url.as_deref(), Some("R-current"));
        assert_eq!(config.gitee_owner_workspace.as_deref(), Some("ws-a"));
        assert_eq!(
            config
                .gitee_workspace_remotes
                .get("ws-a")
                .unwrap()
                .branch
                .as_deref(),
            Some("main")
        );
    }
}

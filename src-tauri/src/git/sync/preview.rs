//! Reviewed plans and approval snapshots.

use super::changes::committed_changes;
use super::changes::detect_conflicts;
use super::changes::initial_pull_target_is_empty;
use super::changes::mark_binary;
use super::changes::merge_operation_in_progress;
use super::changes::outgoing_history_is_in_scope;
use super::changes::remote_all_files;
use super::changes::remote_changes;
use super::changes::remote_folders;
use super::changes::scan_untracked_files;
use super::changes::worktree_changes;
use super::conflicts::active_resolutions;
use super::current_branch;
use super::ensure_repository;
use super::has_head;
use super::is_repository;
use super::repository::ahead_behind;
use super::repository::fetch;
use super::repository::git_best_effort;
use super::repository::git_show_bytes;
use super::repository::merge_base;
use super::repository::remote_heads;
use super::repository::remote_ref;
use super::repository::revert_rejected_remote_ref;
use super::validate_branch;
use super::validate_initial_pull_target;
use super::validate_sync_remote_url;
use super::Resolution;
use super::Resolutions;
use super::SyncOptions;
use crate::domain::dto::SyncChange;
use crate::domain::dto::SyncPreview;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::directory_identity;
use crate::git::auth::GitAuth;
use crate::git::payload;
use crate::git::payload::is_blocked_path;
use crate::git::review_index;
use crate::git::scope;
use crate::git::tree_paths;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;

fn empty_preview(options: &SyncOptions) -> SyncPreview {
    SyncPreview {
        configured: false,
        remote_url: None,
        branch: options.branch.clone(),
        device_name: options.device.clone(),
        repo_initialized: false,
        requires_init: false,
        initial_pull: false,
        available_folders: Vec::new(),
        remote_empty: false,
        local_changes: Vec::new(),
        remote_changes: Vec::new(),
        conflicts: Vec::new(),
        blocked_files: Vec::new(),
        ahead: 0,
        behind: 0,
        can_auto_sync: false,
        warnings: Vec::new(),
        last_sync_at: None,
        revision: None,
    }
}

pub(super) fn stale_preview() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "同步预览已过期，工作区或绑定的远端分支已变化，请重新预览后确认。",
    )
}

pub(super) fn append_revision(hash: &mut Sha256, field: &str) {
    hash.update((field.len() as u64).to_le_bytes());
    hash.update(field.as_bytes());
}

pub(super) fn local_head(root: &Path) -> Option<String> {
    git_best_effort(root, &["rev-parse", "--verify", "HEAD"])
}

pub(super) fn observed_remote_head(root: &Path, branch: &str) -> Option<String> {
    git_best_effort(root, &["rev-parse", "--verify", &remote_ref(branch)])
}

fn check_remote_lineage(root: &Path, remote: &str, branch: &str) -> Result<(), AppError> {
    let Some(local) = payload::worktree_bytes(root, payload::IDENTITY_PATH, 64 * 1024)? else {
        return Ok(());
    };
    let local_lineage = payload::lineage(&local)?;
    let remote_identity = git_show_bytes(root, remote, payload::IDENTITY_PATH)?;
    let conflict = if let Some(bytes) = remote_identity {
        payload::lineage(&bytes)? != local_lineage
    } else if let Some(base) = merge_base(root, branch) {
        git_show_bytes(root, &base, payload::IDENTITY_PATH)?.is_some()
    } else {
        false
    };
    if conflict {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "远端共享工作区身份已变化或删除，请核对绑定及远端历史；本地身份未改动。",
        ));
    }
    Ok(())
}

pub(super) struct LocalApproval {
    pub(super) root_identity: String,
    pub(super) head: Option<String>,
    pub(super) remote_head: Option<String>,
    pub(super) index: Vec<u8>,
    pub(super) files: review_index::ReviewedFiles,
    pub(super) initial_checkout: Option<tempfile::TempDir>,
}

fn stageable(change: &SyncChange) -> bool {
    !is_blocked_path(&change.path) && !change.old_path.as_deref().is_some_and(is_blocked_path)
}

pub(crate) fn validate_folder_configuration(
    root: &Path,
    folders: Option<&[String]>,
) -> Result<(), AppError> {
    payload::validate_repository_config_for_scope(root, folders.is_some())?;
    if is_repository(root) {
        scope::validate_managed(root, folders)?;
    }
    Ok(())
}

fn change_is_in_scope(folders: Option<&[String]>, change: &SyncChange) -> bool {
    scope::includes(folders, &change.path)
        && change
            .old_path
            .as_deref()
            .is_none_or(|path| scope::includes(folders, path))
}

pub(super) fn out_of_scope() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "本地有未同步的范围外文件或提交。请先将相关目录加入同步范围，或切换为全部目录后处理。",
    )
}

fn preview_revision(
    root: &Path,
    options: &SyncOptions,
    worktree: &[SyncChange],
    remote: Option<&str>,
    auth: Option<&GitAuth>,
    resolutions: &Resolutions,
    repo_initialized: bool,
) -> Result<(String, LocalApproval), AppError> {
    let root_identity = directory_identity(root)?;
    let head = repo_initialized.then(|| local_head(root)).flatten();
    let index = if repo_initialized {
        review_index::entries(root, None)?
    } else {
        Vec::new()
    };
    let files = worktree
        .iter()
        .filter(|change| {
            stageable(change) && change_is_in_scope(options.folders.as_deref(), change)
        })
        .flat_map(|change| std::iter::once(change.path.as_str()).chain(change.old_path.as_deref()))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|path| {
            payload::worktree_revision(root, path).map(|version| (path.to_string(), version))
        })
        .collect::<Result<review_index::ReviewedFiles, AppError>>()?;
    let mut hash = Sha256::new();
    append_revision(&mut hash, "quicknote-sync-v2");
    append_revision(&mut hash, &root_identity);
    append_revision(&mut hash, &options.remote_url);
    append_revision(&mut hash, &options.branch);
    append_revision(&mut hash, &options.device);
    append_revision(&mut hash, options.binding_revision.as_deref().unwrap_or(""));
    if let Some(folders) = &options.folders {
        append_revision(&mut hash, "selected-directories");
        for folder in folders {
            append_revision(&mut hash, folder);
        }
    }
    if let Some(auth) = auth {
        append_revision(&mut hash, &auth.username);
    }
    append_revision(&mut hash, remote.unwrap_or(""));
    if repo_initialized {
        append_revision(&mut hash, head.as_deref().unwrap_or(""));
        append_revision(&mut hash, &format!("{:x}", Sha256::digest(&index)));
    }
    for (path, resolution) in resolutions {
        if let Resolution::Reviewed { revision } = resolution {
            append_revision(&mut hash, path);
            append_revision(&mut hash, revision);
        }
    }
    for (path, version) in &files {
        append_revision(&mut hash, path);
        append_revision(&mut hash, version.as_deref().unwrap_or(""));
    }
    Ok((
        format!("{:x}", hash.finalize()),
        LocalApproval {
            root_identity,
            head,
            remote_head: remote.map(str::to_string),
            index,
            files,
            initial_checkout: None,
        },
    ))
}

/// 生成同步预览。会执行 fetch（只读网络操作），不会修改本地文件。
pub fn preview(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    auth: Option<&GitAuth>,
    last_sync_at: Option<String>,
) -> Result<SyncPreview, AppError> {
    prepare_preview(root, options, resolutions, auth, last_sync_at, false).map(|(plan, _)| plan)
}

pub(super) fn prepare_preview(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    auth: Option<&GitAuth>,
    last_sync_at: Option<String>,
    executing: bool,
) -> Result<(SyncPreview, Option<LocalApproval>), AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    let folders = options.folders.as_deref();
    validate_folder_configuration(root, folders)?;
    let mut preview = empty_preview(options);
    preview.configured = true;
    preview.remote_url = Some(options.remote_url.clone());
    preview.last_sync_at = last_sync_at;

    let repo_initialized = is_repository(root);
    let original_head = if repo_initialized {
        local_head(root)
    } else {
        None
    };
    let original_index = if repo_initialized {
        review_index::entries(root, None)?
    } else {
        Vec::new()
    };
    preview.repo_initialized = repo_initialized;
    if let Some(reason) = merge_operation_in_progress(root) {
        preview
            .warnings
            .push(format!("{reason}，请先完成或中止后再同步"));
        return Ok((preview, None));
    }

    if !repo_initialized {
        preview.requires_init = true;
    } else {
        let branch = current_branch(root);
        if let Some(current) = &branch {
            if current != &options.branch {
                preview.warnings.push(format!(
                    "当前分支为 {current}，与配置分支 {} 不一致，请先切换分支",
                    options.branch
                ));
                return Ok((preview, None));
            }
        } else {
            preview
                .warnings
                .push("当前是分离 HEAD，不能自动合并；请先切换到绑定分支".to_string());
            return Ok((preview, None));
        }
    }

    let worktree = if repo_initialized {
        worktree_changes(root)?
    } else {
        scan_untracked_files(root)?
    };
    if repo_initialized && folders.is_some() {
        scope::validate_index(root, folders)?;
    }
    let mut blocked = Vec::new();
    let mut has_outside_changes = false;
    let mut local_map: BTreeMap<String, SyncChange> = BTreeMap::new();
    for change in &worktree {
        if !stageable(change) {
            blocked.push(change.path.clone());
            continue;
        }
        if !change_is_in_scope(folders, change) {
            has_outside_changes = true;
            continue;
        }
        local_map.insert(change.path.clone(), change.clone());
    }
    blocked.sort();
    blocked.dedup();
    let mut initial_checkout = None;
    let remote_head = if repo_initialized {
        let prior_remote = observed_remote_head(root, &options.branch);
        let remote_head = fetch(root, options, auth, prior_remote.as_deref())?;
        let local = local_head(root);
        if let Some(remote) = remote_head.as_deref() {
            let checked = payload::validate_history(root, remote, local.as_deref())
                .and_then(|()| tree_paths::require_unaliased_tree(root, remote))
                .and_then(|()| check_remote_lineage(root, remote, &options.branch));
            if let Err(error) = checked {
                // A rejected object may have been downloaded, but it must not remain
                // reachable through QuickNote's backup-visible tracking reference.
                revert_rejected_remote_ref(root, &options.branch, remote, prior_remote.as_deref())?;
                return Err(error);
            }
            preview.available_folders = remote_folders(root, remote)?;
        }
        if let Some(local) = local.as_deref() {
            payload::validate_history(root, local, remote_head.as_deref())?;
            if let Some(folders) = folders {
                if !outgoing_history_is_in_scope(root, local, remote_head.as_deref(), folders)? {
                    has_outside_changes = true;
                }
            }
        }
        payload::validate_index(root)?;
        preview.remote_empty = remote_head.is_none();
        let base = merge_base(root, &options.branch);
        if let Some(base) = base.as_deref() {
            for change in committed_changes(root, base)? {
                if change_is_in_scope(folders, &change) {
                    local_map.entry(change.path.clone()).or_insert(change);
                } else {
                    has_outside_changes = true;
                }
            }
            let mut remote = remote_changes(root, base, &options.branch, folders.is_some())?;
            for change in &mut remote {
                mark_binary(root, change);
            }
            preview.remote_changes = remote;
        } else if !preview.remote_empty && has_head(root) {
            preview
                .warnings
                .push("本地与远端没有共同历史，不能自动合并".to_string());
            preview.remote_changes = remote_all_files(root, &options.branch)?;
        } else if !preview.remote_empty && !has_head(root) {
            preview.warnings.push(
                "本地仓库尚无提交，远端已有内容；不能自动合并，请改用克隆方式或先手工处理"
                    .to_string(),
            );
            preview.remote_changes = remote_all_files(root, &options.branch)?;
        }
        remote_head
    } else {
        let heads = remote_heads(&std::env::temp_dir(), &options.remote_url, auth)?;
        preview.remote_empty = heads.is_empty();
        if heads.is_empty() {
            preview.warnings.push(
                "当前笔记目录尚未初始化 Git；确认同步后将创建本地仓库并提交允许同步的文件"
                    .to_string(),
            );
            None
        } else if !heads.contains_key(&options.branch) {
            preview.warnings.push(format!(
                "远端没有配置的分支 {}，请检查同步设置中的分支",
                options.branch
            ));
            return Ok((preview, None));
        } else if initial_pull_target_is_empty(root, None)? {
            let mut builder = tempfile::Builder::new();
            builder.prefix(".quicknote-first-pull-");
            let staging = if executing {
                // Both the checkout and installed files must inherit the workspace ACL.
                builder.tempdir_in(root)?
            } else {
                builder.tempdir()?
            };
            ensure_repository(staging.path(), &options.branch)?;
            payload::validate_repository_config(staging.path())?;
            let remote = fetch(staging.path(), options, auth, None)?.ok_or_else(stale_preview)?;
            if heads.get(&options.branch) != Some(&remote) {
                return Err(stale_preview());
            }
            payload::validate_history(staging.path(), &remote, None)?;
            tree_paths::require_unaliased_tree(staging.path(), &remote)?;
            preview.remote_changes = remote_all_files(staging.path(), &options.branch)?;
            preview.available_folders = remote_folders(staging.path(), &remote)?;
            preview.initial_pull = true;
            local_map.clear();
            initial_checkout = Some(staging);
            Some(remote)
        } else {
            preview.warnings.push(
                "远端仓库已有内容且本地目录中还有文件或子目录，不能自动合并；请用另一个空目录克隆"
                    .to_string(),
            );
            None
        }
    };

    preview.local_changes = local_map.into_values().collect();
    preview
        .remote_changes
        .retain(|change| change_is_in_scope(folders, change));
    for change in &mut preview.local_changes {
        mark_binary(root, change);
    }
    preview.blocked_files = blocked;
    let mut valid_resolutions = active_resolutions(root, &options.branch, resolutions);
    valid_resolutions.retain(|path, _| scope::includes(folders, path));
    preview.conflicts = detect_conflicts(
        &preview.local_changes,
        &preview.remote_changes,
        &valid_resolutions,
    );
    if !valid_resolutions.is_empty() {
        preview
            .warnings
            .push(format!("已记录 {} 个冲突解决方案", valid_resolutions.len()));
    }
    if let Some(reason) = merge_operation_in_progress(root) {
        preview.warnings.push(reason);
    }

    preview.ahead = if repo_initialized {
        ahead_behind(root, &options.branch).0
    } else {
        0
    };
    preview.behind = if repo_initialized {
        ahead_behind(root, &options.branch).1
    } else {
        0
    };
    if has_outside_changes {
        preview.warnings.insert(0, out_of_scope().message);
    }
    preview.can_auto_sync = !has_outside_changes
        && preview.conflicts.is_empty()
        && !preview
            .warnings
            .iter()
            .any(|warning| warning.contains("不能自动合并") || warning.contains("不一致"));
    if preview.can_auto_sync {
        let (revision, mut approval) = preview_revision(
            root,
            options,
            &worktree,
            remote_head.as_deref(),
            auth,
            &valid_resolutions,
            repo_initialized,
        )?;
        if approval.head != original_head || approval.index != original_index {
            return Err(stale_preview());
        }
        if let Some(staged) = &initial_checkout {
            let marker = approval
                .files
                .get(payload::IDENTITY_PATH)
                .and_then(|revision| revision.as_deref());
            validate_initial_pull_target(
                root,
                executing.then_some(staged.path()),
                &approval.root_identity,
                marker,
            )?;
        }
        approval.initial_checkout = initial_checkout;
        preview.revision = Some(revision);
        return Ok((preview, Some(approval)));
    }
    Ok((preview, None))
}

//! Execute an approved plan using guarded indexes and fast-forward pushes.

use super::changes::detect_conflicts;
use super::changes::merge_operation_in_progress;
use super::changes::worktree_changes;
use super::conflicts::active_resolutions;
use super::current_branch;
use super::ensure_repository;
use super::preview::local_head;
use super::preview::prepare_preview;
use super::preview::stale_preview;
use super::preview::LocalApproval;
use super::repository::ensure_ignore_file;
use super::repository::git;
use super::repository::git_error;
use super::repository::git_ok;
use super::repository::git_show_bytes;
use super::repository::remote_heads;
use super::repository::remote_ref;
use super::validate_branch;
use super::validate_folder_configuration;
use super::validate_sync_remote_url;
use super::Resolutions;
use super::SyncOptions;
use super::CLONE_TIMEOUT;
use super::DEFAULT_IGNORE;
use super::NETWORK_TIMEOUT;
use super::SYNC_COMMIT_PREFIX;
use crate::domain::dto::SyncChange;
use crate::domain::dto::SyncResult;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::directory_identity;
use crate::git::auth::GitAuth;
use crate::git::payload;
use crate::git::payload::is_blocked_path;
use crate::git::review_index;
use crate::git::runner;
use crate::git::scope;
use crate::git::tree_paths;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;

fn check_cancel(cancel: &AtomicBool) -> Result<(), AppError> {
    if cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(
            ErrorCode::OperationCancelled,
            "同步已取消，本地数据未被修改",
        ));
    }
    Ok(())
}

pub(super) fn commit_message(device: &str) -> String {
    format!(
        "{} {} {}",
        SYNC_COMMIT_PREFIX,
        device,
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    )
}

fn private_git_ok(root: &Path, index: &Path, args: &[&str]) -> Result<String, AppError> {
    let output = runner::run_git_index(root, args, Duration::from_secs(30), index)?;
    if !output.success || output.truncated {
        return Err(git_error("无法构建受审的 Git 暂存区", &output));
    }
    Ok(output.stdout.trim().to_string())
}

pub(super) fn stage_reviewed_paths(
    root: &Path,
    index: &Path,
    approval: &LocalApproval,
) -> Result<(), AppError> {
    let tracked = review_index::paths(&approval.index)?;
    for (path, expected) in &approval.files {
        if expected.is_none() && !tracked.contains(path.as_str()) {
            continue; // Already staged for deletion.
        }
        let mut args = vec!["add", "-A"];
        if path == payload::IDENTITY_PATH {
            // Legacy .gitignore may still exclude the whole .quicknote directory.
            args.push("--force");
        }
        args.extend(["--", path]);
        private_git_ok(root, index, &args)?;
    }
    Ok(())
}

fn stage_generated_ignore(root: &Path, index: &Path) -> Result<(), AppError> {
    let blob = runner::run_git_bytes_input(
        root,
        &["hash-object", "-w", "--stdin", "--no-filters"],
        Duration::from_secs(30),
        None,
        Some(DEFAULT_IGNORE.as_bytes().to_vec()),
        256,
    )?;
    if !blob.success || blob.truncated {
        return Err(stale_preview());
    }
    let id = std::str::from_utf8(&blob.stdout)
        .map_err(|_| stale_preview())?
        .trim();
    private_git_ok(
        root,
        index,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("100644,{id},.gitignore"),
        ],
    )?;
    Ok(())
}

pub(super) fn verified_index_tree(
    root: &Path,
    index: &Path,
    approval: &LocalApproval,
    generated_ignore: bool,
) -> Result<String, AppError> {
    let tree = private_git_ok(root, index, &["write-tree"])?;
    tree_paths::require_unaliased_tree(root, &tree)?;
    let actual_tree = review_index::tree_entries(root, &tree)?;
    let staged = review_index::entries(root, Some(index))?;
    if !review_index::same_entries(&actual_tree, &staged)? {
        return Err(stale_preview());
    }
    let mut reviewed = approval.files.clone();
    if generated_ignore {
        reviewed.insert(
            ".gitignore".to_string(),
            Some(format!("{:x}", Sha256::digest(DEFAULT_IGNORE.as_bytes()))),
        );
    }
    review_index::verify_staged(root, &approval.index, &actual_tree, &reviewed)?;
    review_index::verify_worktree(root, &approval.files)?;
    Ok(tree)
}

fn publish_reviewed_index(
    root: &Path,
    options: &SyncOptions,
    approval: &LocalApproval,
    initialized: bool,
    cancel: &AtomicBool,
) -> Result<(Option<String>, bool), AppError> {
    if directory_identity(root)? != approval.root_identity
        || local_head(root) != approval.head
        || current_branch(root).as_deref() != Some(options.branch.as_str())
    {
        return Err(stale_preview());
    }
    let generated_ignore = initialized && !approval.files.contains_key(".gitignore");
    if generated_ignore && payload::worktree_revision(root, ".gitignore")?.is_some() {
        return Err(stale_preview());
    }

    let mut index = review_index::PrivateIndex::reserve(root, &approval.index)?;
    review_index::verify_worktree(root, &approval.files)?;
    check_cancel(cancel)?;
    stage_reviewed_paths(root, &index.path, approval)?;
    if generated_ignore {
        stage_generated_ignore(root, &index.path)?;
    }
    let tree = verified_index_tree(root, &index.path, approval, generated_ignore)?;
    let same_tree = if let Some(head) = approval.head.as_deref() {
        let refspec = format!("{head}^{{tree}}");
        git_ok(
            root,
            &["rev-parse", "--verify", &refspec],
            Duration::from_secs(15),
            None,
        )? == tree
    } else {
        review_index::tree_entries(root, &tree)?.is_empty()
    };
    if same_tree {
        return Ok((approval.head.clone(), false));
    }
    check_cancel(cancel)?;
    index.prepare_install()?;
    if directory_identity(root)? != approval.root_identity
        || current_branch(root).as_deref() != Some(options.branch.as_str())
    {
        return Err(stale_preview());
    }
    // Build the commit from the exact immutable tree checked above. No command reads
    // the real index to choose what goes into this commit after approval.
    let message = commit_message(&options.device);
    let mut args = vec!["commit-tree", &tree, "-m", &message];
    if let Some(head) = approval.head.as_deref() {
        args.extend(["-p", head]);
    }
    let commit = git_ok(root, &args, Duration::from_secs(60), None)?;
    check_cancel(cancel)?;
    let branch = format!("refs/heads/{}", options.branch);
    let old = approval.head.as_deref().unwrap_or("");
    git_ok(
        root,
        &["update-ref", "-m", "QuickNote sync", &branch, &commit, old],
        Duration::from_secs(30),
        None,
    )?;
    if let Err(error) = index.install() {
        // If the original index cannot be replaced, roll back only our own branch
        // update. Never roll back a ref changed by another Git process.
        let rollback = if old.is_empty() {
            vec!["update-ref", "-d", &branch, &commit]
        } else {
            vec!["update-ref", &branch, old, &commit]
        };
        git_ok(root, &rollback, Duration::from_secs(30), None)?;
        return Err(error);
    }
    Ok((Some(commit), generated_ignore))
}

fn push(
    root: &Path,
    options: &SyncOptions,
    head: &str,
    auth: Option<&GitAuth>,
) -> Result<(), AppError> {
    let output = git(
        root,
        &[
            "push",
            "--no-follow-tags",
            "--",
            &options.remote_url,
            &format!("{head}:refs/heads/{}", options.branch),
        ],
        NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success {
        let text = output.stderr.to_lowercase();
        if text.contains("non-fast-forward") || text.contains("rejected") {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "远端在同步期间有新提交，已停止推送，请重新预览",
            ));
        }
        return Err(git_error("推送到绑定的远端失败", &output));
    }
    Ok(())
}

fn merge_reviewed(
    root: &Path,
    before: &str,
    target: &str,
    ahead: bool,
    reviewed: &BTreeSet<String>,
    options: &SyncOptions,
) -> Result<String, AppError> {
    if !ahead {
        tree_paths::require_unaliased_tree(root, target)?;
        if options.folders.is_some() {
            let entries = review_index::tree_entries(root, target)?;
            scope::validate_checkout_paths(root, review_index::paths(&entries)?)?;
        }
        git_ok(
            root,
            &[
                "merge",
                "--ff-only",
                "--no-autostash",
                "--no-overwrite-ignore",
                target,
            ],
            NETWORK_TIMEOUT,
            None,
        )?;
        return if local_head(root).as_deref() == Some(target) {
            Ok(target.to_string())
        } else {
            Err(stale_preview())
        };
    }
    let prospective = git(
        root,
        &["merge-tree", "--write-tree", before, target],
        NETWORK_TIMEOUT,
        None,
    )?;
    if !matches!(prospective.code, Some(0 | 1)) || prospective.timed_out || prospective.truncated {
        return Err(git_error(
            "无法预先核对合并路径，请用 Git 手工审阅合并",
            &prospective,
        ));
    }
    let expected_tree = prospective
        .stdout
        .lines()
        .next()
        .ok_or_else(stale_preview)?;
    tree_paths::require_unaliased_tree(root, expected_tree)?;
    if options.folders.is_some() {
        let entries = review_index::tree_entries(root, expected_tree)?;
        scope::validate_checkout_paths(root, review_index::paths(&entries)?)?;
        let remote_entries = review_index::tree_entries(root, target)?;
        scope::validate_checkout_paths(root, review_index::paths(&remote_entries)?)?;
    }
    if local_head(root).as_deref() != Some(before) {
        return Err(stale_preview());
    }
    let output = git(
        root,
        &[
            "merge",
            "--no-ff",
            "--no-edit",
            "--no-commit",
            "--no-autostash",
            "--no-overwrite-ignore",
            target,
        ],
        NETWORK_TIMEOUT,
        None,
    )?;
    if !root.join(".git/MERGE_HEAD").is_file() {
        return Err(git_error("无法安全开始合并，本地提交保留", &output));
    }
    let result = (|| {
        let unresolved = git(
            root,
            &["diff", "--name-only", "--diff-filter=U", "-z"],
            Duration::from_secs(30),
            None,
        )?;
        if !unresolved.success
            || unresolved.truncated
            || unresolved
                .stdout
                .split_terminator('\0')
                .any(|path| !reviewed.contains(path))
        {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "合并产生未单独审阅的冲突，已停止；双方提交保留。",
            ));
        }
        let local_tree = review_index::tree_entries(root, before)?;
        let merge_index = review_index::entries(root, None)?;
        let local_paths = review_index::paths(&local_tree)?;
        let indexed_paths = review_index::paths(&merge_index)?;
        let source = format!("--source={before}");
        for path in reviewed {
            if local_paths.contains(path.as_str()) {
                git_ok(
                    root,
                    &["restore", &source, "--staged", "--worktree", "--", path],
                    Duration::from_secs(30),
                    None,
                )?;
            } else if indexed_paths.contains(path.as_str()) {
                // Git may already have applied the deletion through rename detection.
                // An unmerged delete/modify path has no local blob for `restore`.
                let incoming = git_show_bytes(root, target, path)?;
                payload::remove_reviewed_merge_file(root, path, incoming.as_deref())?;
                git_ok(
                    root,
                    &["rm", "--cached", "--force", "--", path],
                    Duration::from_secs(30),
                    None,
                )?;
            } else if payload::worktree_revision(root, path)?.is_some() {
                return Err(stale_preview());
            }
        }
        payload::validate_index(root)?;
        let current_index = review_index::entries(root, None)?;
        let index = review_index::PrivateIndex::reserve(root, &current_index)?;
        let tree = private_git_ok(root, &index.path, &["write-tree"])?;
        tree_paths::require_unaliased_tree(root, &tree)?;
        review_index::verify_merge(
            &review_index::tree_entries(root, expected_tree)?,
            &local_tree,
            &review_index::tree_entries(root, &tree)?,
            reviewed,
        )?;
        if local_head(root).as_deref() != Some(before)
            || current_branch(root).as_deref() != Some(options.branch.as_str())
            || fs_merge_head(root).as_deref() != Some(target)
        {
            return Err(stale_preview());
        }
        let head = git_ok(
            root,
            &[
                "commit-tree",
                &tree,
                "-p",
                before,
                "-p",
                target,
                "-m",
                &commit_message(&options.device),
            ],
            Duration::from_secs(60),
            None,
        )?;
        let branch = format!("refs/heads/{}", options.branch);
        git_ok(
            root,
            &[
                "update-ref",
                "-m",
                "QuickNote sync merge",
                &branch,
                &head,
                before,
            ],
            Duration::from_secs(30),
            None,
        )?;
        drop(index);
        if fs_merge_head(root).as_deref() != Some(target)
            || local_head(root).as_deref() != Some(head.as_str())
        {
            return Err(stale_preview());
        }
        if let Err(error) = git_ok(root, &["merge", "--quit"], Duration::from_secs(30), None) {
            git_ok(
                root,
                &["update-ref", &branch, before, &head],
                Duration::from_secs(30),
                None,
            )?;
            return Err(error);
        }
        Ok(head)
    })();
    result.map_err(|error| {
        if fs_merge_head(root).as_deref() == Some(target) {
            // An external Git command may have staged additional data. Auto-abort
            // could discard it, so leave the recoverable merge for explicit review.
            AppError::new(
                error.code,
                format!("{} 已保留本机合并状态，请在 Git 中检查。", error.message),
            )
        } else {
            error
        }
    })
}

fn fs_merge_head(root: &Path) -> Option<String> {
    std::fs::read_to_string(root.join(".git/MERGE_HEAD"))
        .ok()
        .map(|value| value.trim().to_string())
}

/// 执行同步。调用方必须已获取仓库级互斥锁，并在 UI 层完成所有窗口 flush。
pub fn execute_confirmed(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    cancel: &AtomicBool,
    auth: Option<&GitAuth>,
    expected_revision: Option<&str>,
    install_initial: impl FnOnce(&Path, &str, Option<&str>) -> Result<(), AppError>,
) -> Result<SyncResult, AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    check_cancel(cancel)?;
    let expected_revision = expected_revision.ok_or_else(stale_preview)?;
    let (plan, approved) = prepare_preview(root, options, resolutions, auth, None, true)?;
    if !plan.can_auto_sync || plan.revision.as_deref() != Some(expected_revision) {
        return Err(stale_preview());
    }
    // Keep refs and review evidence pinned to this preview. A fetch during another
    // workspace operation cannot change which commit is merged or pushed here.
    let approval = approved.ok_or_else(stale_preview)?;
    let folders = options.folders.as_deref();
    if let Some(staged) = approval.initial_checkout {
        let remote = approval.remote_head.as_deref().ok_or_else(stale_preview)?;
        check_cancel(cancel)?;
        if let Some(folders) = folders {
            scope::initialize(staged.path(), folders)?;
        }
        git_ok(
            staged.path(),
            &["merge", "--ff-only", "--", remote],
            CLONE_TIMEOUT,
            None,
        )?;
        if folders.is_some() {
            scope::validate_index(staged.path(), folders)?;
        }
        let current = remote_heads(staged.path(), &options.remote_url, auth)?;
        if current.get(&options.branch).map(String::as_str) != Some(remote) {
            return Err(stale_preview());
        }
        let marker = approval
            .files
            .get(payload::IDENTITY_PATH)
            .and_then(|revision| revision.as_deref());
        check_cancel(cancel)?;
        if let Err(error) = install_initial(staged.path(), &approval.root_identity, marker) {
            if error.code == ErrorCode::ExternalModificationConflict && error.details.is_some() {
                let _recovery_path = staged.keep();
            }
            return Err(error);
        }
        return Ok(SyncResult {
            success: true,
            initialized: true,
            committed: false,
            merged: false,
            pushed: false,
            pulled: plan.remote_changes.len() as u32,
            added: 0,
            modified: 0,
            deleted: 0,
            pushed_files: 0,
            message: "首次拉取完成".to_string(),
            warnings: Vec::new(),
        });
    }
    let remote_before = &approval.remote_head;
    let mut valid_resolutions = active_resolutions(root, &options.branch, resolutions);
    valid_resolutions.retain(|path, _| scope::includes(folders, path));
    let reviewed = detect_conflicts(
        &plan.local_changes,
        &plan.remote_changes,
        &Resolutions::new(),
    )
    .into_iter()
    .filter_map(|change| {
        valid_resolutions
            .contains_key(&change.path)
            .then_some(change.path)
    })
    .collect::<BTreeSet<_>>();
    check_cancel(cancel)?;
    let mut warnings = Vec::new();
    let mut result = SyncResult {
        success: false,
        initialized: false,
        committed: false,
        merged: false,
        pushed: false,
        pulled: 0,
        added: 0,
        modified: 0,
        deleted: 0,
        pushed_files: 0,
        message: String::new(),
        warnings: Vec::new(),
    };

    review_index::verify_worktree(root, &approval.files)?;
    validate_folder_configuration(root, folders)?;
    let initialized = ensure_repository(root, &options.branch)?;
    result.initialized = initialized;
    if let Some(folders) = folders {
        if initialized {
            scope::initialize(root, folders)?;
        }
        scope::validate_index(root, Some(folders))?;
    }
    if let Some(current) = current_branch(root) {
        if current != options.branch {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                format!("当前分支为 {current}，与配置分支 {} 不一致", options.branch),
            ));
        }
    }
    if let Some(reason) = merge_operation_in_progress(root) {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            format!("{reason}，请先处理后再同步"),
        ));
    }

    let local_snapshot: Vec<SyncChange> = worktree_changes(root)?
        .into_iter()
        .filter(|change| !is_blocked_path(&change.path))
        .collect();
    for change in &local_snapshot {
        match change.kind.as_str() {
            "added" => result.added += 1,
            "deleted" => result.deleted += 1,
            _ => result.modified += 1,
        }
    }
    check_cancel(cancel)?;
    let (mut reviewed_head, generated_ignore) =
        publish_reviewed_index(root, options, &approval, initialized, cancel)?;
    result.pushed_files = approval.files.len() as u32 + u32::from(generated_ignore);
    result.committed = reviewed_head != approval.head;
    if generated_ignore && ensure_ignore_file(root).is_err() {
        warnings.push("已提交受审的默认忽略规则，但本机未能创建该文件。".into());
    }
    check_cancel(cancel)?;

    if let Some(remote) = remote_before.as_deref() {
        if plan.behind > 0 {
            let before = reviewed_head.as_deref().ok_or_else(stale_preview)?;
            if local_head(root).as_deref() != Some(before) {
                return Err(stale_preview());
            }
            let ahead = result.committed || plan.ahead > 0;
            reviewed_head = Some(merge_reviewed(
                root, before, remote, ahead, &reviewed, options,
            )?);
            result.merged = true;
            result.pulled = plan.remote_changes.len() as u32;
        }
    }
    check_cancel(cancel)?;

    if let Some(head) = reviewed_head {
        if Some(head.as_str()) != remote_before.as_deref() {
            validate_folder_configuration(root, folders)?;
            if folders.is_some() {
                scope::validate_index(root, folders)?;
            }
            payload::validate_history(root, &head, remote_before.as_deref())?;
            let latest = remote_heads(root, &options.remote_url, auth)?;
            if latest.get(&options.branch) != remote_before.as_ref()
                || remote_before.is_none() && !latest.is_empty()
            {
                return Err(stale_preview());
            }
            check_cancel(cancel)?;
            push(root, options, &head, auth)?;
            result.pushed = true;
            let sync_ref = remote_ref(&options.branch);
            if git_ok(
                root,
                &["update-ref", &sync_ref, &head],
                Duration::from_secs(15),
                None,
            )
            .is_err()
            {
                warnings.push("远端已更新，本机同步记录需要重新预览".to_string());
            }
        }
    }
    if !result.pushed && !result.merged && !result.committed {
        result.message = "已是最新，无需同步".to_string();
    } else {
        result.message = "同步完成".to_string();
    }
    result.success = true;
    result.warnings = warnings;
    Ok(result)
}

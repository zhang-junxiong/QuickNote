//! Change discovery, path scopes and initial-pull guards.

use super::current_branch;
use super::preview::local_head;
use super::preview::observed_remote_head;
use super::preview::out_of_scope;
use super::preview::stale_preview;
use super::repository::git;
use super::repository::git_best_effort;
use super::repository::git_error;
use super::repository::remote_ref;
use super::Resolutions;
use super::MAX_CONFLICT_TEXT;
use crate::domain::dto::SyncChange;
use crate::domain::error::AppError;
use crate::filesystem::paths::directory_identity;
use crate::git::payload;
use crate::git::payload::is_blocked_path;
use crate::git::runner;
use crate::git::scope;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

fn change_kind(status: &str) -> &'static str {
    if status.contains('D') {
        "deleted"
    } else if status.contains('A') {
        "added"
    } else if status.contains('R') {
        "renamed"
    } else {
        "modified"
    }
}

/// 解析 `git status --porcelain=v2 -z`。
pub(super) fn parse_status_v2(output: &str) -> Vec<SyncChange> {
    let mut changes = Vec::new();
    let mut tokens = output.split('\0').filter(|token| !token.is_empty());
    while let Some(entry) = tokens.next() {
        if let Some(path) = entry.strip_prefix("? ") {
            changes.push(SyncChange {
                path: path.to_string(),
                kind: "added".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: None,
            });
            continue;
        }
        if entry.starts_with("1 ") {
            let parts: Vec<&str> = entry.splitn(9, ' ').collect();
            if parts.len() < 9 {
                continue;
            }
            changes.push(SyncChange {
                path: parts[8].to_string(),
                kind: change_kind(parts[1]).to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: None,
            });
            continue;
        }
        if entry.starts_with("2 ") {
            let parts: Vec<&str> = entry.splitn(10, ' ').collect();
            if parts.len() < 10 {
                continue;
            }
            let old_path = tokens.next().map(|value| value.to_string());
            changes.push(SyncChange {
                path: parts[9].to_string(),
                kind: "renamed".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path,
            });
            continue;
        }
        if entry.starts_with("u ") {
            let parts: Vec<&str> = entry.splitn(11, ' ').collect();
            if parts.len() >= 11 {
                changes.push(SyncChange {
                    path: parts[10].to_string(),
                    kind: "conflict".to_string(),
                    direction: "both".to_string(),
                    is_binary: false,
                    old_path: None,
                });
            }
        }
    }
    changes
}

pub(super) fn worktree_changes(root: &Path) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--find-renames",
        ],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("读取本地变更失败", &output));
    }
    let mut changes = parse_status_v2(&output.stdout);
    if root.join(payload::IDENTITY_PATH).exists()
        && !changes
            .iter()
            .any(|change| change.path == payload::IDENTITY_PATH)
        && git_best_effort(root, &["ls-files", "--", payload::IDENTITY_PATH]).is_none()
    {
        changes.push(added_file(payload::IDENTITY_PATH.to_string()));
    }
    Ok(changes)
}

fn added_file(path: String) -> SyncChange {
    SyncChange {
        path,
        kind: "added".to_string(),
        direction: "local-to-remote".to_string(),
        is_binary: false,
        old_path: None,
    }
}

/// 解析 `git diff --name-status -z -M`。
fn parse_name_status(output: &str) -> Vec<SyncChange> {
    let mut changes = Vec::new();
    let mut tokens = output.split('\0').filter(|token| !token.is_empty());
    while let Some(status) = tokens.next() {
        let Some(first_char) = status.chars().next() else {
            continue;
        };
        if matches!(first_char, 'R' | 'C') {
            let Some(old_path) = tokens.next() else {
                break;
            };
            let Some(new_path) = tokens.next() else {
                break;
            };
            changes.push(SyncChange {
                path: new_path.to_string(),
                kind: "renamed".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: Some(old_path.to_string()),
            });
            continue;
        }
        let Some(path) = tokens.next() else {
            break;
        };
        let kind = match first_char {
            'A' => "added",
            'D' => "deleted",
            'M' | 'T' => "modified",
            _ => "modified",
        };
        changes.push(SyncChange {
            path: path.to_string(),
            kind: kind.to_string(),
            direction: "local-to-remote".to_string(),
            is_binary: false,
            old_path: None,
        });
    }
    changes
}

pub(super) fn committed_changes(root: &Path, base: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &["diff", "--name-status", "-z", "-M", base, "HEAD"],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("读取本地提交差异失败", &output));
    }
    Ok(parse_name_status(&output.stdout))
}

pub(super) fn remote_changes(
    root: &Path,
    base: &str,
    branch: &str,
    selected_folders: bool,
) -> Result<Vec<SyncChange>, AppError> {
    let renames = if selected_folders {
        "--no-renames"
    } else {
        "-M"
    };
    let output = git(
        root,
        &[
            "diff",
            "--name-status",
            "-z",
            renames,
            base,
            &remote_ref(branch),
        ],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("读取远端差异失败", &output));
    }
    let mut changes = parse_name_status(&output.stdout);
    for change in &mut changes {
        change.direction = "remote-to-local".to_string();
    }
    Ok(changes)
}

pub(super) fn remote_folders(root: &Path, revision: &str) -> Result<Vec<String>, AppError> {
    let output = runner::run_git_bytes(
        root,
        &["ls-tree", "-r", "-d", "--name-only", "-z", revision],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(AppError::invalid_argument("无法完整读取远端文件夹"));
    }
    let paths = std::str::from_utf8(&output.stdout)
        .map_err(|_| AppError::invalid_argument("远端文件夹名称不是有效的 UTF-8"))?;
    Ok(paths
        .split_terminator('\0')
        .filter(|path| scope::selectable_folder(path))
        .map(str::to_string)
        .collect())
}

/// 待推送提交在远端保留完整历史。即使后续提交撤销了范围外改动，也不能上传这些历史版本。
pub(super) fn outgoing_history_is_in_scope(
    root: &Path,
    local: &str,
    remote: Option<&str>,
    folders: &[String],
) -> Result<bool, AppError> {
    let mut args = vec![
        "log",
        "--format=",
        "--name-only",
        "--no-renames",
        "--diff-merges=combined",
        "-z",
        local,
    ];
    if let Some(remote) = remote {
        args.extend(["--not", remote]);
    }
    args.push("--");
    let output = git(root, &args, Duration::from_secs(30), None)?;
    if !output.success || output.truncated {
        return Err(git_error("无法核对待推送提交的同步目录", &output));
    }
    Ok(output
        .stdout
        .split('\0')
        .filter(|path| !path.is_empty())
        .all(|path| scope::includes(Some(folders), path)))
}

pub(crate) fn verify_pending_scope(root: &Path, folders: &[String]) -> Result<(), AppError> {
    // Use the last fetched tip to protect local history while changing checkout.
    // Preview always refreshes the bound branch before any push.
    if let Some((head, remote)) = local_head(root)
        .zip(current_branch(root).and_then(|branch| observed_remote_head(root, &branch)))
    {
        if !outgoing_history_is_in_scope(root, &head, Some(&remote), folders)? {
            return Err(out_of_scope());
        }
    }
    Ok(())
}

pub(super) fn remote_all_files(root: &Path, branch: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &["ls-tree", "-r", "--name-only", "-z", &remote_ref(branch)],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("无法完整读取远端文件", &output));
    }
    Ok(output
        .stdout
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(|path| SyncChange {
            path: path.to_string(),
            kind: "added".to_string(),
            direction: "remote-to-local".to_string(),
            is_binary: is_binary_extension(path),
            old_path: None,
        })
        .collect())
}

pub(super) fn is_binary_extension(path: &str) -> bool {
    let lower = path.to_lowercase();
    [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".pdf", ".zip", ".7z", ".rar",
        ".exe", ".dll", ".so", ".dylib", ".mp3", ".mp4", ".mov", ".woff", ".woff2", ".kdbx",
    ]
    .iter()
    .any(|extension| lower.ends_with(extension))
}

pub(super) fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|byte| *byte == 0)
}

pub(super) fn mark_binary(root: &Path, change: &mut SyncChange) {
    if is_binary_extension(&change.path) {
        change.is_binary = true;
        return;
    }
    for path in std::iter::once(change.path.as_str()).chain(change.old_path.as_deref()) {
        if let Ok(Some(bytes)) = payload::worktree_bytes(root, path, MAX_CONFLICT_TEXT) {
            change.is_binary = looks_binary(&bytes);
            break;
        }
    }
}

pub(super) fn merge_operation_in_progress(root: &Path) -> Option<String> {
    let git_dir = root.join(".git");
    for (file, label) in [
        ("MERGE_HEAD", "未完成的合并"),
        ("rebase-merge", "未完成的 rebase"),
        ("rebase-apply", "未完成的 rebase"),
        ("CHERRY_PICK_HEAD", "未完成的 cherry-pick"),
        ("REVERT_HEAD", "未完成的 revert"),
    ] {
        if git_dir.join(file).exists() {
            return Some(label.to_string());
        }
    }
    if git_dir.join("index.lock").exists() {
        return Some("Git index.lock 存在，可能仍有 Git 操作进行中".to_string());
    }
    None
}

/// 尚未初始化 Git 时扫描本地文件，作为首次同步的新增预览。
pub(super) fn scan_untracked_files(root: &Path) -> Result<Vec<SyncChange>, AppError> {
    fn walk(base: &Path, current: &Path, output: &mut Vec<SyncChange>) -> Result<(), AppError> {
        for entry in std::fs::read_dir(current)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.eq_ignore_ascii_case(".git") || name == "node_modules" {
                continue;
            }
            // 不跟随符号链接，避免预览扫描到工作区外的目标。
            let metadata = std::fs::symlink_metadata(&path)?;
            if crate::services::wiki_model::wiki_link(&metadata) {
                continue;
            }
            let relative = path
                .strip_prefix(base)
                .map(|value| value.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            if relative.is_empty() {
                continue;
            }
            if metadata.is_dir() {
                // Published Wiki paths are checked as individual files; do not skip the namespace.
                if is_blocked_path(&relative)
                    && name != ".quicknote-wiki"
                    && relative != ".quicknote"
                    && !relative.split('/').any(|part| part == ".quicknote-wiki")
                {
                    continue;
                }
                walk(base, &path, output)?;
            } else if metadata.is_file() && !is_blocked_path(&relative) {
                output.push(added_file(relative));
            }
            if output.len() > 5000 {
                return Err(AppError::invalid_argument(
                    "首次同步超过 5000 个文件，无法完整确认；请缩小范围或用受审 Git 提交初始化。",
                ));
            }
        }
        Ok(())
    }

    let mut output = Vec::new();
    walk(root, root, &mut output)?;
    output.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(output)
}

pub(super) fn initial_pull_target_is_empty(
    root: &Path,
    staged: Option<&Path>,
) -> Result<bool, AppError> {
    let root_metadata = std::fs::symlink_metadata(root)?;
    if !root_metadata.is_dir() || crate::services::wiki_model::wiki_link(&root_metadata) {
        return Ok(false);
    }
    if let Some(staged) = staged {
        if staged.parent() != Some(root)
            || !staged
                .file_name()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|name| name.starts_with(".quicknote-first-pull-"))
        {
            return Ok(false);
        }
        let metadata = std::fs::symlink_metadata(staged)?;
        if !metadata.is_dir() || crate::services::wiki_model::wiki_link(&metadata) {
            return Ok(false);
        }
    }
    let mut entries = std::fs::read_dir(root)?.filter(|entry| {
        !entry
            .as_ref()
            .is_ok_and(|entry| Some(entry.path().as_path()) == staged)
    });
    let Some(entry) = entries.next().transpose()? else {
        return Ok(true);
    };
    if entries.next().transpose()?.is_some() || entry.file_name() != ".quicknote" {
        return Ok(false);
    }
    let metadata = std::fs::symlink_metadata(entry.path())?;
    if !metadata.is_dir() || crate::services::wiki_model::wiki_link(&metadata) {
        return Ok(false);
    }
    let mut metadata_entries = std::fs::read_dir(entry.path())?;
    let Some(marker) = metadata_entries.next().transpose()? else {
        return Ok(false);
    };
    let metadata = std::fs::symlink_metadata(marker.path())?;
    Ok(marker.file_name() == "workspace.json"
        && metadata.is_file()
        && !crate::services::wiki_model::wiki_link(&metadata)
        && metadata_entries.next().transpose()?.is_none())
}

pub(crate) fn validate_initial_pull_target(
    root: &Path,
    staged: Option<&Path>,
    expected_root_identity: &str,
    expected_marker_revision: Option<&str>,
) -> Result<(), AppError> {
    if directory_identity(root)? != expected_root_identity
        || !initial_pull_target_is_empty(root, staged)?
        || payload::worktree_revision(root, payload::IDENTITY_PATH)?.as_deref()
            != expected_marker_revision
    {
        return Err(stale_preview());
    }
    Ok(())
}

fn path_set(changes: &[SyncChange]) -> BTreeSet<String> {
    let mut paths = BTreeSet::new();
    for change in changes {
        paths.insert(change.path.clone());
        if let Some(old_path) = &change.old_path {
            paths.insert(old_path.clone());
        }
    }
    paths
}

pub(super) fn detect_conflicts(
    local: &[SyncChange],
    remote: &[SyncChange],
    resolutions: &Resolutions,
) -> Vec<SyncChange> {
    let local_paths = path_set(local);
    let mut conflicts = Vec::new();
    for remote_change in remote {
        if !local_paths.contains(&remote_change.path) {
            continue;
        }
        if resolutions.contains_key(&remote_change.path) {
            continue;
        }
        let local_change = local
            .iter()
            .find(|change| change.path == remote_change.path);
        if local_change.map(|change| change.kind.as_str()) == Some("deleted")
            && remote_change.kind == "deleted"
        {
            continue;
        }
        conflicts.push(SyncChange {
            path: remote_change.path.clone(),
            kind: "conflict".to_string(),
            direction: "both".to_string(),
            is_binary: local_change.map(|change| change.is_binary).unwrap_or(false)
                || remote_change.is_binary,
            old_path: remote_change.old_path.clone(),
        });
    }
    conflicts
}

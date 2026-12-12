//! Conflict inspection and reviewed resolutions.

use super::changes::is_binary_extension;
use super::changes::looks_binary;
use super::is_repository;
use super::preview::append_revision;
use super::preview::local_head;
use super::preview::observed_remote_head;
use super::preview::out_of_scope;
use super::preview::stale_preview;
use super::repository::git_ok;
use super::repository::git_show_bytes;
use super::repository::merge_base;
use super::validate_branch;
use super::validate_folder_configuration;
use super::Resolution;
use super::Resolutions;
use super::MAX_CONFLICT_TEXT;
use crate::domain::dto::ConflictDetail;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::directory_identity;
use crate::filesystem::paths::validate_relative;
use crate::git::payload;
use crate::git::payload::is_blocked_path;
use crate::git::scope;
use sha2::Digest;
use sha2::Sha256;
use std::path::Path;
use std::time::Duration;

fn read_conflict_content(bytes: Option<Vec<u8>>) -> (Option<String>, bool) {
    let Some(bytes) = bytes else {
        return (None, false);
    };
    if looks_binary(&bytes) || bytes.len() > MAX_CONFLICT_TEXT {
        return (None, true);
    }
    match String::from_utf8(bytes) {
        Ok(text) => (Some(text), false),
        Err(_) => (None, true),
    }
}

fn conflict_revision(root: &Path, branch: &str, path: &str) -> Result<String, AppError> {
    validate_branch(branch)?;
    if is_blocked_path(path) {
        return Err(AppError::invalid_argument("不允许对受保护路径进行冲突处理"));
    }
    let remote = observed_remote_head(root, branch).ok_or_else(stale_preview)?;
    let mut hash = Sha256::new();
    append_revision(&mut hash, "quicknote-sync-conflict-v1");
    append_revision(&mut hash, &directory_identity(root)?);
    append_revision(&mut hash, branch);
    append_revision(&mut hash, path);
    append_revision(&mut hash, &remote);
    append_revision(&mut hash, local_head(root).as_deref().unwrap_or(""));
    append_revision(
        &mut hash,
        payload::worktree_revision(root, path)?
            .as_deref()
            .unwrap_or(""),
    );
    Ok(format!("{:x}", hash.finalize()))
}

pub fn require_conflict_revision(
    root: &Path,
    branch: &str,
    path: &str,
    expected: Option<&str>,
    folders: Option<&[String]>,
) -> Result<(), AppError> {
    validate_folder_configuration(root, folders)?;
    if !scope::includes(folders, path) {
        return Err(out_of_scope());
    }
    let current = conflict_revision(root, branch, path)?;
    if Some(current.as_str()) != expected {
        return Err(stale_preview());
    }
    Ok(())
}

pub fn reviewed_resolution(root: &Path, branch: &str, path: &str) -> Result<Resolution, AppError> {
    Ok(Resolution::Reviewed {
        revision: conflict_revision(root, branch, path)?,
    })
}

pub(super) fn active_resolutions(
    root: &Path,
    branch: &str,
    resolutions: &Resolutions,
) -> Resolutions {
    resolutions
        .iter()
        .filter_map(|(path, resolution)| {
            let Resolution::Reviewed { revision } = resolution else {
                return None;
            };
            conflict_revision(root, branch, path)
                .ok()
                .filter(|current| current == revision)
                .map(|_| (path.clone(), resolution.clone()))
        })
        .collect()
}

pub fn conflict_detail(
    root: &Path,
    branch: &str,
    path: &str,
    folders: Option<&[String]>,
) -> Result<ConflictDetail, AppError> {
    validate_relative(path)?;
    validate_branch(branch)?;
    if !is_repository(root) {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "当前笔记目录不是 Git 仓库",
        ));
    }
    validate_folder_configuration(root, folders)?;
    if !scope::includes(folders, path) {
        return Err(out_of_scope());
    }
    let revision = conflict_revision(root, branch, path)?;
    if path.to_ascii_lowercase().ends_with(".kdbx") {
        return Ok(ConflictDetail {
            revision: Some(revision),
            path: path.to_owned(),
            local_content: None,
            remote_content: None,
            base_content: None,
            is_binary: true,
            local_label: "本地版本".to_owned(),
            remote_label: format!("绑定的远端 {branch}"),
        });
    }
    let local_bytes = payload::worktree_bytes(root, path, 64 * 1024 * 1024)?;
    let remote_bytes = remote_file_for_resolution(root, branch, path)?;
    let base_bytes =
        merge_base(root, branch).and_then(|base| git_show_bytes(root, &base, path).ok().flatten());
    let (local_content, local_binary) = read_conflict_content(local_bytes);
    let (remote_content, remote_binary) = read_conflict_content(remote_bytes);
    let (base_content, base_binary) = read_conflict_content(base_bytes);
    Ok(ConflictDetail {
        revision: Some(revision),
        path: path.to_string(),
        local_content,
        remote_content,
        base_content,
        is_binary: local_binary || remote_binary || base_binary || is_binary_extension(path),
        local_label: "本地版本".to_string(),
        remote_label: format!("绑定的远端 {branch}"),
    })
}

pub fn remote_file_for_resolution(
    root: &Path,
    branch: &str,
    path: &str,
) -> Result<Option<Vec<u8>>, AppError> {
    validate_branch(branch)?;
    if is_blocked_path(path) {
        return Err(AppError::invalid_argument("不允许读取受保护路径"));
    }
    let head = observed_remote_head(root, branch).ok_or_else(stale_preview)?;
    let path_match = git_ok(
        root,
        &["ls-tree", "-r", "--name-only", "-z", &head, "--", path],
        Duration::from_secs(30),
        None,
    )?;
    if path_match.is_empty() {
        return Ok(None);
    }
    let bytes = git_show_bytes(root, &head, path)?.ok_or_else(stale_preview)?;
    payload::check_vault_file(path, &bytes)?;
    Ok(Some(bytes))
}

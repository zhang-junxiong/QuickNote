use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::domain::error::{AppError, ErrorCode};
use crate::services::wiki_model::open_bounded_regular_file;

use super::{payload, runner};

const TIMEOUT: Duration = Duration::from_secs(30);

pub(super) type ReviewedFiles = BTreeMap<String, Option<String>>;

fn stale() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "暂存区或本地文件已变化，请重新预览后确认。",
    )
}

pub(super) fn entries(root: &Path, index: Option<&Path>) -> Result<Vec<u8>, AppError> {
    let output = runner::run_git_bytes_index(
        root,
        &["ls-files", "--stage", "-z"],
        TIMEOUT,
        None,
        None,
        runner::BINARY_OUTPUT_LIMIT,
        index,
    )?;
    if !output.success || output.truncated {
        return Err(stale());
    }
    Ok(output.stdout)
}

pub(super) fn tree_entries(root: &Path, tree: &str) -> Result<Vec<u8>, AppError> {
    let output = runner::run_git_bytes(root, &["ls-tree", "-r", "-z", tree], TIMEOUT, None)?;
    if !output.success || output.truncated {
        return Err(stale());
    }
    let text = std::str::from_utf8(&output.stdout).map_err(|_| stale())?;
    let mut entries = Vec::new();
    for row in text.split_terminator('\0') {
        let (fields, path) = row.split_once('\t').ok_or_else(stale)?;
        let fields: Vec<_> = fields.split(' ').collect();
        let [mode, "blob", id] = fields.as_slice() else {
            return Err(stale());
        };
        entries.extend_from_slice(format!("{mode} {id} 0\t{path}\0").as_bytes());
    }
    Ok(entries)
}

pub(super) fn same_entries(left: &[u8], right: &[u8]) -> Result<bool, AppError> {
    Ok(parse_entries(left)? == parse_entries(right)?)
}

pub(super) fn paths(entries: &[u8]) -> Result<BTreeSet<&str>, AppError> {
    let text = std::str::from_utf8(entries).map_err(|_| stale())?;
    text.split_terminator('\0')
        .map(|row| row.split_once('\t').map(|(_, path)| path).ok_or_else(stale))
        .collect()
}

pub(super) fn verify_merge(
    prospective: &[u8],
    local: &[u8],
    merged: &[u8],
    overrides: &BTreeSet<String>,
) -> Result<(), AppError> {
    let mut expected = parse_entries(prospective)?;
    let local = parse_entries(local)?;
    for path in overrides {
        if let Some(row) = local.get(path.as_str()) {
            expected.insert(path.as_str(), *row);
        } else {
            expected.remove(path.as_str());
        }
    }
    if expected != parse_entries(merged)? {
        return Err(stale());
    }
    Ok(())
}

fn parse_entries(bytes: &[u8]) -> Result<BTreeMap<&str, (&str, &str)>, AppError> {
    let text = std::str::from_utf8(bytes).map_err(|_| stale())?;
    let mut rows = BTreeMap::new();
    let mut folded = BTreeSet::new();
    for row in text.split_terminator('\0') {
        let (fields, path) = row.split_once('\t').ok_or_else(stale)?;
        let mut fields = fields.split(' ');
        let mode = fields.next().ok_or_else(stale)?;
        let id = fields.next().ok_or_else(stale)?;
        if !matches!(mode, "100644" | "100755")
            || fields.next() != Some("0")
            || fields.next().is_some()
            || !folded.insert(path.to_lowercase())
            || payload::is_blocked_path(path)
        {
            return Err(stale());
        }
        rows.insert(path, (mode, id));
    }
    Ok(rows)
}

pub(super) fn verify_worktree(root: &Path, reviewed: &ReviewedFiles) -> Result<(), AppError> {
    for (path, expected) in reviewed {
        if &payload::worktree_revision(root, path)? != expected {
            return Err(stale());
        }
    }
    Ok(())
}

/// Verify actual Git blob content and deletions as well as the unchanged part of the index.
pub(super) fn verify_staged(
    root: &Path,
    original: &[u8],
    staged: &[u8],
    reviewed: &ReviewedFiles,
) -> Result<(), AppError> {
    let original = parse_entries(original)?;
    let staged = parse_entries(staged)?;
    let untouched = |path: &str| !reviewed.contains_key(path);
    if original
        .iter()
        .filter(|(path, _)| untouched(path))
        .ne(staged.iter().filter(|(path, _)| untouched(path)))
    {
        return Err(stale());
    }
    let mut objects = Vec::new();
    for (path, version) in reviewed {
        match (version.as_deref(), staged.get(path.as_str())) {
            (Some(version), Some((mode, id))) => objects.push((*id, *mode, path.as_str(), version)),
            (None, None) => {}
            _ => return Err(stale()),
        }
    }
    payload::validate_reviewed_blobs(root, objects)
}

/// Keep the real index untouched until the verified tree and branch update are ready.
pub(super) struct PrivateIndex {
    pub path: PathBuf,
    live: PathBuf,
    lock_path: PathBuf,
    lock: Option<File>,
    owns_lock: bool,
}

impl PrivateIndex {
    pub(super) fn reserve(root: &Path, approved: &[u8]) -> Result<Self, AppError> {
        let git = root.canonicalize()?.join(".git");
        let lock_path = git.join("index.lock");
        let lock = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&lock_path)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::AlreadyExists {
                    AppError::new(
                        ErrorCode::GitRepositoryBusy,
                        "Git 暂存区已锁定，请关闭其他 Git 操作后重试。",
                    )
                } else {
                    error.into()
                }
            })?;
        let index = Self {
            path: git.join(format!("quicknote-index-{}", uuid::Uuid::new_v4().simple())),
            live: git.join("index"),
            lock_path,
            lock: Some(lock),
            owns_lock: true,
        };
        if entries(root, None)? != approved {
            return Err(stale());
        }
        match fs::symlink_metadata(&index.live) {
            Ok(_) => {
                let mut source =
                    open_bounded_regular_file(&index.live, 64 * 1024 * 1024, "Git 暂存区")?;
                let mut private = OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&index.path)?;
                io::copy(&mut source, &mut private)?;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        if entries(root, Some(&index.path))? != approved {
            return Err(stale());
        }
        Ok(index)
    }

    pub(super) fn prepare_install(&mut self) -> Result<(), AppError> {
        let mut source = open_bounded_regular_file(&self.path, 64 * 1024 * 1024, "Git 暂存区")?;
        let mut lock = self.lock.take().ok_or_else(stale)?;
        io::copy(&mut source, &mut lock)?;
        lock.sync_all()?;
        Ok(())
    }

    pub(super) fn install(mut self) -> Result<(), AppError> {
        fs::rename(&self.lock_path, &self.live)?;
        self.owns_lock = false;
        Ok(())
    }
}

impl Drop for PrivateIndex {
    fn drop(&mut self) {
        drop(self.lock.take());
        let _ = fs::remove_file(&self.path);
        let _ = fs::remove_file(self.path.with_extension("lock"));
        if self.owns_lock {
            let _ = fs::remove_file(&self.lock_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_proof_allows_only_the_reviewed_override_of_the_prospective_tree() {
        let projected = b"100644 projected 0\tmerge.md\0\
                          100644 expected 0\tunrelated.md\0";
        let local = b"100644 local 0\tmerge.md\0";
        let reviewed = BTreeSet::from(["merge.md".to_string()]);
        let expected = b"100644 local 0\tmerge.md\0\
                         100644 expected 0\tunrelated.md\0";
        verify_merge(projected, local, expected, &reviewed).unwrap();
        let extra_staged_bytes = b"100644 local 0\tmerge.md\0\
                                  100644 changed 0\tunrelated.md\0";
        assert_eq!(
            verify_merge(projected, local, extra_staged_bytes, &reviewed)
                .unwrap_err()
                .code,
            ErrorCode::GitMergeConflict
        );
    }
}

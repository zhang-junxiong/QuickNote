use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::validate_relative;

use super::runner;

fn invalid_tree_path() -> AppError {
    AppError::new(
        ErrorCode::PathOutsideWorkspace,
        "Git 文件树包含 Windows 无法独立保存的路径，请先在仓库中处理命名冲突",
    )
}

pub(super) fn require_unaliased_paths(entries: &[u8]) -> Result<(), AppError> {
    if entries.is_empty() {
        return Ok(());
    }
    let entries = entries.strip_suffix(b"\0").ok_or_else(invalid_tree_path)?;
    struct TreeName<'a> {
        spelling: &'a str,
        directory: bool,
        slot: usize,
    }
    let mut names = HashMap::<(usize, String), TreeName<'_>>::new();
    for relative in entries.split(|byte| *byte == 0) {
        let relative = std::str::from_utf8(relative).map_err(|_| invalid_tree_path())?;
        validate_relative(relative)?;
        let mut parent = 0;
        let mut parts = relative.split('/').peekable();
        while let Some(part) = parts.next() {
            if part.is_empty()
                || part.ends_with(['.', ' '])
                || part.contains(['<', '>', ':', '"', '|', '?', '*'])
                || part.chars().any(char::is_control)
            {
                return Err(invalid_tree_path());
            }
            let directory = parts.peek().is_some();
            let slot = names.len() + 1;
            match names.entry((parent, part.to_uppercase())) {
                Entry::Occupied(entry) => {
                    let prior = entry.get();
                    if prior.spelling != part || !prior.directory || !directory {
                        return Err(invalid_tree_path());
                    }
                    parent = prior.slot;
                }
                Entry::Vacant(entry) => {
                    entry.insert(TreeName {
                        spelling: part,
                        directory,
                        slot,
                    });
                    parent = slot;
                }
            }
        }
    }
    Ok(())
}

/// Verify that a tree can be represented on Windows before checking it out.
pub(super) fn require_unaliased_tree(root: &Path, treeish: &str) -> Result<(), AppError> {
    if treeish.is_empty() || treeish.starts_with('-') {
        return Err(invalid_tree_path());
    }
    let output = runner::run_git_bytes(
        root,
        &["ls-tree", "-r", "-z", "--name-only", "--full-tree", treeish],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(invalid_tree_path());
    }
    require_unaliased_paths(&output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_file_and_directory_case_aliases() {
        for paths in [
            &b"A.md\0a.md\0"[..],
            b"Notes/a.md\0notes/b.md\0",
            b"A.md\0a.md/notes.md\0",
            b"A.md\0a.md.\0",
        ] {
            assert!(require_unaliased_paths(paths).is_err());
        }
        assert!(require_unaliased_paths(b"Notes/a.md\0Notes/b.md\0Other/a.md\0").is_ok());
        assert!(require_unaliased_paths("目录/笔记.md\0目录/附件.png\0".as_bytes()).is_ok());
        assert!(require_unaliased_paths("σ.md\0ς.md\0".as_bytes()).is_err());
    }

    #[test]
    fn rejects_a_case_colliding_git_tree_before_checkout() {
        let root = tempfile::tempdir().expect("测试仓库");
        let timeout = Duration::from_secs(30);
        assert!(
            runner::run_git(root.path(), &["init"], timeout)
                .unwrap()
                .success
        );
        let git_write = |args: &[&str], input: Vec<u8>| {
            let output =
                runner::run_git_bytes_input(root.path(), args, timeout, None, Some(input), 1024)
                    .expect("写入合成 Git 对象");
            assert!(output.success);
            String::from_utf8(output.stdout)
                .expect("Git 对象摘要")
                .trim()
                .to_string()
        };
        let blob = git_write(&["hash-object", "-w", "--stdin"], b"# synthetic\n".to_vec());
        let paths = format!(
            "100644 blob {blob}\tA.md{nul}100644 blob {blob}\ta.md{nul}",
            nul = '\0'
        );
        let tree = git_write(&["mktree", "-z"], paths.into_bytes());
        assert_eq!(
            require_unaliased_tree(root.path(), &tree).unwrap_err().code,
            ErrorCode::PathOutsideWorkspace
        );
    }
}

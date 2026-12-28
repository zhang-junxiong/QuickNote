use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::services::wiki_model::wiki_link;

use super::{payload, runner};

const PATTERNS: &str = ".git/info/sparse-checkout";
const ENABLED: &str = "core.sparsecheckout";
const CONE: &str = "core.sparsecheckoutcone";
const SHARED_IMAGES: &str = "assets/images";
const SHARED_FILES: [&str; 3] = [payload::IDENTITY_PATH, ".gitignore", ".gitattributes"];
const TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) type FolderScope = Option<Vec<String>>;

pub(crate) fn selectable_folder(folder: &str) -> bool {
    folder.len() <= 4096
        && !payload::is_blocked_path(&format!("{folder}/note.md"))
        && !folder.split('/').any(|part| {
            part.eq_ignore_ascii_case(".quicknote-wiki")
                || matches!(
                    part.to_ascii_lowercase().as_str(),
                    ".gitignore" | ".gitattributes"
                )
        })
}

pub(crate) fn normalize(folders: FolderScope) -> Result<FolderScope, AppError> {
    let Some(mut folders) = folders else {
        return Ok(None);
    };
    if folders.is_empty() || folders.len() > 1024 {
        return Err(AppError::invalid_argument("请选择 1 至 1024 个同步目录"));
    }
    let mut prefixes = BTreeMap::new();
    for folder in &folders {
        if !selectable_folder(folder) {
            return Err(AppError::invalid_argument(
                "同步目录必须是仓库中的普通相对目录",
            ));
        }
        for prefix in folder
            .match_indices('/')
            .map(|(end, _)| &folder[..end])
            .chain([folder.as_str()])
        {
            if prefixes
                .insert(prefix.to_lowercase(), prefix)
                .is_some_and(|prior| prior != prefix)
            {
                return Err(AppError::invalid_argument("同步目录包含仅大小写不同的路径"));
            }
        }
    }
    folders.sort_unstable();
    folders.dedup();
    Ok(Some(folders))
}

fn within(path: &str, directory: &str) -> bool {
    path.strip_prefix(directory)
        .is_some_and(|rest| rest.starts_with('/'))
}

pub(crate) fn includes_payload(folders: Option<&[String]>, path: &str) -> bool {
    !payload::is_blocked_path(path) && includes(folders, path)
}

pub(crate) fn includes(folders: Option<&[String]>, path: &str) -> bool {
    let Some(folders) = folders else {
        return true;
    };
    SHARED_FILES.contains(&path)
        || within(path, SHARED_IMAGES)
        || folders.iter().any(|folder| within(path, folder))
}

fn patterns(folders: Option<&[String]>) -> Vec<u8> {
    let Some(folders) = folders else {
        // Materialize every tracked file before turning sparse checkout off.
        return b"/*\n".to_vec();
    };
    let mut text = String::new();
    for path in SHARED_FILES {
        text.push('/');
        text.push_str(path);
        text.push('\n');
    }
    for folder in std::iter::once(SHARED_IMAGES).chain(folders.iter().map(String::as_str)) {
        text.push('/');
        for character in folder.chars() {
            if matches!(character, '[' | ']' | '!' | '#' | '*' | '?' | '\\') {
                text.push('\\');
            }
            text.push(character);
        }
        text.push_str("/\n");
    }
    text.into_bytes()
}

fn changed_scope() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "Git 检出的目录与 QuickNote 本机保存的范围不一致，请检查本地仓库后重试。",
    )
}

fn dirty_path(path: &str) -> AppError {
    AppError::new(
        ErrorCode::UnsavedChanges,
        format!("变更同步目录可能影响本地文件 {path}，请先同步或保留文件后重试。"),
    )
}

fn plain_item(path: &Path, directory: bool) -> Result<bool, AppError> {
    match fs::symlink_metadata(path) {
        Ok(metadata)
            if !wiki_link(&metadata)
                && if directory {
                    metadata.is_dir()
                } else {
                    metadata.is_file()
                } =>
        {
            Ok(true)
        }
        Ok(_) => Err(changed_scope()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn checked_pattern_path(root: &Path) -> Result<PathBuf, AppError> {
    if !plain_item(&root.join(".git"), true)?
        || !plain_item(&root.join(".git/config"), false)?
        || plain_item(&root.join(".git/config.worktree"), false)?
    {
        return Err(changed_scope());
    }
    plain_item(&root.join(".git/info"), true)?;
    let path = root.join(PATTERNS);
    plain_item(&path, false)?;
    Ok(path)
}

fn read_git(root: &Path, args: &[&str]) -> Result<String, AppError> {
    let output = runner::run_git_bytes(root, args, TIMEOUT, None)?;
    if !output.success || output.truncated {
        return Err(changed_scope());
    }
    String::from_utf8(output.stdout).map_err(|_| changed_scope())
}

pub(crate) fn validate_managed(root: &Path, folders: Option<&[String]>) -> Result<(), AppError> {
    if !plain_item(&root.join(".git"), true)? {
        return Ok(());
    }
    let path = checked_pattern_path(root)?;
    let config = read_git(
        root,
        &["config", "--local", "--no-includes", "--null", "--list"],
    )?;
    let mut enabled = false;
    let mut no_cone = false;
    for entry in config.split_terminator('\0') {
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        match key.to_ascii_lowercase().as_str() {
            ENABLED if !enabled && value == "true" && folders.is_some() => enabled = true,
            CONE if !no_cone && value == "false" && folders.is_some() => no_cone = true,
            ENABLED | CONE | "index.sparse" | "extensions.worktreeconfig" => {
                return Err(changed_scope())
            }
            _ => {}
        }
    }
    if folders.is_some() {
        if !enabled || !no_cone || !plain_item(&path, false)? {
            return Err(changed_scope());
        }
        let expected = patterns(folders);
        if fs::metadata(&path)?.len() != expected.len() as u64 || fs::read(path)? != expected {
            return Err(changed_scope());
        }
    } else if plain_item(&path, false)? {
        return Err(changed_scope());
    }
    Ok(())
}

fn tracked_paths(root: &Path, folders: Option<&[String]>) -> Result<Vec<String>, AppError> {
    let index = read_git(root, &["ls-files", "-v", "-z"])?;
    index
        .split_terminator('\0')
        .map(|entry| {
            let (flag, path) = entry.split_once(' ').ok_or_else(changed_scope)?;
            // Lowercase flags mean that a manual assume-unchanged override could hide edits.
            let expected = if includes(folders, path) { "H" } else { "S" };
            if payload::is_blocked_path(path) || flag != expected {
                return Err(changed_scope()
                    .with_details(format!("Git index: {path} ({flag}, expected {expected})")));
            }
            Ok(path.to_owned())
        })
        .collect()
}

pub(crate) fn validate_index(root: &Path, folders: Option<&[String]>) -> Result<(), AppError> {
    tracked_paths(root, folders).map(|_| ())
}

/// Check the existing worktree route to every tracked path Git may update.
pub(crate) fn validate_checkout_paths<'a>(
    root: &Path,
    paths: impl IntoIterator<Item = &'a str>,
) -> Result<(), AppError> {
    if !plain_item(root, true)? {
        return Err(changed_scope());
    }
    for path in paths {
        if payload::is_blocked_path(path) {
            return Err(changed_scope());
        }
        let mut target = root.to_path_buf();
        for part in path.split('/') {
            target.push(part);
            match fs::symlink_metadata(&target) {
                Ok(metadata) if wiki_link(&metadata) => {
                    return Err(AppError::new(
                        ErrorCode::PathOutsideWorkspace,
                        format!("Git 检出路径经过链接或目录联接：{path}"),
                    ));
                }
                Ok(metadata) if metadata.is_dir() => {}
                Ok(_) => break,
                Err(error) if error.kind() == ErrorKind::NotFound => break,
                Err(error) => return Err(error.into()),
            }
        }
    }
    Ok(())
}

fn protect_local_changes(
    root: &Path,
    previous: Option<&[String]>,
    next: Option<&[String]>,
) -> Result<Vec<String>, AppError> {
    if [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "index.lock",
    ]
    .iter()
    .any(|item| fs::symlink_metadata(root.join(".git").join(item)).is_ok())
    {
        return Err(AppError::new(
            ErrorCode::GitRepositoryBusy,
            "请先完成当前 Git 操作，再修改同步目录。",
        ));
    }
    let tracked = tracked_paths(root, previous)?;
    validate_checkout_paths(root, tracked.iter().map(String::as_str))?;
    // The runner disables optional index writes. Persist the stat refresh explicitly so
    // sparse checkout recognizes files whose bytes match the index after an edit was undone.
    // Do not pass path operands to update-index, which would stage the listed files.
    let refresh = runner::run_git(root, &["update-index", "--refresh"], TIMEOUT)?;
    if refresh.truncated || !refresh.success && refresh.code != Some(1) {
        return Err(changed_scope());
    }
    // Exit 1 is also used for genuinely dirty files. Status below decides whether
    // every dirty path is safely retained by the next scope.
    let status = read_git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=traditional",
            "--no-renames",
        ],
    )?;
    for entry in status.split_terminator('\0') {
        let flag = entry.get(..2).ok_or_else(changed_scope)?;
        let path = entry
            .get(3..)
            .ok_or_else(changed_scope)?
            .trim_end_matches('/');
        // Check ignored files as well, including untracked content that could be overwritten
        // when an excluded tracked path is re-materialized.
        if !includes(next, path) {
            return Err(dirty_path(path));
        }
        if matches!(flag, "??" | "!!") && !includes(previous, path) {
            let path = path.to_lowercase();
            if tracked.iter().any(|tracked| {
                let tracked = tracked.to_lowercase();
                tracked == path || within(&tracked, &path) || within(&path, &tracked)
            }) {
                return Err(dirty_path(&path));
            }
        }
    }
    Ok(tracked)
}

fn git_edit(root: &Path, args: &[&str], absent_ok: bool) -> Result<(), AppError> {
    let output = runner::run_git(root, args, TIMEOUT)?;
    if !output.truncated && (output.success || absent_ok && output.code == Some(5)) {
        return Ok(());
    }
    Err(AppError::new(
        runner::classify(&output.stderr, output.timed_out),
        "Git 无法更新同步目录，请检查工作区并重试。",
    )
    .with_details(output.stderr))
}

fn configure(root: &Path, folders: Option<&[String]>, tracked: &[String]) -> Result<(), AppError> {
    validate_checkout_paths(root, tracked.iter().map(String::as_str))?;
    let path = checked_pattern_path(root)?;
    atomic::write_atomic(&path, &patterns(folders))?;
    git_edit(root, &["config", "--local", CONE, "false"], false)?;
    git_edit(root, &["config", "--local", ENABLED, "true"], false)?;
    // Unlike set/disable, reapply without flags leaves Git's repository format alone.
    git_edit(root, &["sparse-checkout", "reapply"], false)?;
    validate_index(root, folders)?;
    if folders.is_none() {
        git_edit(root, &["config", "--local", "--unset-all", ENABLED], true)?;
        git_edit(root, &["config", "--local", "--unset-all", CONE], true)?;
        fs::remove_file(path)?;
    }
    validate_managed(root, folders)
}

/// Apply approved local selection to a repository. Caller holds the repository and note locks.
pub(crate) fn apply(
    root: &Path,
    previous: Option<&[String]>,
    next: Option<&[String]>,
) -> Result<(), AppError> {
    validate_managed(root, previous)?;
    if previous == next {
        return Ok(());
    }
    let tracked = protect_local_changes(root, previous, next)?;
    if let Err(error) = configure(root, next, &tracked) {
        configure(root, previous, &tracked)?;
        return Err(error);
    }
    Ok(())
}

pub(crate) fn initialize(root: &Path, folders: &[String]) -> Result<(), AppError> {
    apply(root, None, Some(folders))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, relative: &str, text: &str) {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn init(root: &Path) {
        git_edit(root, &["init", "-b", "main"], false).unwrap();
        git_edit(root, &["config", "user.name", "QuickNote Test"], false).unwrap();
        git_edit(
            root,
            &["config", "user.email", "fixture@example.invalid"],
            false,
        )
        .unwrap();
    }

    fn fixture() -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        init(root);
        for path in [
            ".quicknote/workspace.json",
            "assets/images/example.png",
            "assets/unshared.bin",
            "根.md",
            "项目 [一]/子目录/记录.md",
            "项目 一/其他.md",
            "项目二/笔记.md",
        ] {
            write(root, path, "文字\n");
        }
        write(root, ".gitignore", "*.tmp\n");
        write(root, ".gitattributes", "*.md text\n");
        git_edit(root, &["add", "--all"], false).unwrap();
        git_edit(root, &["commit", "-m", "fixture"], false).unwrap();
        directory
    }

    #[test]
    fn literal_paths_limit_checkout_preserve_shared_resources_and_restore_all() {
        let dir = fixture();
        let root = dir.path();
        let selected = ["项目 [一]".to_string()];
        let head = read_git(root, &["rev-parse", "HEAD"]).unwrap();
        let index = read_git(root, &["ls-files", "--stage", "-z"]).unwrap();
        apply(root, None, Some(&selected)).unwrap();
        assert!(root.join("项目 [一]/子目录/记录.md").is_file());
        assert!(root.join(".quicknote/workspace.json").is_file());
        assert!(root.join(".gitignore").is_file());
        assert!(root.join(".gitattributes").is_file());
        assert!(root.join("assets/images/example.png").is_file());
        for outside in [
            "项目 一/其他.md",
            "项目二/笔记.md",
            "根.md",
            "assets/unshared.bin",
        ] {
            assert!(!root.join(outside).exists(), "{outside}");
        }
        assert_eq!(read_git(root, &["rev-parse", "HEAD"]).unwrap(), head);
        assert_eq!(
            read_git(root, &["ls-files", "--stage", "-z"]).unwrap(),
            index
        );
        apply(root, Some(&selected), None).unwrap();
        validate_managed(root, None).unwrap();
        assert!(!root.join(PATTERNS).exists());
        assert!(root.join("项目二/笔记.md").is_file());
        assert!(root.join("根.md").is_file());
    }

    #[test]
    fn dirty_or_ignored_untracked_files_block_scope_contraction() {
        let dir = fixture();
        let root = dir.path();
        let selected = ["项目 [一]".to_string()];
        let tracked = "项目二/笔记.md";
        write(root, tracked, "还没同步\n");
        assert_eq!(
            apply(root, None, Some(&selected)).unwrap_err().code,
            ErrorCode::UnsavedChanges
        );
        assert_eq!(
            fs::read_to_string(root.join(tracked)).unwrap(),
            "还没同步\n"
        );
        write(root, tracked, "文字\n");
        write(root, "项目二/保留.tmp", "离线内容");
        assert_eq!(
            apply(root, None, Some(&selected)).unwrap_err().code,
            ErrorCode::UnsavedChanges
        );
        assert!(root.join("项目二/保留.tmp").exists());
        validate_managed(root, None).unwrap();
    }

    #[test]
    fn scope_can_be_prepared_before_the_first_commit() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init(root);
        let selected = ["项目 [一]".to_string()];
        initialize(root, &selected).unwrap();
        validate_managed(root, Some(&selected)).unwrap();
        validate_index(root, Some(&selected)).unwrap();
        write(root, "项目 [一]/待上传.md", "首次提交");
        git_edit(root, &["add", "--", "项目 [一]/待上传.md"], false).unwrap();
        git_edit(root, &["commit", "-m", "fixture"], false).unwrap();
        validate_index(root, Some(&selected)).unwrap();
    }

    #[test]
    fn contraction_refreshes_reverted_files_without_staging_in_scope_edits() {
        let dir = fixture();
        let root = dir.path();
        let selected = ["项目 [一]".to_string()];
        let selected_file = "项目 [一]/子目录/记录.md";
        let reverted_file = "项目二/笔记.md";
        apply(root, None, Some(&selected)).unwrap();
        apply(root, Some(&selected), None).unwrap();
        let original = fs::read(root.join(reverted_file)).unwrap();
        write(root, reverted_file, "范围外待同步");
        assert_eq!(
            apply(root, None, Some(&selected)).unwrap_err().code,
            ErrorCode::UnsavedChanges
        );
        fs::write(root.join(reverted_file), original).unwrap();
        write(root, selected_file, "继续编辑");
        apply(root, None, Some(&selected)).unwrap();
        assert!(!root.join(reverted_file).exists());
        assert_eq!(
            fs::read_to_string(root.join(selected_file)).unwrap(),
            "继续编辑"
        );
        assert!(read_git(root, &["diff", "--cached", "--name-only"])
            .unwrap()
            .is_empty());
    }

    #[test]
    fn validates_literal_paths_and_rejects_external_sparse_overrides() {
        let dir = fixture();
        let root = dir.path();
        for rejected in [
            "",
            "../上级",
            "/绝对路径",
            "A/./B",
            "A//B",
            "A/../B",
            ".git",
            ".quicknote",
        ] {
            assert!(
                normalize(Some(vec![rejected.to_string()])).is_err(),
                "{rejected}"
            );
        }
        assert!(normalize(Some(vec!["A/x".into(), "a/y".into()])).is_err());
        assert_eq!(
            normalize(Some(vec!["B".into(), "A".into(), "A".into()])).unwrap(),
            Some(vec!["A".into(), "B".into()])
        );
        git_edit(
            root,
            &["config", "--local", "core.sparsecheckout", "true"],
            false,
        )
        .unwrap();
        assert!(validate_managed(root, None).is_err());
    }

    #[test]
    fn expanding_scope_does_not_follow_linked_destination() {
        let dir = fixture();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path();
        let selected = ["项目 [一]".to_string()];
        apply(root, None, Some(&selected)).unwrap();
        let alias = root.join("项目二");
        assert!(!alias.exists());
        #[cfg(windows)]
        let result = std::os::windows::fs::symlink_dir(outside.path(), &alias);
        #[cfg(unix)]
        let result = std::os::unix::fs::symlink(outside.path(), &alias);
        if let Err(error) = result {
            #[cfg(windows)]
            if error.raw_os_error() == Some(1314) {
                return;
            }
            panic!("fixture link could not be created: {error}");
        }
        assert_eq!(
            apply(root, Some(&selected), None).unwrap_err().code,
            ErrorCode::PathOutsideWorkspace
        );
        assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
        validate_managed(root, Some(&selected)).unwrap();
    }
}

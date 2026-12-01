use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use crate::domain::dto::MAX_NOTE_BYTES;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};
use crate::security::assets::guard_attachment_entry;
use crate::services::notes::note_file_identity;
use crate::services::wiki_model::{check_relative, verify_bounded_regular_file, wiki_link};
use crate::services::workspace::should_skip;

/// 从命令行参数中提取 Markdown 文件路径。
/// `args` 不包含可执行文件本身。相对路径以 `cwd` 为基准解析。
pub struct ParsedOpenArgs {
    pub files: Vec<String>,
    pub rejected: Vec<String>,
}

pub fn parse_args(args: &[String], cwd: &Path) -> ParsedOpenArgs {
    let mut files = Vec::new();
    let mut rejected = Vec::new();
    let mut pending: Vec<&str> = Vec::new();

    for arg in args {
        let value = arg.trim();
        if value.is_empty() {
            continue;
        }
        if value == "--" {
            continue;
        }
        if value.starts_with('-') {
            // 跳过 Tauri/WebView2 转发参数；文件路径必须以盘符、UNC 或相对路径出现。
            continue;
        }
        pending.push(value);
    }

    for value in pending {
        let candidate = Path::new(value);
        let absolute = if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            cwd.join(candidate)
        };
        let canonical = match absolute.canonicalize() {
            Ok(path) => path,
            Err(_) => {
                rejected.push(value.to_string());
                continue;
            }
        };
        if !canonical.is_file() || !is_markdown(&canonical) {
            rejected.push(value.to_string());
            continue;
        }
        let display = crate::filesystem::paths::display_path(&canonical);
        if !files
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(&display))
        {
            files.push(display);
        }
    }

    ParsedOpenArgs { files, rejected }
}

pub fn is_markdown(path: &Path) -> bool {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    extension == "md" || extension == "markdown"
}

pub fn validate_markdown_file(path: &Path) -> Result<PathBuf, crate::domain::error::AppError> {
    if !path.is_absolute() {
        return Err(AppError::invalid_argument("外部文件必须使用绝对路径"));
    }
    let canonical = path.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::WorkspaceNotFound, "文件不存在或无法访问")
            .with_details(error.to_string())
    })?;
    if !canonical.is_file() {
        return Err(AppError::invalid_argument("目标不是文件"));
    }
    if !is_markdown(&canonical) {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "仅支持打开 .md 或 .markdown 文件",
        ));
    }
    Ok(canonical)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ExternalNoteLink {
    pub path: PathBuf,
    pub fragment: Option<String>,
    pub parent_identity: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WorkspaceRelativeNoteLink {
    pub source: PathBuf,
    pub source_parent_identity: String,
    pub target: ExternalNoteLink,
    pub target_file_identity: (u64, u64),
}

fn invalid_link_path() -> AppError {
    AppError::new(ErrorCode::InvalidPath, "仅支持普通的相对 Markdown 笔记链接")
}

fn changed_link_parent() -> AppError {
    AppError::new(ErrorCode::InvalidPath, "外部文档目录已变化，请重新打开文档")
}

fn decode_link_part(value: &str) -> Result<std::borrow::Cow<'_, str>, AppError> {
    for (index, byte) in value.bytes().enumerate() {
        if byte == b'%'
            && !value
                .as_bytes()
                .get(index + 1..index + 3)
                .is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit))
        {
            return Err(invalid_link_path());
        }
    }
    let decoded = percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .map_err(|_| invalid_link_path())?;
    if decoded.chars().any(char::is_control) {
        return Err(invalid_link_path());
    }
    Ok(decoded)
}

fn ensure_link_parent(parent: &Path, expected: &str) -> Result<(), AppError> {
    if parent.canonicalize()? != parent || directory_identity(parent)? != expected {
        return Err(changed_link_parent());
    }
    Ok(())
}

fn link_entry(path: &Path, directory: bool) -> Result<Option<(PathBuf, File)>, AppError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if wiki_link(&metadata) {
        return Err(invalid_link_path());
    }
    let handle = guard_attachment_entry(path, directory, directory)?;
    let actual = path.canonicalize()?;
    let actual_name = actual.file_name().and_then(|name| name.to_str());
    let valid_name = path.file_name().and_then(|name| name.to_str());
    let matches = actual_name
        .zip(valid_name)
        .is_some_and(|(actual, requested)| {
            !should_skip(actual)
                && (actual == requested
                    || (cfg!(windows) && actual.to_lowercase() == requested.to_lowercase()))
        });
    if actual.parent() != path.parent() || !matches {
        return Err(invalid_link_path());
    }
    if !directory {
        verify_bounded_regular_file(&handle, &actual, MAX_NOTE_BYTES as usize, "链接笔记")?;
    }
    Ok(Some((actual, handle)))
}

fn missing_link() -> AppError {
    AppError::new(ErrorCode::NoteNotFound, "找不到链接的笔记")
}

pub(crate) fn open_linked_markdown(path: &Path, expected_parent: &str) -> Result<File, AppError> {
    let parent = path.parent().ok_or_else(invalid_link_path)?;
    let _parent_guard = guard_attachment_entry(parent, true, true)?;
    ensure_link_parent(parent, expected_parent)?;
    let (canonical, file) = link_entry(path, false)?.ok_or_else(missing_link)?;
    if canonical != path || !is_markdown(path) {
        return Err(invalid_link_path());
    }
    ensure_link_parent(parent, expected_parent)?;
    Ok(file)
}

pub(crate) fn resolve_external_note_link(
    source: &Path,
    expected_parent: &str,
    href: &str,
) -> Result<ExternalNoteLink, AppError> {
    let (relative, fragment) = match href.split_once('#') {
        Some((relative, fragment)) => {
            decode_link_part(fragment)?;
            (relative, Some(fragment.to_string()))
        }
        None => (href, None),
    };
    let mut parts = relative.split('/').collect::<Vec<_>>();
    let filename = parts.pop().ok_or_else(invalid_link_path)?;
    let ordinary = |part: &str| -> Result<String, AppError> {
        let name = decode_link_part(part)?;
        if name.contains('/') || name.starts_with('.') || check_relative(&name).is_err() {
            return Err(invalid_link_path());
        }
        Ok(name.into_owned())
    };
    let filename = ordinary(filename)?;
    let explicit_ext = Path::new(&filename).extension().is_some();
    if explicit_ext && !is_markdown(Path::new(&filename)) {
        return Err(invalid_link_path());
    }
    let parts = parts
        .into_iter()
        .map(|part| match part {
            "." | ".." => Ok(part.to_string()),
            _ => {
                let name = ordinary(part)?;
                if should_skip(&name) {
                    return Err(invalid_link_path());
                }
                Ok(name)
            }
        })
        .collect::<Result<Vec<_>, _>>()?;

    let source_parent = source.parent().ok_or_else(invalid_link_path)?;
    let _source_guard = open_linked_markdown(source, expected_parent)?;
    let mut parent = source_parent.to_path_buf();
    let mut guards = vec![guard_attachment_entry(source_parent, true, true)?];
    ensure_link_parent(source_parent, expected_parent)?;
    for part in parts {
        match part.as_str() {
            "." => continue,
            ".." => {
                if !parent.pop() {
                    return Err(invalid_link_path());
                }
                guards.push(guard_attachment_entry(&parent, true, true)?);
            }
            _ => {
                let (canonical, guard) =
                    link_entry(&parent.join(part), true)?.ok_or_else(missing_link)?;
                guards.push(guard);
                parent = canonical;
            }
        }
    }

    let (path, _target_guard) = if explicit_ext {
        link_entry(&parent.join(filename), false)?.ok_or_else(missing_link)?
    } else {
        let markdown = link_entry(&parent.join(format!("{filename}.md")), false)?;
        let long = link_entry(&parent.join(format!("{filename}.markdown")), false)?;
        match (markdown, long) {
            (Some(_), Some(_)) => {
                return Err(AppError::invalid_argument(
                    "有多篇同名笔记，请在链接中写明扩展名",
                ))
            }
            (Some(entry), None) | (None, Some(entry)) => entry,
            (None, None) => return Err(missing_link()),
        }
    };
    if !is_markdown(&path) {
        return Err(invalid_link_path());
    }
    ensure_link_parent(source_parent, expected_parent)?;
    let parent_identity = directory_identity(&parent)?;
    Ok(ExternalNoteLink {
        path,
        fragment,
        parent_identity,
    })
}

/// Cross a workspace boundary only through literal parent components. A path
/// which appeared to stay inside the workspace cannot escape through an alias.
pub(crate) fn resolve_workspace_relative_note_link(
    root: &WorkspaceRoot,
    source_path: &str,
    href: &str,
) -> Result<(WorkspaceRelativeNoteLink, File), AppError> {
    if source_path
        .split('/')
        .any(|part| part.is_empty() || should_skip(part))
    {
        return Err(invalid_link_path());
    }
    let source = root.join_checked(source_path)?;
    if !is_markdown(&source) {
        return Err(invalid_link_path());
    }
    let (path, _) = href.split_once('#').unwrap_or((href, ""));
    let mut depth = source_path.bytes().filter(|byte| *byte == b'/').count();
    let mut crossed_root = false;
    for part in path
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("")
        .split('/')
    {
        match part {
            "" | "." => {}
            ".." if depth == 0 => {
                crossed_root = true;
                break;
            }
            ".." => depth -= 1,
            _ => depth += 1,
        }
    }
    if !crossed_root {
        return Err(AppError::invalid_argument(
            "链接必须通过相对路径跨出当前工作区目录",
        ));
    }
    let source_parent = source.parent().ok_or_else(invalid_link_path)?;
    let source_parent_identity = directory_identity(source_parent)?;
    let target = resolve_external_note_link(&source, &source_parent_identity, href)?;
    let file = open_linked_markdown(&target.path, &target.parent_identity)?;
    let target_file_identity = note_file_identity(&file)?;
    Ok((
        WorkspaceRelativeNoteLink {
            source,
            source_parent_identity,
            target,
            target_file_identity,
        },
        file,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_relative_confirmation_resolves_only_literal_crossings() {
        let home = tempfile::tempdir().unwrap();
        let workspace = home.path().join("Workspace");
        let sibling = home.path().join("Neighbor");
        fs::create_dir_all(workspace.join("Inbox")).unwrap();
        fs::create_dir(&sibling).unwrap();
        fs::write(workspace.join("Inbox/Source.md"), "# Source").unwrap();
        fs::write(workspace.join("Known.md"), "# Known").unwrap();
        // Invalid UTF-8 still has a safe preview. File content is not decoded or exposed here.
        let file = sibling.join("中文 #一.markdown");
        fs::write(&file, [0xff]).unwrap();
        let root = WorkspaceRoot::new(&workspace).unwrap();
        let resolve = |href| resolve_workspace_relative_note_link(&root, "Inbox/Source.md", href);
        let (first, guard) = resolve("../../Neighbor/中文%20%23一#章节").unwrap();
        assert_eq!(first.target.path, file.canonicalize().unwrap());
        assert_eq!(first.target.fragment.as_deref(), Some("章节"));
        assert_eq!(
            first.source,
            workspace.join("Inbox/Source.md").canonicalize().unwrap()
        );
        drop(guard);
        let (returned, _) = resolve("../../Workspace/Known.md#").unwrap();
        assert_eq!(
            returned.target.path,
            workspace.join("Known.md").canonicalize().unwrap()
        );
        assert_eq!(returned.target.fragment.as_deref(), Some(""));

        for invalid in [
            "../Known.md",
            "../%2E%2E/Neighbor/中文%20%23一",
            "../../Neighbor/%2e%2e/Workspace/Known.md",
            "../../Neighbor/not-created.md",
            "../../Neighbor/中文%20%23一?query",
            "../../Neighbor/中文%20%23一#%",
        ] {
            assert!(resolve(invalid).is_err(), "accepted {invalid}");
        }
        assert!(!sibling.join("not-created.md").exists());
        fs::write(sibling.join("中文 #一.md"), "# Ambiguous").unwrap();
        assert!(resolve("../../Neighbor/中文%20%23一").is_err());

        fs::rename(&file, sibling.join("original.markdown")).unwrap();
        fs::write(&file, [0xff]).unwrap();
        let (replacement, _) = resolve("../../Neighbor/中文%20%23一.markdown#章节").unwrap();
        assert_eq!(first.target.path, replacement.target.path);
        assert_eq!(
            first.target.parent_identity,
            replacement.target.parent_identity
        );
        assert_ne!(first.target_file_identity, replacement.target_file_identity);
    }

    #[test]
    fn parses_existing_markdown_and_rejects_others() {
        let dir = tempfile::tempdir().expect("目录");
        let md = dir.path().join("笔记 一.md");
        let txt = dir.path().join("a.txt");
        std::fs::write(&md, "# A").expect("写 Markdown");
        std::fs::write(&txt, "txt").expect("写文本");
        let args = vec![
            md.to_string_lossy().to_string(),
            txt.to_string_lossy().to_string(),
            "-flag".to_string(),
            dir.path().join("missing.md").to_string_lossy().to_string(),
        ];
        let parsed = parse_args(&args, dir.path());
        assert_eq!(parsed.files.len(), 1);
        assert!(parsed.files[0].ends_with("笔记 一.md"));
        assert_eq!(parsed.rejected.len(), 2);
    }

    #[test]
    fn resolves_relative_paths_against_cwd() {
        let dir = tempfile::tempdir().expect("目录");
        std::fs::write(dir.path().join("rel.md"), "# Rel").expect("写文件");
        let parsed = parse_args(&["rel.md".to_string()], dir.path());
        assert_eq!(parsed.files.len(), 1);
    }

    fn note_fixture(parent: &Path, name: &str) -> PathBuf {
        let path = parent.join(name);
        fs::write(&path, "# 示例").unwrap();
        path.canonicalize().unwrap()
    }

    #[test]
    fn external_links_resolve_relative_and_encoded_names_with_original_fragment() {
        let directory = tempfile::tempdir().unwrap();
        let docs = directory.path().join("docs");
        let notes = directory.path().join("笔记库");
        fs::create_dir(&docs).unwrap();
        fs::create_dir(&notes).unwrap();
        let source = note_fixture(&docs, "source.md");
        let same = note_fixture(&docs, "同目录.md");
        let sibling = note_fixture(&notes, "图 #.markdown");
        let percent = note_fixture(&docs, "guide%20next.md");
        let identity = directory_identity(&docs).unwrap();

        let link = |href| resolve_external_note_link(&source, &identity, href).unwrap();
        let target = link("../笔记库/%E5%9B%BE%20%23.markdown#%E6%A0%87%E9%A2%98%20%23");
        assert_eq!(target.path, sibling);
        assert_eq!(target.parent_identity, directory_identity(&notes).unwrap());
        assert_eq!(target.fragment.as_deref(), Some("%E6%A0%87%E9%A2%98%20%23"));
        let target = link("./同目录#");
        assert_eq!(target.path, same);
        assert_eq!(target.fragment.as_deref(), Some(""));
        let target = link("guide%2520next.md");
        assert_eq!(target.path, percent);
        assert_eq!(target.fragment, None);
    }

    #[test]
    fn external_links_refuse_ambiguity_malformed_urls_and_windows_aliases() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir(root.join(".private")).unwrap();
        fs::create_dir(root.join("cache")).unwrap();
        let source = note_fixture(root, "source.md");
        let target = note_fixture(root, "target.md");
        note_fixture(root, "target.markdown");
        note_fixture(root, ".private/notes.md");
        note_fixture(root, "cache/notes.md");
        let identity = directory_identity(root).unwrap();
        let resolve = |href| resolve_external_note_link(&source, &identity, href);
        assert_eq!(resolve("target.md").unwrap().path, target);
        assert_eq!(
            resolve("target").err().unwrap().code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(
            resolve("valid-but-missing.md").err().unwrap().code,
            ErrorCode::NoteNotFound
        );
        for href in [
            "",
            "#标题",
            "/target.md",
            "C:/target.md",
            "file:///C:/target.md",
            "https://example.test/target.md",
            "//server/share/target.md",
            "\\\\server\\share\\target.md",
            "target.md?query=1",
            "target.md%3Aalternate",
            "target.md%20",
            "target.md%2E",
            "target.md#%00",
            "target.md#%FF",
            "target.md#%G0",
            "target%F.md",
            "target%FF.md",
            "a/%2e%2e/target.md",
            "%2Et/target.md",
            "%2E/target.md",
            "a%2Ftarget.md",
            "a%5Ctarget.md",
            "%2eprivate/notes.md",
            "cache/notes.md",
            "CON.md",
            "readme.txt",
        ] {
            assert!(resolve(href).is_err(), "{href}");
        }
    }

    #[test]
    fn external_links_block_source_and_target_parent_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let docs = directory.path().join("docs");
        let destination = directory.path().join("library");
        fs::create_dir(&docs).unwrap();
        fs::create_dir(&destination).unwrap();
        let source = note_fixture(&docs, "source.md");
        note_fixture(&destination, "target.md");
        let identity = directory_identity(&docs).unwrap();
        let href = "../library/target.md";
        let target = resolve_external_note_link(&source, &identity, href).unwrap();
        assert!(open_linked_markdown(&target.path, &target.parent_identity).is_ok());

        fs::rename(&destination, directory.path().join("old-library")).unwrap();
        fs::create_dir(&destination).unwrap();
        note_fixture(&destination, "target.md");
        assert!(open_linked_markdown(&target.path, &target.parent_identity).is_err());

        fs::rename(&docs, directory.path().join("old-docs")).unwrap();
        fs::create_dir(&docs).unwrap();
        note_fixture(&docs, "source.md");
        assert!(resolve_external_note_link(&source, &identity, href).is_err());
    }

    #[test]
    fn external_links_reject_directory_reparse_points_and_hard_link_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let library = root.join("library");
        fs::create_dir(&library).unwrap();
        let target = note_fixture(&library, "note.md");
        let source = note_fixture(root, "source.md");
        let alias = root.join("alias");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&library, &alias).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let display = crate::filesystem::paths::display_path;
            assert!(std::process::Command::new("cmd.exe")
                .args(["/D", "/V:OFF", "/C"])
                .raw_arg(r#"mklink /J "%QN_OPEN_LINK_FIXTURE%" "%QN_OPEN_LINK_TARGET%""#)
                .env("QN_OPEN_LINK_FIXTURE", display(&alias))
                .env("QN_OPEN_LINK_TARGET", display(&library))
                .output()
                .unwrap()
                .status
                .success());
        }
        fs::hard_link(&target, root.join("hard.md")).unwrap();
        let identity = directory_identity(root).unwrap();
        assert!(wiki_link(&fs::symlink_metadata(&alias).unwrap()));
        for href in ["alias/note.md", "alias/../source.md", "hard.md"] {
            assert!(resolve_external_note_link(&source, &identity, href).is_err());
        }
        #[cfg(windows)]
        fs::remove_dir(alias).unwrap();
    }
}

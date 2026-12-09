use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::domain::dto::{NoteDocument, NoteStat, NoteSummary, MAX_NOTE_BYTES};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{directory_identity, validate_relative, WorkspaceRoot};
use crate::services::wiki_model;
use crate::services::workspace::{format_system_time, scan};

const DEFAULT_FOLDER: &str = "Inbox";
const MAX_TITLE_CHARS: usize = 80;

/// 列出工作区内全部 Markdown 笔记，按修改时间倒序。
/// 置顶与最近编辑由 meta 服务在命令层合并。
pub fn list(root: &WorkspaceRoot) -> Vec<NoteSummary> {
    let scan_result = scan(root);
    let mut notes: Vec<NoteSummary> = scan_result
        .entries
        .into_iter()
        .filter(|entry| !entry.is_dir && is_markdown(&entry.name))
        .map(|entry| NoteSummary {
            title: Path::new(&entry.name)
                .file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
                .unwrap_or_else(|| entry.name.clone()),
            relative_path: entry.relative_path,
            modified_at: entry.modified_at,
            size: entry.size,
            pinned: false,
            last_opened_at: None,
        })
        .collect();
    notes.sort_by(|left, right| {
        right
            .modified_at
            .cmp(&left.modified_at)
            .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
    });
    notes
}

/// 读取 Markdown 笔记。
pub fn read(root: &WorkspaceRoot, relative_path: &str) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let full = resolve_note(root, relative_path)?;
    let metadata = std::fs::metadata(&full)?;
    if metadata.len() > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记超过 8MB，暂不支持在 QuickNote 中打开",
        )
        .with_details(format!("{} 字节", metadata.len())));
    }
    let bytes = std::fs::read(&full)?;
    note_document(relative_path, bytes, metadata.modified().ok())
}

pub fn preview_prefix(root: &WorkspaceRoot, relative_path: &str) -> Result<String, AppError> {
    const LIMIT: usize = 8192;
    ensure_markdown(relative_path)?;
    if relative_path.split('/').any(super::workspace::should_skip) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "无法预览隐藏或保留目录中的笔记",
        ));
    }
    let path = wiki_model::checked_path(root, relative_path, false)?;
    let file = wiki_model::open_bounded_regular_file(&path, MAX_NOTE_BYTES as usize, "笔记")?;
    let mut bytes = Vec::new();
    file.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > LIMIT;
    bytes.truncate(LIMIT);
    match std::str::from_utf8(&bytes) {
        Ok(text) => Ok(text.to_owned()),
        Err(error) if truncated && error.error_len().is_none() => Ok(String::from_utf8(
            bytes[..error.valid_up_to()].to_vec(),
        )
        .expect("已验证 UTF-8 前缀")),
        Err(_) => Err(AppError::new(
            ErrorCode::IoError,
            "笔记不是 UTF-8 编码，无法预览",
        )),
    }
}

fn missing_markdown_target() -> AppError {
    AppError::new(
        ErrorCode::WorkspaceNotFound,
        "未找到链接目标（.md 或 .markdown）",
    )
}

pub(crate) fn infer_markdown_file(
    absolute: &Path,
    basename: &str,
    root: &WorkspaceRoot,
) -> Result<PathBuf, AppError> {
    let parent = absolute
        .parent()
        .ok_or_else(|| AppError::invalid_argument("链接缺少父目录"))?
        .canonicalize()
        .map_err(|error| match error.kind() {
            ErrorKind::NotFound => missing_markdown_target(),
            _ => error.into(),
        })?;
    let outside = || AppError::new(ErrorCode::PathOutsideWorkspace, "链接目标不在工作区内");
    if !parent.starts_with(root.path()) {
        return Err(outside());
    }
    let mut found = None;
    for extension in ["md", "markdown"] {
        let candidate = parent.join(basename).with_extension(extension);
        match candidate.symlink_metadata() {
            Ok(metadata) if metadata.is_file() || metadata.file_type().is_symlink() => {}
            Ok(_) => continue,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        }
        let canonical = candidate.canonicalize()?;
        if !canonical.starts_with(root.path()) {
            return Err(outside());
        }
        if !canonical.metadata()?.is_file() {
            continue;
        }
        if found.replace(canonical).is_some() {
            return Err(AppError::new(
                ErrorCode::NoteAlreadyExists,
                "存在同名的 .md 和 .markdown 笔记，请在链接中写明扩展名",
            ));
        }
    }
    found.ok_or_else(missing_markdown_target)
}

pub fn read_wiki_source(
    root: &WorkspaceRoot,
    relative_path: &str,
) -> Result<NoteDocument, AppError> {
    let resolved = wiki_model::source_note_path(root, relative_path)?;
    let opened = wiki_model::open_limited(&resolved)?;
    let modified = opened.metadata()?.modified().ok();
    note_document(
        relative_path,
        wiki_model::read_limited_file(opened)?,
        modified,
    )
}

fn note_document(
    relative_path: &str,
    bytes: Vec<u8>,
    modified: Option<std::time::SystemTime>,
) -> Result<NoteDocument, AppError> {
    let revision = revision_of(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::new(ErrorCode::IoError, "笔记不是 UTF-8 编码，无法读取"))?;
    Ok(NoteDocument {
        relative_path: relative_path.to_string(),
        content,
        revision,
        modified_at: modified.map(format_system_time),
    })
}

/// 新建 Markdown 笔记。默认写入 `Inbox`，文件名冲突时使用 `-2` 等后缀，绝不覆盖。
pub fn create(
    root: &WorkspaceRoot,
    parent_relative_path: Option<&str>,
    title: &str,
    content: &str,
) -> Result<NoteDocument, AppError> {
    let clean_title = sanitize_title(title)?;
    let parent = normalize_parent(parent_relative_path);
    let parent_dir = ensure_parent_dir(root, &parent, parent_relative_path.is_none())?;
    let (relative_path, target) = unique_target(root, &parent, &clean_title)?;
    let parent_canonical = parent_dir.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "目标文件夹无法解析").with_details(error.to_string())
    })?;
    if !target.starts_with(&parent_canonical) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "目标路径逃逸出笔记根目录",
        ));
    }
    let initial = if content.is_empty() {
        format!("# {clean_title}\n\n")
    } else {
        content.to_string()
    };
    if initial.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记内容超过 8MB，无法创建",
        ));
    }
    atomic::write_atomic(&target, initial.as_bytes())?;
    read(root, &relative_path)
}

/// 在预览确认的精确路径创建笔记；目标已存在时失败，不自动改名。
/// 用于外部导入等“用户已确认目标”的写入，避免确认后改写到未预览的文件名。
pub fn create_at(
    root: &WorkspaceRoot,
    relative_path: &str,
    content: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    validate_relative(relative_path)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记内容超过 8MB，无法创建",
        ));
    }
    let target = root.resolve_for_write(relative_path)?;
    let parent = target
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, "目标目录无效"))?;
    if !parent.is_dir() {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "目标文件夹不存在或不是文件夹",
        ));
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                AppError::new(ErrorCode::NoteAlreadyExists, "目标文件已存在，请重新预览")
            } else {
                AppError::new(ErrorCode::IoError, "创建笔记失败").with_details(error.to_string())
            }
        })?;
    if let Err(error) = file.write_all(content.as_bytes()) {
        drop(file);
        let _ = std::fs::remove_file(&target);
        return Err(
            AppError::new(ErrorCode::IoError, "创建笔记失败").with_details(error.to_string())
        );
    }
    drop(file);
    log::info!("笔记已创建：{relative_path}");
    read(root, relative_path)
}

#[derive(serde::Deserialize)]
pub struct DailyCapture {
    pub id: uuid::Uuid,
    pub time: String,
    pub text: String,
}

pub fn daily_path(folder: &str, date: &str) -> Result<String, AppError> {
    let day = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| AppError::invalid_argument("每日笔记日期无效"))?;
    if day.format("%Y-%m-%d").to_string() != date {
        return Err(AppError::invalid_argument("请使用 YYYY-MM-DD 日期"));
    }
    let path = relative_join(folder, &format!("{date}.md"));
    wiki_model::check_relative(&path)?;
    if path.split('/').any(crate::services::workspace::should_skip) {
        return Err(AppError::invalid_argument("请选择工作区内的普通笔记文件夹"));
    }
    Ok(path)
}

pub fn open_daily(
    root: &WorkspaceRoot,
    path: &str,
    template: &str,
    capture: Option<&DailyCapture>,
    history: Option<&Path>,
) -> Result<NoteDocument, AppError> {
    let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
    let (_, _directories) = hold_note_parent(root, parent).map_err(|error| {
        let name = if parent.is_empty() {
            "工作区根目录"
        } else {
            parent
        };
        AppError::new(
            error.code,
            format!("每日笔记目录「{name}」不可用，请在每日笔记设置中重新选择"),
        )
        .with_details(error.message)
    })?;
    let target = wiki_model::checked_path(root, path, true)?;
    let block = if let Some(c) = capture {
        let time = chrono::NaiveTime::parse_from_str(&c.time, "%H:%M")
            .map_err(|_| AppError::invalid_argument("快速记录时间无效"))?;
        if c.text.trim().is_empty()
            || c.text.len() as u64 > MAX_NOTE_BYTES
            || time.format("%H:%M").to_string() != c.time
        {
            return Err(AppError::invalid_argument("快速记录内容或时间无效"));
        }
        let marker = format!("<!-- quicknote-capture:{} -->", c.id);
        Some((
            format!("## {}\n\n{}\n\n{}\n", c.time, c.text.trim_end(), marker),
            marker,
        ))
    } else {
        None
    };
    if !target.exists() {
        let initial = match &block {
            Some((section, _)) => format!("{}\n\n{section}", template.trim_end()),
            None => template.to_owned(),
        };
        // Exact CREATE_NEW; a simultaneous open may already have created today's file.
        match create_at(root, path, &initial) {
            Ok(doc) => return Ok(doc),
            Err(error) if error.code == ErrorCode::NoteAlreadyExists => (),
            Err(error) => return Err(error),
        }
    }
    let doc = read(root, path)?;
    if let Some((section, marker)) = block {
        let crlf = doc.content.contains("\r\n");
        let line_break = if crlf { "\r\n" } else { "\n" };
        let normalized = section.replace("\r\n", "\n");
        let section = if crlf {
            normalized.replace('\n', "\r\n")
        } else {
            normalized
        };
        if doc.content.lines().any(|line| line == marker) {
            if !doc.content.contains(section.trim_end()) {
                return Err(AppError::new(
                    ErrorCode::ExternalModificationConflict,
                    "这条快记已写入，内容随后发生变化。请核对当日笔记后再处理草稿。",
                ));
            }
            return Ok(doc);
        }
        let separator = if doc.content.is_empty()
            || doc.content.ends_with(&format!("{line_break}{line_break}"))
        {
            String::new()
        } else if doc.content.ends_with(line_break) {
            line_break.to_owned()
        } else {
            line_break.repeat(2)
        };
        let new_text = format!("{}{separator}{section}", doc.content);
        return write_with_history(root, path, &new_text, &doc.revision, history);
    }
    Ok(doc)
}

#[derive(Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTargetPreview {
    pub relative_path: String,
    parent_identity: String,
}

pub(crate) struct MissingLinkTarget {
    pub preview: LinkTargetPreview,
    path: PathBuf,
    other_paths: Option<[PathBuf; 2]>,
    // Windows directory handles deny rename/delete while the exact path is in use.
    _directories: Vec<File>,
}

pub(crate) fn prepare_link_target(
    root: &WorkspaceRoot,
    relative_path: &str,
    infer_markdown_extension: bool,
) -> Result<MissingLinkTarget, AppError> {
    wiki_model::check_relative(relative_path)
        .map_err(|error| AppError::new(error.code, "链接目标不是有效的相对笔记路径"))?;
    if relative_path
        .split('/')
        .any(crate::services::workspace::should_skip)
    {
        return Err(invalid_link_target_folder());
    }
    let (parent, basename) = relative_path
        .rsplit_once('/')
        .unwrap_or(("", relative_path));
    let name = if infer_markdown_extension {
        if basename.contains('.') {
            return Err(AppError::invalid_argument("请使用省略扩展名的笔记链接"));
        }
        format!("{basename}.md")
    } else {
        ensure_markdown(relative_path)?;
        basename.to_owned()
    };
    let (directory, held) = hold_note_parent(root, parent)?;
    let path = directory.join(&name);
    ensure_link_target_absent(&path)?;
    let other_paths = infer_markdown_extension
        .then(|| [directory.join(basename), path.with_extension("markdown")]);
    for path in other_paths.iter().flatten() {
        ensure_link_target_absent(path)?;
    }
    let canonical_parent = directory
        .strip_prefix(root.path())
        .map_err(|_| invalid_link_target_folder())?
        .to_string_lossy()
        .replace('\\', "/");
    let preview = LinkTargetPreview {
        relative_path: relative_join(&canonical_parent, &name),
        parent_identity: directory_identity(&directory)?,
    };
    Ok(MissingLinkTarget {
        preview,
        path,
        other_paths,
        _directories: held,
    })
}

impl MissingLinkTarget {
    pub(crate) fn create(self, expected: &LinkTargetPreview) -> Result<NoteDocument, AppError> {
        if self.preview != *expected {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "链接目标文件夹已变化，请重新打开链接",
            ));
        }
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
                FILE_SHARE_READ,
            };
            let rollback_access = if self.other_paths.is_some() {
                DELETE
            } else {
                0
            };
            options
                .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | rollback_access)
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        // CREATE_NEW publishes an empty document atomically and never replaces an existing path.
        let file = options.open(&self.path).map_err(|error| {
            if error.kind() == ErrorKind::AlreadyExists {
                occupied_link_target()
            } else {
                error.into()
            }
        })?;
        let still_unambiguous = self
            .other_paths
            .iter()
            .flatten()
            .try_for_each(|path| ensure_link_target_absent(path));
        if let Err(error) = still_unambiguous {
            // A competing path may appear after preview. Remove only our newly opened
            // object while its handle prevents edits or replacement on Windows.
            retire_move_file(file, &self.path, b"").map_err(|failure| {
                AppError::new(ErrorCode::IoError, "发现同名链接目标，请检查刚创建的空笔记")
                    .with_details(failure.to_string())
            })?;
            return Err(error);
        }
        let modified = file
            .metadata()
            .ok()
            .and_then(|metadata| metadata.modified().ok());
        note_document(&self.preview.relative_path, Vec::new(), modified)
    }
}

fn hold_note_parent(root: &WorkspaceRoot, parent: &str) -> Result<(PathBuf, Vec<File>), AppError> {
    let mut directory = root.path().to_path_buf();
    let mut held = vec![hold_note_directory(&directory)?];
    for part in parent.split('/').filter(|part| !part.is_empty()) {
        let requested = directory.join(part);
        let metadata = fs::symlink_metadata(&requested).map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                invalid_link_target_folder()
            } else {
                error.into()
            }
        })?;
        if !metadata.is_dir() || wiki_model::wiki_link(&metadata) {
            return Err(invalid_link_target_folder());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
            if metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
                return Err(invalid_link_target_folder());
            }
        }
        let actual = requested.canonicalize()?;
        let actual_name = actual.file_name().and_then(|name| name.to_str());
        if actual.parent() != Some(directory.as_path())
            || !actual_name.is_some_and(|name| {
                name == part || (cfg!(windows) && name.to_lowercase() == part.to_lowercase())
            })
        {
            return Err(invalid_link_target_folder());
        }
        held.push(hold_note_directory(&actual)?);
        directory = actual;
    }
    Ok((directory, held))
}

fn invalid_link_target_folder() -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        "请使用工作区内已存在的普通文件夹作为链接目标",
    )
}

fn occupied_link_target() -> AppError {
    AppError::new(
        ErrorCode::NoteAlreadyExists,
        "链接目标已存在，请重新打开链接",
    )
}

fn ensure_link_target_absent(path: &Path) -> Result<(), AppError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Err(occupied_link_target()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

/// Create a new note from an editor buffer without changing the source or replacing a target.
pub fn duplicate(
    root: &WorkspaceRoot,
    source_relative_path: &str,
    parent: &str,
    title: &str,
    content: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(source_relative_path)?;
    let source = resolve_note(root, source_relative_path)?;
    let source_joined = root.join_checked(source_relative_path)?;
    if source != source_joined {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请从笔记列表打开原文件后再另存为",
        ));
    }
    if !parent.is_empty() {
        validate_relative(parent)?;
        if parent
            .split('/')
            .any(crate::services::workspace::should_skip)
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "目标文件夹不可用于另存笔记",
            ));
        }
        if root.resolve_existing(parent)? != root.join_checked(parent)? {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "请选择实际存在的目标文件夹",
            ));
        }
    }
    let title = sanitize_title(title)?;
    let relative_path = relative_join(parent, &format!("{title}.md"));
    let target = root.resolve_for_write(&relative_path)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("笔记内容超过 8MB，无法另存"));
    }
    let directory = target.parent().expect("已验证目标有父目录");
    let mut temp = tempfile::Builder::new()
        .prefix(".quicknote-tmp-")
        .tempfile_in(directory)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    let modified = temp.as_file().metadata()?.modified().ok();
    temp.persist_noclobber(target).map_err(|failure| {
        if failure.error.kind() == std::io::ErrorKind::AlreadyExists {
            AppError::new(
                ErrorCode::NoteAlreadyExists,
                "此文件夹已有同名笔记，请修改名称",
            )
        } else {
            AppError::from(failure.error)
        }
    })?;
    note_document(&relative_path, content.as_bytes().to_vec(), modified)
}

/// 预览新建笔记的目标路径与重名处理，不写入任何文件。
pub fn preview_create_target(
    root: &WorkspaceRoot,
    parent_relative_path: Option<&str>,
    title: &str,
) -> Result<(String, bool), AppError> {
    let clean_title = sanitize_title(title)?;
    let parent = normalize_parent(parent_relative_path);
    if !parent.is_empty() {
        ensure_note_area(&parent)?;
        validate_relative(&parent)?;
        // 预览同样使用真实目录校验：链接/目录联接指向库外时不得给出可执行目标。
        let path = root.resolve_existing(&parent)?;
        if !path.is_dir() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("目标不是文件夹：{parent}"),
            ));
        }
    }
    let (relative_path, _) = unique_target(root, &parent, &clean_title)?;
    let default_relative = relative_join(&parent, &format!("{clean_title}.md"));
    Ok((
        relative_path.clone(),
        !relative_path.eq_ignore_ascii_case(&default_relative),
    ))
}

/// 保存笔记。
/// `expected_revision` 必须等于磁盘当前 SHA-256；不一致时拒绝写入，防止旧内容覆盖外部修改。
pub fn write(
    root: &WorkspaceRoot,
    relative_path: &str,
    content: &str,
    expected_revision: &str,
) -> Result<NoteDocument, AppError> {
    write_with_history(root, relative_path, content, expected_revision, None)
}

pub(crate) fn write_with_history(
    root: &WorkspaceRoot,
    relative_path: &str,
    content: &str,
    expected_revision: &str,
    history_dir: Option<&Path>,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    validate_revision(expected_revision)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记内容超过 8MB，无法保存",
        ));
    }
    let full = resolve_note(root, relative_path)?;
    let current_bytes = std::fs::read(&full)?;
    let current_revision = revision_of(&current_bytes);
    if !current_revision.eq_ignore_ascii_case(expected_revision) {
        log::warn!("笔记保存被拒绝：{relative_path} 已被其他程序修改");
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "笔记已被其他程序修改，本次保存已取消",
        )
        .with_details(format!(
            "expected={} current={}",
            expected_revision.to_lowercase(),
            current_revision
        )));
    }
    if let Some(dir) = history_dir.filter(|_| current_bytes != content.as_bytes()) {
        super::note_history::record(dir, relative_path, &current_bytes).map_err(|error| {
            AppError::new(
                ErrorCode::IoError,
                "保存历史版本失败，原笔记已保留，可重试或另存为",
            )
            .with_details(error.to_string())
        })?;
    }
    atomic::write_atomic(&full, content.as_bytes())?;
    log::info!("笔记已保存：{relative_path}");
    read(root, relative_path)
}

/// 重命名笔记（同一文件夹内）。不会覆盖已存在的文件。
pub fn rename(
    root: &WorkspaceRoot,
    relative_path: &str,
    new_name: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let clean_name = sanitize_title(new_name)?;
    let parent = parent_of(relative_path);
    let target_relative = relative_join(&parent, &format!("{clean_name}.md"));
    if target_relative.eq_ignore_ascii_case(relative_path) {
        return read(root, relative_path);
    }
    let source = resolve_note(root, relative_path)?;
    let target = root.join_checked(&target_relative)?;
    if target.exists() {
        return Err(AppError::new(
            ErrorCode::NoteAlreadyExists,
            format!("文件名已存在：{target_relative}"),
        ));
    }
    std::fs::rename(&source, &target)?;
    log::info!("笔记已重命名");
    read(root, &target_relative)
}

/// 移动笔记到另一个已存在的文件夹。不会覆盖已存在的文件。
pub fn move_note(
    root: &WorkspaceRoot,
    relative_path: &str,
    new_parent_relative_path: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let parent = normalize_parent(Some(new_parent_relative_path));
    let parent_dir = ensure_parent_dir(root, &parent, false)?;
    let file_name = relative_path
        .rsplit_once('/')
        .map(|(_, name)| name)
        .unwrap_or(relative_path);
    let target_relative = relative_join(&parent, file_name);
    if target_relative.eq_ignore_ascii_case(relative_path) {
        return read(root, relative_path);
    }
    let source = resolve_note(root, relative_path)?;
    let target = root.join_checked(&target_relative)?;
    if target.exists() {
        return Err(AppError::new(
            ErrorCode::NoteAlreadyExists,
            format!("目标位置已存在同名笔记：{target_relative}"),
        ));
    }
    let parent_canonical = parent_dir.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "目标文件夹无法解析").with_details(error.to_string())
    })?;
    if !target.starts_with(&parent_canonical) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "目标路径逃逸出笔记根目录",
        ));
    }
    std::fs::rename(&source, &target)?;
    log::info!("笔记已移动");
    read(root, &target_relative)
}

pub fn planned_move_relative_path(relative_path: &str, parent: &str) -> Result<String, AppError> {
    ensure_markdown(relative_path)?;
    validate_relative(relative_path)?;
    if !parent.is_empty() {
        validate_relative(parent)?;
        if parent
            .split('/')
            .any(|part| part.is_empty() || crate::services::workspace::should_skip(part))
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "目标文件夹不可用于移动笔记",
            ));
        }
    }
    Ok(relative_join(
        parent,
        relative_path.rsplit('/').next().unwrap_or(relative_path),
    ))
}

/// Publish the adjusted Markdown to the new path before retiring the verified original.
/// An interruption can leave both copies. Neither path is overwritten or implicitly retried.
pub fn move_note_with_content(
    root: &WorkspaceRoot,
    relative_path: &str,
    parent: &str,
    content: &str,
    expected_revision: &str,
    rewrite_extensionless_self_links: bool,
) -> Result<NoteDocument, AppError> {
    validate_revision(expected_revision)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("笔记内容超过 8MB，无法移动"));
    }
    let target_relative = planned_move_relative_path(relative_path, parent)?;
    let source = resolve_note(root, relative_path)?;
    if source != root.join_checked(relative_path)? {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请从笔记的实际位置移动",
        ));
    }
    if target_relative.eq_ignore_ascii_case(relative_path) {
        let document = read(root, relative_path)?;
        check_move_revision(&document.revision, expected_revision)?;
        if document.content != content {
            return Err(AppError::invalid_argument("请先保存笔记，或选择其他文件夹"));
        }
        return Ok(document);
    }

    let target = root.resolve_for_write(&target_relative)?;
    let target_directory = target.parent().expect("已校验目标父目录");
    let _source_directory = hold_note_directory(source.parent().expect("已校验原笔记父目录"))?;
    let _target_directory = hold_note_directory(target_directory)?;
    match fs::symlink_metadata(&target) {
        Ok(_) => return Err(move_name_collision(&target_relative)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }

    let mut source_file = open_move_file(&source)?;
    let original = read_move_file(&mut source_file, &source)?;
    check_move_revision(&revision_of(&original), expected_revision)?;
    std::str::from_utf8(&original)
        .map_err(|_| AppError::new(ErrorCode::IoError, "笔记不是 UTF-8 编码，无法移动"))?;

    let mut staging = tempfile::Builder::new()
        .prefix(".quicknote-tmp-")
        .tempfile_in(target_directory)?;
    staging.write_all(content.as_bytes())?;
    if original == content.as_bytes() {
        if let Ok(modified) = source_file.metadata()?.modified() {
            staging.as_file().set_modified(modified)?;
        }
    }
    staging.as_file().sync_all()?;
    let modified = staging.as_file().metadata()?.modified().ok();
    let document = note_document(&target_relative, content.as_bytes().to_vec(), modified)?;

    // Keep a read handle to the staged object across publication. It permits the rename
    // and keeps its file identity alive even if another process replaces the destination.
    let staged = File::open(staging.path())?;
    let staged_id = note_file_identity(&staged)?;
    if staged_id != note_file_identity(staging.as_file())? {
        return Err(move_target_changed());
    }
    if rewrite_extensionless_self_links {
        verify_extensionless_self_link(root, &source)?;
    }
    let staging_path = staging.into_temp_path();
    staging_path.persist_noclobber(&target).map_err(|failure| {
        if failure.error.kind() == std::io::ErrorKind::AlreadyExists {
            move_name_collision(&target_relative)
        } else {
            AppError::from(failure.error)
        }
    })?;

    // Do not retire the source if the published file has disappeared, changed or become
    // inaccessible. Never clean up a target that is no longer our staged file.
    let mut target_file = open_move_file(&target).map_err(|_| move_target_changed())?;
    if note_file_identity(&target_file)? != staged_id
        || read_move_file(&mut target_file, &target)? != content.as_bytes()
    {
        return Err(move_target_changed());
    }
    drop(staged);

    let retire_source = || {
        // An outside editor can add a same-stem file while the destination is being published.
        if rewrite_extensionless_self_links {
            verify_extensionless_self_link(root, &source)?;
        }
        retire_move_file(source_file, &source, &original).map_err(|error| {
            AppError::new(ErrorCode::IoError, "移除旧位置失败，原笔记已保留")
                .with_details(error.to_string())
        })
    };
    if let Err(error) = retire_source() {
        return match retire_move_file(target_file, &target, content.as_bytes()) {
            Ok(()) => Err(error),
            Err(_) => Err(move_target_changed()),
        };
    }
    log::info!("笔记已移动并保留相对链接目标");
    Ok(document)
}

fn verify_extensionless_self_link(root: &WorkspaceRoot, source: &Path) -> Result<(), AppError> {
    let message = "无法唯一确认省略扩展名的自链接，请在链接中写明扩展名后再移动";
    let basename = source
        .file_stem()
        .and_then(|part| part.to_str())
        .filter(|part| !part.contains('.'))
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, message))?;
    validate_relative(basename)?;
    let inferred = infer_markdown_file(&source.with_extension(""), basename, root)
        .map_err(|error| AppError::new(error.code, message).with_details(error.message))?;
    if inferred != source {
        return Err(AppError::new(ErrorCode::InvalidPath, message));
    }
    Ok(())
}

fn check_move_revision(current: &str, expected: &str) -> Result<(), AppError> {
    if current.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "原笔记已被修改，本次移动已取消",
        ))
    }
}

fn move_name_collision(relative_path: &str) -> AppError {
    AppError::new(
        ErrorCode::NoteAlreadyExists,
        format!("目标位置已存在同名笔记：{relative_path}"),
    )
}

fn move_target_changed() -> AppError {
    AppError::new(
        ErrorCode::IoError,
        "移动未完成，原笔记已保留。请检查目标位置后重试",
    )
}

fn hold_note_directory(path: &Path) -> Result<File, AppError> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        options
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let directory = options.open(path)?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || wiki_model::wiki_link(&metadata) || path.canonicalize()? != path {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请选择工作区内实际存在的文件夹，不使用链接目录",
        ));
    }
    Ok(directory)
}

fn open_move_file(path: &Path) -> std::io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_SHARE_READ,
        };
        // Hold a stable object while checking it and block external writes and replacement.
        options
            .access_mode(FILE_GENERIC_READ | DELETE)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

fn read_move_file(file: &mut File, path: &Path) -> Result<Vec<u8>, AppError> {
    wiki_model::verify_bounded_regular_file(file, path, MAX_NOTE_BYTES as usize, "笔记")?;
    let mut bytes = Vec::new();
    file.take(MAX_NOTE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("原笔记超过 8MB，无法移动"));
    }
    Ok(bytes)
}

#[cfg(windows)]
pub(crate) fn note_file_identity(file: &File) -> std::io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: File owns the same handle and info is a writable result buffer.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if id == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "无法确认笔记文件的身份",
        ));
    }
    Ok((u64::from(info.dwVolumeSerialNumber), id))
}

#[cfg(not(windows))]
pub(crate) fn note_file_identity(file: &File) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
fn retire_move_file(file: File, _path: &Path, _expected: &[u8]) -> Result<(), AppError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: The handle was opened for deletion and names the verified object.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&disposition).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn retire_move_file(mut file: File, path: &Path, expected: &[u8]) -> Result<(), AppError> {
    use std::io::Seek;
    file.rewind()?;
    if read_move_file(&mut file, path)? != expected {
        return Err(move_target_changed());
    }
    fs::remove_file(path)?;
    Ok(())
}

/// 读取笔记当前 revision。前端用它轮询外部修改。
pub fn stat(root: &WorkspaceRoot, relative_path: &str) -> Result<NoteStat, AppError> {
    ensure_markdown(relative_path)?;
    let full = resolve_note(root, relative_path)?;
    let metadata = std::fs::metadata(&full)?;
    if metadata.len() > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记超过 8MB，无法检查版本",
        ));
    }
    let bytes = std::fs::read(&full)?;
    Ok(NoteStat {
        relative_path: relative_path.to_string(),
        revision: revision_of(&bytes),
        size: metadata.len(),
        modified_at: metadata.modified().ok().map(format_system_time),
    })
}

pub fn revision_of(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

pub(crate) fn is_markdown(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn ensure_markdown(relative_path: &str) -> Result<(), AppError> {
    ensure_note_area(relative_path)?;
    if !is_markdown(relative_path) {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("不是 Markdown 笔记：{relative_path}"),
        ));
    }
    Ok(())
}

fn ensure_note_area(relative_path: &str) -> Result<(), AppError> {
    if relative_path
        .split('/')
        .any(|part| part.eq_ignore_ascii_case(super::wiki_model::WIKI_DIR))
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请从 Wiki 视图打开或编辑发布文件",
        ));
    }
    Ok(())
}

/// 解析一个必须存在的笔记文件。缺失时返回 NOTE_NOT_FOUND，而不是笼统的路径错误。
pub(crate) fn resolve_note(root: &WorkspaceRoot, relative_path: &str) -> Result<PathBuf, AppError> {
    ensure_note_area(relative_path)?;
    let candidate = root.join_checked(relative_path)?;
    if !candidate.is_file() {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("笔记不存在：{relative_path}"),
        ));
    }
    root.resolve_existing(relative_path)
}

fn validate_revision(revision: &str) -> Result<(), AppError> {
    let valid = revision.len() == 64 && revision.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "revision 必须是 SHA-256 十六进制字符串",
        ));
    }
    Ok(())
}

fn sanitize_title(title: &str) -> Result<String, AppError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidArgument, "标题不能为空"));
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "标题不能包含路径分隔符",
        ));
    }
    if trimmed
        .chars()
        .any(|character| character.is_control() || r#"<>:"|?*"#.contains(character))
    {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "标题包含 Windows 文件名不允许的字符",
        ));
    }
    let without_extension = trimmed
        .strip_suffix(".md")
        .or_else(|| trimmed.strip_suffix(".MD"))
        .or_else(|| trimmed.strip_suffix(".markdown"))
        .or_else(|| trimmed.strip_suffix(".MARKDOWN"))
        .unwrap_or(trimmed);
    let clean = without_extension.trim().trim_end_matches(['.', ' ']);
    if clean.is_empty() || clean == "." || clean == ".." {
        return Err(AppError::new(ErrorCode::InvalidArgument, "标题无效"));
    }
    let limited: String = clean.chars().take(MAX_TITLE_CHARS).collect();
    // 借道路径校验，拒绝 CON、NUL 等 Windows 保留名。
    validate_relative(&format!("{limited}.md"))?;
    Ok(limited)
}

fn normalize_parent(parent: Option<&str>) -> String {
    match parent {
        None => DEFAULT_FOLDER.to_string(),
        Some(value) => value
            .trim()
            .trim_matches('/')
            .trim_matches('\\')
            .to_string(),
    }
}

fn ensure_parent_dir(
    root: &WorkspaceRoot,
    parent: &str,
    create_default: bool,
) -> Result<PathBuf, AppError> {
    if parent.is_empty() {
        return Ok(root.path().to_path_buf());
    }
    ensure_note_area(parent)?;
    validate_relative(parent)?;
    let path = root.join_checked(parent)?;
    if path.exists() {
        if !path.is_dir() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("目标不是文件夹：{parent}"),
            ));
        }
        return Ok(path);
    }
    if create_default {
        std::fs::create_dir_all(&path)?;
        return Ok(path);
    }
    Err(AppError::new(
        ErrorCode::InvalidPath,
        format!("文件夹不存在：{parent}"),
    ))
}

fn unique_target(
    root: &WorkspaceRoot,
    parent: &str,
    title: &str,
) -> Result<(String, PathBuf), AppError> {
    for index in 0..1000 {
        let file_name = if index == 0 {
            format!("{title}.md")
        } else {
            format!("{title}-{}.md", index + 1)
        };
        let relative_path = relative_join(parent, &file_name);
        let target = root.join_checked(&relative_path)?;
        if !target.exists() {
            return Ok((relative_path, target));
        }
    }
    Err(AppError::new(
        ErrorCode::NoteAlreadyExists,
        "同名笔记过多，请更换标题",
    ))
}

fn parent_of(relative_path: &str) -> String {
    relative_path
        .rsplit_once('/')
        .map(|(parent, _)| parent.to_string())
        .unwrap_or_default()
}

fn relative_join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, WorkspaceRoot) {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        (dir, root)
    }

    #[test]
    fn lists_and_reads_markdown_note() {
        let (dir, root) = setup();
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::write(dir.path().join("Inbox").join("hello.md"), "# 你好\n\n正文").expect("写入笔记");
        fs::write(dir.path().join("Inbox").join("image.png"), b"png").expect("写入图片");

        let notes = list(&root);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "hello");

        let document = read(&root, "Inbox/hello.md").expect("读取笔记");
        assert_eq!(document.content, "# 你好\n\n正文");
        assert_eq!(document.revision.len(), 64);
    }

    #[test]
    fn quick_open_preview_reads_only_a_bounded_valid_text_prefix() {
        let (dir, root) = setup();
        let text = format!("{}预览", "a".repeat(8191));
        fs::write(dir.path().join("长笔记.md"), &text).unwrap();
        assert_eq!(
            preview_prefix(&root, "长笔记.md").unwrap(),
            "a".repeat(8191)
        );
        fs::write(dir.path().join("无效.md"), [0xf0, 0x9f]).unwrap();
        assert!(preview_prefix(&root, "无效.md").is_err());
        fs::create_dir(dir.path().join(".quicknote")).unwrap();
        fs::write(dir.path().join(".quicknote/私有.md"), "正文").unwrap();
        assert!(preview_prefix(&root, ".quicknote/私有.md").is_err());
        assert!(preview_prefix(&root, "../无效.md").is_err());
    }

    #[test]
    fn daily_opens_one_exact_file_and_replays_capture_without_duplicate_content() {
        let (_dir, root) = setup();
        let path = daily_path("", "2026-12-09").unwrap();
        let initial = open_daily(&root, &path, "# 十二月\n", None, None).unwrap();
        let same = open_daily(&root, &path, "changed template", None, None).unwrap();
        assert_eq!(initial.revision, same.revision);
        let capture = DailyCapture {
            id: uuid::Uuid::new_v4(),
            time: "23:59".into(),
            text: "中文快记".into(),
        };
        let added = open_daily(&root, &path, "new template", Some(&capture), None).unwrap();
        assert!(added.content.starts_with("# 十二月\n\n## 23:59"));
        let retry = open_daily(&root, &path, "other", Some(&capture), None).unwrap();
        assert_eq!(retry.revision, added.revision);
        assert!(!root.path().join("2026-12-09-2.md").exists());
        assert!(daily_path("../外部", "2026-12-09").is_err());
        assert!(daily_path(".quicknote", "2026-12-09").is_err());
        assert!(daily_path("日报", "2026-02-31").is_err());
        let absent = daily_path("缺少的目录", "2026-12-10").unwrap();
        let error = open_daily(&root, &absent, "initial", None, None).unwrap_err();
        assert!(error.message.contains("缺少的目录"));
        assert!(!root.path().join("2026-12-10.md").exists());
    }

    #[test]
    fn lists_and_reads_markdown_extension_note() {
        // F06：`.markdown` 与 `.md` 同等对待，必须能枚举与读取。
        let (dir, root) = setup();
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::write(
            dir.path().join("Inbox").join("扩展名.markdown"),
            "# 扩展名笔记\n\n正文",
        )
        .expect("写入笔记");

        let notes = list(&root);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].relative_path, "Inbox/扩展名.markdown");
        assert_eq!(notes[0].title, "扩展名");

        let document = read(&root, "Inbox/扩展名.markdown").expect("读取笔记");
        assert_eq!(document.content, "# 扩展名笔记\n\n正文");
    }

    #[test]
    fn missing_link_target_creates_the_confirmed_empty_markdown_file() {
        let (dir, root) = setup();
        fs::create_dir(dir.path().join("资料")).unwrap();
        for (input, infer, expected) in [
            ("资料/章节 #1.markdown", false, "资料/章节 #1.markdown"),
            ("资料/省略扩展名", true, "资料/省略扩展名.md"),
            ("零层.md", false, "零层.md"),
        ] {
            let preview = prepare_link_target(&root, input, infer).unwrap().preview;
            assert_eq!(preview.relative_path, expected);
            assert!(!dir.path().join(expected).exists());
            let note = prepare_link_target(&root, input, infer)
                .unwrap()
                .create(&preview)
                .unwrap();
            assert_eq!(note.relative_path, expected);
            assert_eq!(note.revision, revision_of(b""));
            assert_eq!(fs::read(dir.path().join(expected)).unwrap(), b"");
        }
    }

    #[test]
    fn missing_link_target_preserves_competing_paths_after_preview() {
        for name in ["章节.md", "章节.markdown", "章节"] {
            let (dir, root) = setup();
            let request = prepare_link_target(&root, "章节", true).unwrap();
            let competitor = dir.path().join(name);
            fs::write(&competitor, "外部保存的正文").unwrap();
            let preview = LinkTargetPreview {
                relative_path: request.preview.relative_path.clone(),
                parent_identity: request.preview.parent_identity.clone(),
            };
            assert_eq!(
                prepare_link_target(&root, "章节", true).err().unwrap().code,
                ErrorCode::NoteAlreadyExists
            );
            // This plan already checked the directory before the competing file appeared.
            assert_eq!(
                request.create(&preview).unwrap_err().code,
                ErrorCode::NoteAlreadyExists
            );
            assert_eq!(fs::read_to_string(competitor).unwrap(), "外部保存的正文");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn missing_link_target_rechecks_confirmed_parent_and_filename() {
        let (dir, root) = setup();
        let parent = dir.path().join("资料");
        fs::create_dir(&parent).unwrap();
        let preview = prepare_link_target(&root, "资料/目标.md", false)
            .unwrap()
            .preview;
        fs::rename(&parent, dir.path().join("原资料")).unwrap();
        fs::create_dir(&parent).unwrap();
        let request = prepare_link_target(&root, "资料/目标.md", false).unwrap();
        assert_eq!(
            request.create(&preview).unwrap_err().code,
            ErrorCode::InvalidPath
        );
        let request = prepare_link_target(&root, "资料/其他.md", false).unwrap();
        assert_eq!(
            request.create(&preview).unwrap_err().code,
            ErrorCode::InvalidPath
        );
        assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
        assert_eq!(fs::read_dir(dir.path().join("原资料")).unwrap().count(), 0);
    }

    #[test]
    fn missing_link_target_rejects_invalid_paths_and_missing_directories() {
        let (dir, root) = setup();
        fs::create_dir(dir.path().join(".quicknote")).unwrap();
        fs::create_dir(dir.path().join("资料")).unwrap();
        fs::write(dir.path().join("普通文件"), b"test").unwrap();
        for (input, infer) in [
            ("../越界.md", false),
            ("./资料/目标.md", false),
            ("资料//目标.md", false),
            ("资料/CON.md", false),
            ("资料/末尾.", true),
            ("资料/扩展.txt", false),
            ("资料/扩展.md", true),
            ("资料/流名称:ads.md", false),
            (".quicknote/私有.md", false),
            ("不存在的目录/目标.md", false),
            ("普通文件/目标.md", false),
        ] {
            assert!(prepare_link_target(&root, input, infer).is_err(), "{input}");
        }
        assert_eq!(fs::read_dir(dir.path().join("资料")).unwrap().count(), 0);
        assert_eq!(
            fs::read_dir(dir.path().join(".quicknote")).unwrap().count(),
            0
        );
    }

    #[test]
    fn missing_link_target_rejects_an_existing_directory_at_the_file_path() {
        let (dir, root) = setup();
        fs::create_dir(dir.path().join("目标.markdown")).unwrap();
        assert_eq!(
            prepare_link_target(&root, "目标", true).err().unwrap().code,
            ErrorCode::NoteAlreadyExists
        );
        assert!(!dir.path().join("目标.md").exists());
        fs::create_dir(dir.path().join("没有扩展名的文件夹")).unwrap();
        assert_eq!(
            prepare_link_target(&root, "没有扩展名的文件夹", true)
                .err()
                .unwrap()
                .code,
            ErrorCode::NoteAlreadyExists
        );
    }

    #[test]
    fn creates_notes_in_inbox_and_resolves_name_conflicts() {
        let (_dir, root) = setup();
        let first = create(&root, None, "会议记录", "").expect("创建第一篇");
        assert_eq!(first.relative_path, "Inbox/会议记录.md");
        assert_eq!(first.content, "# 会议记录\n\n");

        let second = create(&root, None, "会议记录", "正文").expect("创建第二篇");
        assert_eq!(second.relative_path, "Inbox/会议记录-2.md");
        assert_eq!(second.content, "正文");

        let third = create(&root, Some(""), "根目录笔记", "").expect("创建根目录笔记");
        assert_eq!(third.relative_path, "根目录笔记.md");
    }

    #[test]
    fn duplicate_publishes_the_buffer_and_keeps_the_source_and_collision() {
        let (dir, root) = setup();
        let source = dir.path().join("原笔记.markdown");
        fs::write(&source, "磁盘原文\r\n").unwrap();
        let folder = dir.path().join("项目/子目录");
        fs::create_dir_all(&folder).unwrap();
        let original_target = folder.join("已有.md");
        fs::write(&original_target, "已有内容").unwrap();

        let error =
            duplicate(&root, "原笔记.markdown", "项目/子目录", "已有", "编辑内容").unwrap_err();
        assert_eq!(error.code, ErrorCode::NoteAlreadyExists);
        assert_eq!(fs::read_to_string(original_target).unwrap(), "已有内容");

        let text = "新编辑\r\n\n";
        let copy = duplicate(&root, "原笔记.markdown", "项目/子目录", "副本.md", text).unwrap();
        assert_eq!(copy.relative_path, "项目/子目录/副本.md");
        assert_eq!(copy.content, text);
        assert_eq!(fs::read(folder.join("副本.md")).unwrap(), text.as_bytes());
        assert_eq!(fs::read(&source).unwrap(), "磁盘原文\r\n".as_bytes());
        assert_eq!(
            fs::read_dir(&folder).unwrap().count(),
            2,
            "失败和成功写入都不残留临时文件"
        );

        let empty = duplicate(&root, "原笔记.markdown", "", "空白副本", "").unwrap();
        assert!(empty.content.is_empty());
        assert_eq!(
            fs::metadata(dir.path().join("空白副本.md")).unwrap().len(),
            0
        );
    }

    #[test]
    fn duplicate_rejects_missing_reserved_or_escaped_paths() {
        let (dir, root) = setup();
        fs::write(dir.path().join("source.md"), "source").unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        for target in ["../", ".git", "missing"] {
            assert!(duplicate(&root, "source.md", target, "escaped", "copy").is_err());
        }
        assert!(duplicate(&root, "../source.md", "", "escaped", "copy").is_err());
        assert!(duplicate(&root, "missing.md", "", "escaped", "copy").is_err());
        assert!(!dir.path().join("escaped.md").exists());
        assert_eq!(fs::read_dir(dir.path().join(".git")).unwrap().count(), 0);
    }

    #[test]
    fn rejects_invalid_titles_and_missing_parents() {
        let (_dir, root) = setup();
        for title in ["", "   ", "a/b", "a\\b", "CON", "bad:name", ".."] {
            assert!(
                create(&root, None, title, "").is_err(),
                "标题 {title:?} 必须被拒绝"
            );
        }
        assert_eq!(
            create(&root, Some("missing"), "标题", "")
                .expect_err("父目录不存在必须失败")
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn write_rejects_stale_revision_and_keeps_external_change() {
        let (dir, root) = setup();
        let created = create(&root, None, "并发", "第一版").expect("创建笔记");
        let saved =
            write(&root, &created.relative_path, "第二版", &created.revision).expect("正常保存");
        assert_eq!(saved.content, "第二版");

        fs::write(dir.path().join(&created.relative_path), "外部程序写入").expect("外部修改");

        let error = write(&root, &created.relative_path, "第三版", &saved.revision)
            .expect_err("旧 revision 必须被拒绝");
        assert_eq!(error.code, ErrorCode::ExternalModificationConflict);
        assert_eq!(
            fs::read_to_string(dir.path().join(&created.relative_path)).expect("读取"),
            "外部程序写入"
        );
    }

    #[test]
    fn renaming_and_moving_never_overwrite() {
        let (dir, root) = setup();
        fs::create_dir_all(dir.path().join("Archive")).expect("创建归档目录");
        let first = create(&root, None, "甲", "").expect("创建甲");
        let second = create(&root, None, "乙", "").expect("创建乙");

        assert_eq!(
            rename(&root, &first.relative_path, "乙")
                .expect_err("重命名冲突必须失败")
                .code,
            ErrorCode::NoteAlreadyExists
        );

        let renamed = rename(&root, &first.relative_path, "丙.md").expect("重命名");
        assert_eq!(renamed.relative_path, "Inbox/丙.md");

        let moved = move_note(&root, &renamed.relative_path, "Archive").expect("移动");
        assert_eq!(moved.relative_path, "Archive/丙.md");
        assert!(dir.path().join("Archive/丙.md").is_file());
        assert!(!dir.path().join("Inbox/丙.md").exists());

        fs::write(dir.path().join("Archive/乙.md"), "占位").expect("创建冲突文件");
        assert_eq!(
            move_note(&root, &second.relative_path, "Archive")
                .expect_err("移动冲突必须失败")
                .code,
            ErrorCode::NoteAlreadyExists
        );
        assert!(dir.path().join("Inbox/乙.md").is_file());
    }

    #[test]
    fn planned_move_writes_the_rebased_payload_and_keeps_assets_in_place() {
        let (dir, root) = setup();
        let old = create(&root, None, "图文", "![附件](photo.png)\r\n").unwrap();
        let target = dir.path().join("计划/归档");
        fs::create_dir_all(&target).unwrap();
        let asset = dir.path().join("Inbox/photo.png");
        fs::write(&asset, b"attachment bytes").unwrap();
        let new_text = "![附件](../../Inbox/photo.png)\r\n新的编辑内容\r\n";

        let moved = move_note_with_content(
            &root,
            &old.relative_path,
            "计划/归档",
            new_text,
            &old.revision,
            false,
        )
        .unwrap();
        assert_eq!(moved.relative_path, "计划/归档/图文.md");
        assert_eq!(moved.content, new_text);
        assert_eq!(moved.revision, revision_of(new_text.as_bytes()));
        assert_eq!(
            fs::read(target.join("图文.md")).unwrap(),
            new_text.as_bytes()
        );
        assert!(!dir.path().join(old.relative_path).exists());
        assert_eq!(fs::read(asset).unwrap(), b"attachment bytes");
        assert_eq!(fs::read_dir(target).unwrap().count(), 1);
    }

    #[test]
    fn planned_move_preserves_explicit_self_link_beside_a_destination_stem_match() {
        let (dir, root) = setup();
        let old = create(&root, None, "清单", "[章节](清单#主题)\r\n").unwrap();
        let destination = dir.path().join("归档");
        fs::create_dir_all(&destination).unwrap();
        let other = destination.join("清单.markdown");
        fs::write(&other, "另一篇").unwrap();
        let adopted = "[章节](清单.md#主题)\r\n";

        let moved = move_note_with_content(
            &root,
            &old.relative_path,
            "归档",
            adopted,
            &old.revision,
            true,
        )
        .unwrap();
        assert_eq!(moved.relative_path, "归档/清单.md");
        assert_eq!(
            fs::read(destination.join("清单.md")).unwrap(),
            adopted.as_bytes()
        );
        assert_eq!(fs::read_to_string(other).unwrap(), "另一篇");
        assert!(!dir.path().join(old.relative_path).exists());
    }

    #[test]
    fn planned_move_refuses_ambiguous_extensionless_self_link_without_writing() {
        let (dir, root) = setup();
        let old = create(&root, None, "清单", "[章节](清单#主题)\r\n").unwrap();
        let destination = dir.path().join("归档");
        fs::create_dir_all(&destination).unwrap();
        let other = dir.path().join("Inbox/清单.markdown");
        fs::write(&other, "另一篇").unwrap();

        let error = move_note_with_content(
            &root,
            &old.relative_path,
            "归档",
            "[章节](清单.md#主题)\r\n",
            &old.revision,
            true,
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::NoteAlreadyExists);
        assert!(error.message.contains("写明扩展名"));
        assert_eq!(
            fs::read(dir.path().join(old.relative_path)).unwrap(),
            old.content.as_bytes()
        );
        assert_eq!(fs::read_to_string(other).unwrap(), "另一篇");
        assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    }

    #[test]
    fn planned_move_checks_original_revision_even_without_rebase_and_rejects_collision() {
        let (dir, root) = setup();
        let old = create(&root, None, "图文", "最初版本").unwrap();
        let source = dir.path().join(&old.relative_path);
        let destination = dir.path().join("归档/图文.md");
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        fs::write(&source, "外部修改").unwrap();

        for parent in ["归档", "Inbox"] {
            let error = move_note_with_content(
                &root,
                &old.relative_path,
                parent,
                &old.content,
                &old.revision,
                false,
            )
            .unwrap_err();
            assert_eq!(error.code, ErrorCode::ExternalModificationConflict);
        }
        assert!(!destination.exists());
        assert_eq!(fs::read_to_string(&source).unwrap(), "外部修改");

        fs::write(&destination, "已存在的笔记").unwrap();
        let current_revision = revision_of("外部修改".as_bytes());
        let error = move_note_with_content(
            &root,
            &old.relative_path,
            "归档",
            "更新链接",
            &current_revision,
            false,
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::NoteAlreadyExists);
        assert_eq!(fs::read_to_string(&source).unwrap(), "外部修改");
        assert_eq!(fs::read_to_string(&destination).unwrap(), "已存在的笔记");
    }

    #[test]
    fn planned_move_rejects_invalid_paths_and_oversized_payloads_before_writing() {
        let (dir, root) = setup();
        let source = create(&root, None, "笔记", "原文").unwrap();
        fs::create_dir_all(dir.path().join("归档")).unwrap();
        for parent in ["../", "/归档", ".git", "归档/不存在"] {
            assert!(move_note_with_content(
                &root,
                &source.relative_path,
                parent,
                "更新后",
                &source.revision,
                false,
            )
            .is_err());
        }
        let oversized = "x".repeat(MAX_NOTE_BYTES as usize + 1);
        assert_eq!(
            move_note_with_content(
                &root,
                &source.relative_path,
                "归档",
                &oversized,
                &source.revision,
                false,
            )
            .unwrap_err()
            .code,
            ErrorCode::InvalidArgument,
        );
        assert_eq!(
            fs::read_to_string(dir.path().join(source.relative_path)).unwrap(),
            "原文"
        );
        assert_eq!(fs::read_dir(dir.path().join("归档")).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn planned_move_leaves_source_and_rolls_back_target_when_original_cannot_be_deleted() {
        let (dir, root) = setup();
        let source = create(&root, None, "笔记", "原文").unwrap();
        let source_path = dir.path().join(&source.relative_path);
        let target_directory = dir.path().join("归档");
        fs::create_dir_all(&target_directory).unwrap();
        let permissions = fs::metadata(&source_path).unwrap().permissions();
        let mut protected = permissions.clone();
        protected.set_readonly(true);
        fs::set_permissions(&source_path, protected).unwrap();

        let result = move_note_with_content(
            &root,
            &source.relative_path,
            "归档",
            "更新链接",
            &source.revision,
            false,
        );
        fs::set_permissions(&source_path, permissions).unwrap();
        assert_eq!(result.unwrap_err().code, ErrorCode::IoError);
        assert_eq!(fs::read_to_string(source_path).unwrap(), "原文");
        assert_eq!(fs::read_dir(target_directory).unwrap().count(), 0);
    }

    #[test]
    fn reads_and_writes_one_megabyte_document() {
        let (_dir, root) = setup();
        let created = create(&root, None, "大文档", "").expect("创建");
        let mut content = String::with_capacity(1024 * 1024);
        while content.len() < 1024 * 1024 {
            content.push_str("中文段落与 ASCII text。\n");
        }
        let saved =
            write(&root, &created.relative_path, &content, &created.revision).expect("写入 1MB");
        assert_eq!(saved.content.len(), content.len());
        let reloaded = read(&root, &created.relative_path).expect("重新读取");
        assert_eq!(reloaded.content, content);
    }

    #[test]
    fn supports_chinese_and_long_paths() {
        let (dir, root) = setup();
        let long_segment = "很长的中文目录名称用于验证超级长路径支持".repeat(3);
        let mut parent = String::new();
        for index in 0..5 {
            parent = if parent.is_empty() {
                format!("{long_segment}-{index}")
            } else {
                format!("{parent}/{long_segment}-{index}")
            };
        }
        fs::create_dir_all(dir.path().join(&parent)).expect("创建长路径目录");
        assert!(dir.path().join(&parent).as_os_str().len() > 260);

        let created = create(&root, Some(&parent), "长路径笔记", "内容").expect("创建长路径笔记");
        assert!(created.relative_path.starts_with(&parent));
        let notes = list(&root);
        assert!(notes
            .iter()
            .any(|note| note.relative_path == created.relative_path));
        let read_back = read(&root, &created.relative_path).expect("读取长路径笔记");
        assert_eq!(read_back.content, "内容");
    }

    #[test]
    fn stat_tracks_external_revision_changes() {
        let (dir, root) = setup();
        let created = create(&root, None, "状态", "a").expect("创建");
        let before = stat(&root, &created.relative_path).expect("读取状态");
        assert_eq!(before.revision, created.revision);
        fs::write(dir.path().join(&created.relative_path), "b").expect("外部修改");
        let after = stat(&root, &created.relative_path).expect("再次读取状态");
        assert_ne!(before.revision, after.revision);
    }

    #[test]
    fn rejects_missing_and_traversal_notes() {
        let (_dir, root) = setup();
        assert_eq!(
            read(&root, "missing.md")
                .expect_err("缺失笔记必须失败")
                .code,
            ErrorCode::NoteNotFound
        );
        assert_eq!(
            read(&root, "../escape.md")
                .expect_err("路径穿越必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
        assert_eq!(
            write(&root, "../escape.md", "x", &"a".repeat(64))
                .expect_err("写入路径穿越必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn revision_changes_with_content() {
        assert_ne!(revision_of(b"a"), revision_of(b"b"));
        assert_eq!(revision_of(b"same"), revision_of(b"same"));
    }

    /// F07：首次创建笔记前必须校验真实父目录仍在工作区内。
    #[test]
    fn create_at_rejects_parent_resolved_outside_workspace() {
        let (dir, root) = setup();
        let outside = tempfile::tempdir().expect("库外目录");
        #[cfg(windows)]
        let link_result =
            std::os::windows::fs::symlink_dir(outside.path(), dir.path().join("link"));
        #[cfg(not(windows))]
        let link_result = std::os::unix::fs::symlink(outside.path(), dir.path().join("link"));
        if link_result.is_err() {
            eprintln!("当前环境不允许创建目录链接，跳过 create_at 越界测试");
            return;
        }

        let error = create_at(&root, "link/逃逸.md", "内容").expect_err("库外父目录必须拒绝");
        assert_eq!(error.code, ErrorCode::PathOutsideWorkspace);
        assert!(!outside.path().join("逃逸.md").exists());
    }
}

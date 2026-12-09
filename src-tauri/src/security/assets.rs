use std::borrow::Cow;
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use image::ImageFormat;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{
    directory_identity, display_path, validate_relative, WorkspaceRoot,
};
use crate::services::notes::{is_markdown, resolve_note};
use crate::services::wiki_model::{
    check_relative, checked_path, read_limited, verify_bounded_regular_file, wiki_link, WIKI_DIR,
};
use crate::services::workspace::should_skip;
use crate::state::ExternalDoc;

const ALLOWED_IMAGE_EXTENSIONS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
pub(crate) const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;
pub(crate) const OPEN_ATTACHMENT_EXTENSIONS: [&str; 17] = [
    "pdf", "txt", "csv", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "gif", "webp", "bmp", "mp3",
    "wav", "flac", "mp4", "webm",
];

#[derive(Debug)]
pub(crate) struct WorkspaceAttachment {
    pub(crate) path: PathBuf,
    // On Windows, these handles deny replacement and directory renames during the Shell handoff.
    guards: Vec<File>,
}

impl WorkspaceAttachment {
    pub(crate) fn bounded_file(&self, max_bytes: usize, label: &str) -> Result<&File, AppError> {
        let file = self
            .guards
            .last()
            .ok_or_else(|| AppError::internal("缺少附件文件句柄"))?;
        verify_bounded_regular_file(file, &self.path, max_bytes, label)?;
        Ok(file)
    }
}

/// Both inputs are already decoded workspace-relative paths. The source is an
/// existing Markdown note, while the attachment must have an approved extension.
pub(crate) fn prepare_workspace_attachment(
    root: &WorkspaceRoot,
    source_relative: &str,
    relative: &str,
) -> Result<WorkspaceAttachment, AppError> {
    check_attachment_relative(relative)?;
    check_attachment_extension(Path::new(relative))?;

    let (_, mut guards) = guard_attachment_source(root, source_relative)?;
    let path = guard_attachment_path(root, relative, false, &mut guards)?;
    check_attachment_extension(&path)?;
    reject_executable_attachment(&path)?;
    Ok(WorkspaceAttachment { path, guards })
}

#[cfg(windows)]
fn reject_executable_attachment(path: &Path) -> Result<(), AppError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetBinaryTypeW;

    let file = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let mut binary_type = 0;
    // The path is NUL-terminated and the checked file is held open until dispatch.
    if unsafe { GetBinaryTypeW(file.as_ptr(), &mut binary_type) } != 0 {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "不能从笔记链接打开可执行文件",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn reject_executable_attachment(_path: &Path) -> Result<(), AppError> {
    Ok(())
}

/// Safely opens an attachment below the original parent of an external note.
fn prepare_external_attachment(
    document: &ExternalDoc,
    relative: &str,
) -> Result<WorkspaceAttachment, AppError> {
    check_attachment_relative(relative)?;
    check_attachment_extension(Path::new(relative))?;
    let (root, mut guards) = external_asset_root(document)?;
    let path = guard_attachment_path(&root, relative, false, &mut guards)?;
    ensure_external_asset_parent(document, &root)?;
    Ok(WorkspaceAttachment { path, guards })
}

pub(crate) fn prepare_external_attachment_link(
    document: &ExternalDoc,
    href: &str,
) -> Result<WorkspaceAttachment, AppError> {
    if href.chars().any(char::is_control) {
        return Err(invalid_attachment_entry());
    }
    let href = href.trim();
    let relative = href.strip_prefix("./").unwrap_or(href);
    if relative.contains(['#', '?']) {
        return Err(invalid_attachment_entry());
    }
    let relative = relative
        .split('/')
        .map(|part| {
            let decoded = strict_percent_decode(part).ok_or_else(invalid_attachment_entry)?;
            if decoded.contains('/') || decoded.chars().any(char::is_control) {
                return Err(invalid_attachment_entry());
            }
            Ok(decoded)
        })
        .collect::<Result<Vec<_>, _>>()?
        .join("/");
    let attachment = prepare_external_attachment(document, &relative)?;
    check_attachment_extension(&attachment.path)?;
    reject_executable_attachment(&attachment.path)?;
    Ok(attachment)
}

pub(crate) fn external_asset_root(
    document: &ExternalDoc,
) -> Result<(WorkspaceRoot, Vec<File>), AppError> {
    let filename = document
        .path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| is_markdown(name))
        .ok_or_else(invalid_attachment_source)?;
    check_attachment_relative(filename)?;

    // Verify the registered directory before opening any attachment. Keep the
    // same guarded handles through the read so the lookup cannot redirect it.
    let (root, guard) = external_asset_parent(document)?;
    let mut guards = vec![guard];
    guard_attachment_path(&root, filename, true, &mut guards)?;
    ensure_external_asset_parent(document, &root)?;
    Ok((root, guards))
}

pub(crate) fn external_asset_parent(
    document: &ExternalDoc,
) -> Result<(WorkspaceRoot, File), AppError> {
    let parent = document
        .path
        .parent()
        .ok_or_else(invalid_attachment_source)?;
    let guard = guard_attachment_entry(parent, true, true)?;
    let root = WorkspaceRoot::new(parent)?;
    ensure_external_asset_parent(document, &root)?;
    Ok((root, guard))
}

pub(crate) fn ensure_external_asset_parent(
    document: &ExternalDoc,
    root: &WorkspaceRoot,
) -> Result<(), AppError> {
    if document.path.parent() != Some(root.path())
        || document.parent_identity.as_deref() != Some(directory_identity(root.path())?.as_str())
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "外部文档目录已变化，请重新打开文档",
        ));
    }
    Ok(())
}

pub(crate) struct RasterImage {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// Preview and export use the same guarded path resolution and raster-only byte reader.
pub(crate) fn read_external_raster(
    document: &ExternalDoc,
    source: &str,
) -> Result<RasterImage, AppError> {
    let source = source.strip_prefix("./").unwrap_or(source);
    let relative = percent_encoding::percent_decode_str(source)
        .decode_utf8()
        .map_err(|_| AppError::new(ErrorCode::InvalidPath, "图片路径编码无效"))?;
    validate_image_reference(&relative)?;
    let attachment = prepare_external_attachment(document, &relative)?;
    read_raster(attachment.bounded_file(MAX_IMAGE_BYTES, "图片")?)
}

/// Native selections can live outside the note's tree but must be ordinary files
/// selected by their actual names. Keep their complete path pinned while reading.
pub(crate) fn guard_picked_external_image(
    root: &WorkspaceRoot,
    selected: &Path,
) -> Result<(WorkspaceAttachment, Option<String>), AppError> {
    if !selected.is_absolute() || selected.to_str().is_none() {
        return Err(invalid_attachment_entry());
    }
    let extension = selected
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension == "svg" || !is_allowed_image_extension(&extension) {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "请选择 PNG、JPEG、GIF、WebP 或 BMP 图片",
        ));
    }
    let (attachment, relative) = guard_picked_attachment(root, selected)?;
    attachment.bounded_file(MAX_IMAGE_BYTES, "图片")?;
    Ok((attachment, relative))
}

pub(crate) fn guard_picked_attachment(
    root: &WorkspaceRoot,
    selected: &Path,
) -> Result<(WorkspaceAttachment, Option<String>), AppError> {
    if !selected.is_absolute() || selected.to_str().is_none() {
        return Err(invalid_attachment_entry());
    }
    check_attachment_extension(selected)?;
    let mut current = PathBuf::new();
    let mut guards = Vec::new();
    let mut parts = selected.components().peekable();
    while let Some(part) = parts.next() {
        match part {
            Component::Prefix(_) | Component::RootDir => current.push(part),
            Component::Normal(name) => {
                check_relative(name.to_str().ok_or_else(invalid_attachment_entry)?)?;
                current.push(name);
                let directory = parts.peek().is_some();
                guards.push(open_attachment_entry(
                    &current, directory, directory, !directory,
                )?);
            }
            _ => return Err(invalid_attachment_entry()),
        }
    }
    let path = selected.canonicalize().map_err(attachment_io_error)?;
    let original = display_path(selected).replace('\\', "/");
    let canonical = display_path(&path).replace('\\', "/");
    if original != canonical
        && !(cfg!(windows) && original.to_lowercase() == canonical.to_lowercase())
    {
        return Err(invalid_attachment_entry());
    }
    let relative = path
        .strip_prefix(root.path())
        .ok()
        .map(|relative| display_path(relative).replace('\\', "/"));
    if let Some(relative) = &relative {
        check_attachment_relative(relative)?;
        if guard_attachment_path(root, relative, false, &mut guards)? != path {
            return Err(invalid_attachment_entry());
        }
    }
    reject_executable_attachment(&path)?;
    Ok((WorkspaceAttachment { path, guards }, relative))
}

pub(crate) fn read_raster(file: &File) -> Result<RasterImage, AppError> {
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::invalid_argument("图片超过 12 MiB"));
    }
    let mime = match image::guess_format(&bytes) {
        Ok(ImageFormat::Png) => "image/png",
        Ok(ImageFormat::Jpeg) => "image/jpeg",
        Ok(ImageFormat::Gif) => "image/gif",
        Ok(ImageFormat::WebP) => "image/webp",
        Ok(ImageFormat::Bmp) => "image/bmp",
        _ => {
            return Err(AppError::new(
                ErrorCode::UnsupportedFileType,
                "仅支持 PNG、JPEG、GIF、WebP 和 BMP 图片",
            ))
        }
    };
    Ok(RasterImage { mime, bytes })
}

pub(crate) fn workspace_attachment_source_directory(
    root: &WorkspaceRoot,
    source_relative: &str,
) -> Result<PathBuf, AppError> {
    let (source, _guards) = guard_attachment_source(root, source_relative)?;
    source
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(invalid_attachment_source)
}

/// Translate the native selection to a plain relative path, checking its
/// original components for aliases before using its canonical path.
pub(crate) fn picked_workspace_attachment(
    root: &WorkspaceRoot,
    source_relative: &str,
    selected: &Path,
) -> Result<String, AppError> {
    let relative = picked_attachment_relative(root, selected, attachment_outside_workspace)?;
    let attachment = prepare_workspace_attachment(root, source_relative, &relative)?;
    checked_picked_attachment_path(root, selected, &attachment, attachment_outside_workspace)
}

pub(crate) fn picked_external_attachment(
    document: &ExternalDoc,
    selected: &Path,
) -> Result<(String, String), AppError> {
    let (root, _guard) = external_asset_parent(document)?;
    let outside = || AppError::new(ErrorCode::InvalidPath, "请选择外部笔记所在文件夹内的附件");
    let relative = picked_attachment_relative(&root, selected, outside)?;
    let attachment = prepare_external_attachment(document, &relative)?;
    check_attachment_extension(&attachment.path)?;
    reject_executable_attachment(&attachment.path)?;
    let relative = checked_picked_attachment_path(&root, selected, &attachment, outside)?;
    const ESCAPES: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'/')
        .remove(b'.')
        .remove(b'-')
        .remove(b'_')
        .remove(b'~');
    let label = relative
        .rsplit('/')
        .next()
        .ok_or_else(invalid_attachment_entry)?
        .to_owned();
    let href = percent_encoding::utf8_percent_encode(&relative, ESCAPES).to_string();
    Ok((href, label))
}

fn picked_attachment_relative(
    root: &WorkspaceRoot,
    selected: &Path,
    outside: fn() -> AppError,
) -> Result<String, AppError> {
    if !selected.is_absolute() || selected.to_str().is_none() || root.path().to_str().is_none() {
        return Err(invalid_attachment_entry());
    }
    let workspace_display = display_path(root.path());
    let display = display_path(selected);
    let mut components = Path::new(&display).components();
    for expected in Path::new(&workspace_display).components() {
        let matches = components.next().is_some_and(|actual| {
            actual == expected
                || (cfg!(windows)
                    && actual.as_os_str().to_string_lossy().to_lowercase()
                        == expected.as_os_str().to_string_lossy().to_lowercase())
        });
        if !matches {
            return Err(outside());
        }
    }
    let parts = components
        .map(|part| match part {
            Component::Normal(name) => name.to_str().ok_or_else(invalid_attachment_entry),
            _ => Err(invalid_attachment_entry()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(parts.join("/"))
}

fn checked_picked_attachment_path(
    root: &WorkspaceRoot,
    selected: &Path,
    attachment: &WorkspaceAttachment,
    outside: fn() -> AppError,
) -> Result<String, AppError> {
    // Windows can have case-sensitive directories. Matching a lexical prefix
    // case-insensitively must never return a different file in a same-named root.
    if selected.canonicalize().map_err(attachment_io_error)? != attachment.path {
        return Err(outside());
    }
    attachment
        .path
        .strip_prefix(root.path())
        .ok()
        .and_then(Path::to_str)
        .map(|relative| relative.replace('\\', "/"))
        .ok_or_else(outside)
}

pub(crate) fn guard_attachment_source(
    root: &WorkspaceRoot,
    source_relative: &str,
) -> Result<(PathBuf, Vec<File>), AppError> {
    if !is_markdown(source_relative) {
        return Err(invalid_attachment_source());
    }
    check_attachment_relative(source_relative)?;
    let mut guards = vec![guard_attachment_entry(root.path(), true, true)?];
    let path = guard_attachment_path(root, source_relative, true, &mut guards)?;
    if !is_markdown(&path.to_string_lossy()) {
        return Err(invalid_attachment_source());
    }
    Ok((path, guards))
}

fn invalid_attachment_source() -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        "请从工作区的 Markdown 笔记选择或打开附件",
    )
}

fn attachment_outside_workspace() -> AppError {
    AppError::new(ErrorCode::PathOutsideWorkspace, "请选择当前工作区内的附件")
}

fn check_attachment_relative(relative: &str) -> Result<(), AppError> {
    if check_relative(relative).is_err() || relative.split('/').any(should_skip) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请使用工作区内的普通相对附件路径",
        ));
    }
    Ok(())
}

fn check_attachment_extension(path: &Path) -> Result<(), AppError> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !OPEN_ATTACHMENT_EXTENSIONS.contains(&extension.as_str()) {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "不支持从笔记链接打开该文件类型",
        ));
    }
    Ok(())
}

fn guard_attachment_path(
    root: &WorkspaceRoot,
    relative: &str,
    share_file_writes: bool,
    guards: &mut Vec<File>,
) -> Result<PathBuf, AppError> {
    let mut path = root.path().to_path_buf();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        let candidate = path.join(part);
        let is_dir = parts.peek().is_some();
        let guard = guard_attachment_entry(&candidate, is_dir, is_dir || share_file_writes)?;
        let resolved = candidate.canonicalize().map_err(attachment_io_error)?;
        let actual_name = resolved.file_name().and_then(|name| name.to_str());
        if resolved.parent() != Some(path.as_path())
            || !actual_name.is_some_and(|name| {
                !should_skip(name)
                    && (name == part
                        || (cfg!(windows) && name.to_lowercase() == part.to_lowercase()))
            })
        {
            return Err(invalid_attachment_entry());
        }
        if !is_dir {
            verify_bounded_regular_file(&guard, &resolved, usize::MAX, "链接附件")?;
        }
        guards.push(guard);
        path = resolved;
    }
    Ok(path)
}

pub(crate) fn guard_attachment_entry(
    path: &Path,
    is_dir: bool,
    share_writes: bool,
) -> Result<File, AppError> {
    open_attachment_entry(path, is_dir, share_writes, true)
}

fn open_attachment_entry(
    path: &Path,
    is_dir: bool,
    share_writes: bool,
    visible: bool,
) -> Result<File, AppError> {
    check_attachment_entry(
        &fs::symlink_metadata(path).map_err(attachment_io_error)?,
        is_dir,
        visible,
    )?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            FILE_SHARE_WRITE,
        };
        let flags = FILE_FLAG_OPEN_REPARSE_POINT
            | if is_dir {
                FILE_FLAG_BACKUP_SEMANTICS
            } else {
                0
            };
        let share = FILE_SHARE_READ | if share_writes { FILE_SHARE_WRITE } else { 0 };
        // Read access participates in Windows sharing checks. An attributes-only
        // handle cannot reliably prevent other handles from changing the path.
        options.share_mode(share).custom_flags(flags);
    }
    #[cfg(not(windows))]
    let _ = share_writes;
    let file = options.open(path).map_err(attachment_io_error)?;
    check_attachment_entry(
        &file.metadata().map_err(attachment_io_error)?,
        is_dir,
        visible,
    )?;
    Ok(file)
}

fn check_attachment_entry(
    metadata: &Metadata,
    is_dir: bool,
    visible: bool,
) -> Result<(), AppError> {
    if wiki_link(metadata)
        || !(if is_dir {
            metadata.is_dir()
        } else {
            metadata.is_file()
        })
    {
        return Err(invalid_attachment_entry());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
        };
        if visible
            && metadata.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0
        {
            return Err(invalid_attachment_entry());
        }
    }
    #[cfg(not(windows))]
    let _ = visible;
    Ok(())
}

fn invalid_attachment_entry() -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        "请使用工作区内实际存在的普通文件和文件夹",
    )
}

fn attachment_io_error(error: std::io::Error) -> AppError {
    #[cfg(windows)]
    if error.raw_os_error() == Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32)
    {
        return AppError::new(ErrorCode::IoError, "笔记或链接文件正在被修改，请稍后重试");
    }
    AppError::new(ErrorCode::AssetNotFound, "笔记或链接文件不存在或无法访问")
        .with_details(error.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRequest {
    pub note: String,
    pub src: String,
    pub workspace_id: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AssetQuery {
    Workspace(AssetRequest),
    External { document_id: String, src: String },
}

pub(crate) fn parse_asset_protocol_query(query: Option<&str>) -> Result<AssetQuery, AppError> {
    let external = query.filter(|value| {
        value
            .split('&')
            .any(|pair| pair == "doc" || pair.starts_with("doc="))
    });
    let Some(external) = external else {
        return parse_asset_query(query).map(AssetQuery::Workspace);
    };

    let invalid = || AppError::invalid_argument("外部文档图片参数无效");
    let mut document_id = None;
    let mut src = None;
    for pair in external.split('&') {
        let (key, value) = pair.split_once('=').ok_or_else(invalid)?;
        let field = match key {
            "doc" => &mut document_id,
            "src" => &mut src,
            _ => return Err(invalid()),
        };
        if field.is_some() {
            return Err(invalid());
        }
        let decoded = strict_percent_decode(value).ok_or_else(invalid)?;
        if decoded.trim().is_empty() || decoded.chars().any(char::is_control) {
            return Err(invalid());
        }
        *field = Some(decoded.into_owned());
    }
    Ok(AssetQuery::External {
        document_id: document_id.ok_or_else(invalid)?,
        src: src.ok_or_else(invalid)?,
    })
}

fn strict_percent_decode(value: &str) -> Option<Cow<'_, str>> {
    if value.bytes().enumerate().any(|(index, byte)| {
        byte == b'%'
            && !value
                .as_bytes()
                .get(index + 1..index + 3)
                .is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit))
    }) {
        return None;
    }
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .ok()
}

/// 校验 Markdown 图片引用路径。
/// 允许 `../`，但只允许普通片段与父级片段；最终是否越界由 [`resolve_asset`] 规范化后判断。
pub fn validate_image_reference(src: &str) -> Result<(), AppError> {
    let trimmed = src.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidPath, "图片路径不能为空"));
    }
    if trimmed.contains('\0') || trimmed.contains('\\') {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "图片路径包含非法字符或反斜杠",
        ));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "禁止使用绝对图片路径",
        ));
    }
    if has_uri_scheme(trimmed) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "禁止在本地图片中使用协议 URL",
        ));
    }
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(_) | Component::ParentDir => {}
            _ => {
                return Err(AppError::new(
                    ErrorCode::InvalidPath,
                    "图片路径包含非法片段",
                ));
            }
        }
    }
    let extension = Path::new(trimmed)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_allowed_image_extension(&extension) {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            format!("不支持的图片类型：{extension}"),
        ));
    }
    Ok(())
}

/// 以笔记文件所在目录为基准解析图片，最终路径必须位于工作区根目录内。
/// Markdown 目标可能包含百分号编码（例如空格写作 `%20`），先解码再校验与定位。
pub fn resolve_asset(
    root: &WorkspaceRoot,
    note_relative_path: &str,
    src: &str,
) -> Result<PathBuf, AppError> {
    validate_relative(note_relative_path)?;
    if !is_markdown(note_relative_path) {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            "图片必须从 Markdown 笔记中引用",
        ));
    }
    let decoded_src = percent_encoding::percent_decode_str(src)
        .decode_utf8_lossy()
        .to_string();
    validate_image_reference(&decoded_src)?;
    let note_path = resolve_note(root, note_relative_path)?;
    let note_dir = note_path
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, "笔记路径缺少父目录"))?;
    let note_dir_relative = note_relative_path
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("");
    if !lexically_inside_workspace(note_dir_relative, &decoded_src) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "图片路径逃逸出工作区",
        ));
    }
    let candidate = note_dir.join(&decoded_src);
    let canonical = candidate.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::AssetNotFound, "图片不存在或无法访问")
            .with_details(error.to_string())
    })?;
    if !canonical.starts_with(root.path()) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "图片路径逃逸出工作区",
        ));
    }
    if !canonical.is_file() {
        return Err(AppError::new(ErrorCode::AssetNotFound, "图片不是文件"));
    }
    Ok(canonical)
}

/// Normal notes keep their existing attachment behavior. Wiki output has its own
/// stricter path and file-identity rules, including for assets loaded by WebView.
pub fn read_asset(
    root: &WorkspaceRoot,
    request: &AssetRequest,
) -> Result<(PathBuf, Vec<u8>), AppError> {
    let Some((index, _)) = request
        .note
        .split('/')
        .enumerate()
        .find(|(_, part)| part.eq_ignore_ascii_case(WIKI_DIR))
    else {
        let path = resolve_asset(root, &request.note, &request.src)?;
        let bytes = std::fs::read(&path).map_err(asset_read_error)?;
        return Ok((path, bytes));
    };

    check_relative(&request.note)?;
    let mut parts = request.note.split('/').collect::<Vec<_>>();
    if !is_markdown(&request.note)
        || !valid_wiki_asset_path(&parts, index)
        || parts.len() <= index + 1
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "图片必须从 Wiki 发布区的 Markdown 引用",
        ));
    }
    let source_root = parts[..index].to_vec();
    read_limited(&checked_path(root, &request.note, false).map_err(asset_read_error)?)?;

    let decoded = percent_encoding::percent_decode_str(&request.src)
        .decode_utf8()
        .map_err(|_| AppError::new(ErrorCode::InvalidPath, "图片路径不是有效 UTF-8"))?;
    validate_image_reference(&decoded)?;
    parts.pop();
    for part in decoded.split('/') {
        match part {
            "" | "." => (),
            ".." if parts.pop().is_some() => (),
            ".." => {
                return Err(AppError::new(
                    ErrorCode::PathOutsideWorkspace,
                    "图片路径逃逸出工作区",
                ))
            }
            _ => parts.push(part),
        }
    }
    if !valid_wiki_asset_path(&parts, index)
        || (parts
            .get(index)
            .is_some_and(|part| part.eq_ignore_ascii_case(WIKI_DIR))
            && parts[..index] != source_root)
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "Wiki 图片路径指向私有数据或其他发布区",
        ));
    }
    let path = checked_path(root, &parts.join("/"), false).map_err(asset_read_error)?;
    let bytes = read_limited(&path).map_err(asset_read_error)?;
    Ok((path, bytes))
}

fn valid_wiki_asset_path(parts: &[&str], index: usize) -> bool {
    parts.iter().enumerate().all(|(position, part)| {
        !part.starts_with('.') || (position == index && part.eq_ignore_ascii_case(WIKI_DIR))
    }) && !(parts
        .get(index)
        .is_some_and(|part| part.eq_ignore_ascii_case(WIKI_DIR))
        && parts
            .get(index + 1)
            .is_some_and(|part| part.eq_ignore_ascii_case("metadata")))
}

fn asset_read_error(error: impl Into<AppError>) -> AppError {
    let error = error.into();
    if error.code == ErrorCode::IoError {
        return AppError::new(ErrorCode::AssetNotFound, "图片不存在或无法读取")
            .with_details(error.message);
    }
    error
}

pub fn parse_asset_query(query: Option<&str>) -> Result<AssetRequest, AppError> {
    let Some(query) = query else {
        return Err(AppError::new(ErrorCode::InvalidArgument, "缺少资源参数"));
    };
    let mut note: Option<String> = None;
    let mut src: Option<String> = None;
    let mut workspace_id: Option<String> = None;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        let decoded = percent_encoding::percent_decode_str(value)
            .decode_utf8_lossy()
            .to_string();
        match key {
            "note" => note = Some(decoded),
            "src" => src = Some(decoded),
            "ws" => {
                let trimmed = decoded.trim();
                if !trimmed.is_empty() {
                    workspace_id = Some(trimmed.to_string());
                }
            }
            _ => {}
        }
    }
    Ok(AssetRequest {
        note: note.ok_or_else(|| AppError::new(ErrorCode::InvalidArgument, "缺少笔记路径"))?,
        src: src.ok_or_else(|| AppError::new(ErrorCode::InvalidArgument, "缺少图片路径"))?,
        workspace_id,
    })
}

pub fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

pub fn is_allowed_image_extension(extension: &str) -> bool {
    ALLOWED_IMAGE_EXTENSIONS.contains(&extension)
}

/// 在 canonicalize 之前按路径片段判断是否越过工作区根目录。
/// 这样即使越界文件不存在，也会返回 PATH_OUTSIDE_WORKSPACE 而不是 ASSET_NOT_FOUND。
fn lexically_inside_workspace(note_dir_relative: &str, src: &str) -> bool {
    let mut depth = note_dir_relative
        .split('/')
        .filter(|segment| !segment.is_empty())
        .count();
    for segment in src.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return false;
                }
                depth -= 1;
            }
            _ => depth += 1,
        }
    }
    true
}

/// 打开外部链接前的协议校验。只允许 http / https / mailto。
pub fn validate_external_url(raw: &str) -> Result<(), AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|character| character.is_control()) {
        return Err(AppError::new(ErrorCode::InvalidArgument, "链接无效"));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| AppError::new(ErrorCode::InvalidArgument, "链接格式无效"))?;
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str().is_none() {
                return Err(AppError::new(ErrorCode::InvalidArgument, "链接缺少主机名"));
            }
            Ok(())
        }
        "mailto" => {
            if parsed.path().is_empty() {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "邮件链接缺少地址",
                ));
            }
            Ok(())
        }
        scheme => Err(AppError::new(
            ErrorCode::InvalidArgument,
            format!("不允许打开该协议：{scheme}"),
        )),
    }
}

fn has_uri_scheme(value: &str) -> bool {
    let Some((prefix, _)) = value.split_once(':') else {
        return false;
    };
    let bytes = prefix.as_bytes();
    let valid = !bytes.is_empty()
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'));
    valid
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, WorkspaceRoot) {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::create_dir_all(dir.path().join("assets").join("images")).expect("创建附件目录");
        fs::write(dir.path().join("Inbox").join("note.md"), "# note").expect("写入笔记");
        fs::write(
            dir.path().join("assets").join("images").join("demo.png"),
            b"png",
        )
        .expect("写入图片");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        (dir, root)
    }

    fn external_attachment_document(parent: &Path) -> ExternalDoc {
        let note = parent.join("外部笔记.md");
        fs::write(&note, "# 文档").unwrap();
        ExternalDoc {
            path: note.canonicalize().unwrap(),
            window_label: "external-test".into(),
            parent_identity: Some(directory_identity(parent).unwrap()),
            linked: false,
            pending_anchor: None,
        }
    }

    #[test]
    fn external_attachment_picker_round_trips_original_relative_name_without_writing() {
        let folder = tempfile::tempdir().unwrap();
        let docs = folder.path().join("文档");
        fs::create_dir_all(docs.join("资料")).unwrap();
        let selected = docs.join("资料/报告 (1) #100%2F.PDF");
        fs::write(&selected, b"synthetic PDF").unwrap();
        let source = external_attachment_document(&docs);
        let (href, label) = picked_external_attachment(&source, &selected).unwrap();
        assert_eq!(
            href,
            "%E8%B5%84%E6%96%99/%E6%8A%A5%E5%91%8A%20%281%29%20%23100%252F.PDF"
        );
        assert_eq!(label, "报告 (1) #100%2F.PDF");

        let value = prepare_external_attachment_link(&source, &format!("./{href}")).unwrap();
        assert_eq!(value.path, selected.canonicalize().unwrap());
        assert_eq!(fs::read(&value.path).unwrap(), b"synthetic PDF");
        #[cfg(windows)]
        assert_eq!(
            fs::OpenOptions::new()
                .write(true)
                .open(&value.path)
                .unwrap_err()
                .raw_os_error(),
            Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32),
        );
        assert_eq!(fs::read_dir(docs.join("资料")).unwrap().count(), 1);
        assert!(!docs.join("assets").exists());
        assert_eq!(fs::read_to_string(&source.path).unwrap(), "# 文档");
    }

    #[test]
    fn external_attachment_routes_refuse_ancestors_and_malformed_or_private_paths() {
        let folder = tempfile::tempdir().unwrap();
        let docs = folder.path().join("docs");
        fs::create_dir_all(docs.join(".private")).unwrap();
        fs::create_dir_all(docs.join("cache")).unwrap();
        fs::write(folder.path().join("outer.txt"), b"outside").unwrap();
        fs::write(docs.join("hello.txt"), b"inside").unwrap();
        fs::write(docs.join(".private/inner.txt"), b"private").unwrap();
        fs::write(docs.join("cache/inner.txt"), b"private").unwrap();
        let source = external_attachment_document(&docs);

        for href in [
            "../outer.txt",
            "%2e%2e/outer.txt",
            "./../outer.txt",
            "cache/inner.txt",
            "%2Eprivate/inner.txt",
            "././hello.txt",
            ".%2Fhello.txt",
            "zz%2f..%2Fhello.txt",
            "foo%5Chello.txt",
            "hello.txt:other",
            "/hello.txt",
            "C:hello.txt",
            "C:/hello.txt",
            "//server/share/hello.txt",
            r"\\server\share\hello.txt",
            "file:///hello.txt",
            "https://example.invalid/hello.txt",
            "hello.txt#",
            "hello.txt?x=1",
            "hello%.txt",
            "hello%zz.txt",
            "hello%ff.txt",
            "hello%00.txt",
            "hello%7f.txt",
            "\thello.txt",
            "CON.txt",
            "missing.txt",
            "outside.svg",
            "external.url",
            "外部笔记.md",
        ] {
            assert!(
                prepare_external_attachment_link(&source, href).is_err(),
                "{href}"
            );
        }
        assert!(picked_external_attachment(&source, &folder.path().join("outer.txt")).is_err());
        assert!(picked_external_attachment(&source, &docs.join(".private/inner.txt")).is_err());
        assert!(picked_external_attachment(&source, &docs.join("cache/../hello.txt")).is_err());
        assert!(prepare_external_attachment_link(&source, "hello.txt").is_ok());
    }

    #[test]
    fn external_attachment_routes_do_not_rebind_a_replaced_document_directory() {
        let folder = tempfile::tempdir().unwrap();
        let docs = folder.path().join("docs");
        fs::create_dir(&docs).unwrap();
        let path = docs.join("本地.txt");
        fs::write(&path, "原附件").unwrap();
        let original = external_attachment_document(&docs);
        assert!(picked_external_attachment(&original, &path).is_ok());

        fs::rename(&docs, folder.path().join("previous")).unwrap();
        fs::create_dir(&docs).unwrap();
        fs::write(&path, "替换附件").unwrap();
        let _replacement = external_attachment_document(&docs);
        assert!(prepare_external_attachment_link(&original, "本地.txt").is_err());
        assert!(picked_external_attachment(&original, &path).is_err());
    }

    #[test]
    fn external_attachment_routes_refuse_in_tree_junctions() {
        let folder = tempfile::tempdir().unwrap();
        let actual = folder.path().join("actual");
        let alias = folder.path().join("alias");
        fs::create_dir(&actual).unwrap();
        fs::write(actual.join("demo.txt"), b"same tree").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&actual, &alias).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            assert!(std::process::Command::new("cmd.exe").args(["/D", "/V:OFF", "/C"])
                .raw_arg(r#"mklink /J "%QN_EXTERNAL_ATTACHMENT_ALIAS%" "%QN_EXTERNAL_ATTACHMENT_ACTUAL%""#)
                .env("QN_EXTERNAL_ATTACHMENT_ALIAS", display_path(&alias))
                .env("QN_EXTERNAL_ATTACHMENT_ACTUAL", display_path(&actual))
                .output().unwrap().status.success());
        }
        let document = external_attachment_document(folder.path());
        assert!(wiki_link(&fs::symlink_metadata(&alias).unwrap()));
        assert!(prepare_external_attachment_link(&document, "actual/demo.txt").is_ok());
        assert!(prepare_external_attachment_link(&document, "alias/demo.txt").is_err());
        assert!(picked_external_attachment(&document, &alias.join("demo.txt")).is_err());
        #[cfg(windows)]
        fs::remove_dir(alias).unwrap();
    }

    #[test]
    fn prepares_existing_attachment_with_decoded_workspace_path() {
        let (dir, root) = setup();
        let relative = "assets/资料 #1.PDF";
        let expected = dir.path().join(relative);
        fs::write(&expected, b"synthetic attachment").unwrap();
        let attachment = prepare_workspace_attachment(&root, "Inbox/note.md", relative).unwrap();
        assert_eq!(attachment.path, expected.canonicalize().unwrap());
        assert_eq!(fs::read(&attachment.path).unwrap(), b"synthetic attachment");
    }

    #[test]
    fn picker_leaves_filename_decoded_and_uses_the_source_note_directory() {
        let (dir, root) = setup();
        let relative = "assets/资料 #1%23.PDF";
        let selected = dir.path().join(relative);
        fs::write(&selected, b"synthetic attachment").unwrap();
        assert_eq!(
            workspace_attachment_source_directory(&root, "Inbox/note.md").unwrap(),
            dir.path().join("Inbox").canonicalize().unwrap()
        );
        assert!(workspace_attachment_source_directory(&root, "Inbox/missing.md").is_err());
        for path in [&selected, &selected.canonicalize().unwrap()] {
            assert_eq!(
                picked_workspace_attachment(&root, "Inbox/note.md", path).unwrap(),
                relative
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn picker_accepts_windows_case_variants_of_the_same_file() {
        let (dir, root) = setup();
        let selected = dir
            .path()
            .join("assets/images/demo.png")
            .to_str()
            .unwrap()
            .to_ascii_uppercase();
        assert_eq!(
            picked_workspace_attachment(&root, "Inbox/note.md", Path::new(&selected)).unwrap(),
            "assets/images/demo.png"
        );
    }

    #[test]
    fn picker_rejects_outside_and_nonordinary_paths() {
        let (dir, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        let other = outside.path().join("other.pdf");
        fs::write(&other, b"outside").unwrap();
        assert_eq!(
            picked_workspace_attachment(&root, "Inbox/note.md", &other)
                .unwrap_err()
                .code,
            ErrorCode::PathOutsideWorkspace
        );

        fs::create_dir(dir.path().join(".quicknote")).unwrap();
        fs::write(dir.path().join(".quicknote/private.pdf"), b"private").unwrap();
        fs::write(dir.path().join("assets/test.exe"), b"unapproved extension").unwrap();
        fs::hard_link(
            dir.path().join("assets/images/demo.png"),
            dir.path().join("assets/alias.png"),
        )
        .unwrap();
        for path in [
            dir.path().to_path_buf(),
            dir.path().join("assets/../assets/images/demo.png"),
            dir.path().join("assets/images/not-found.png"),
            dir.path().join(".quicknote/private.pdf"),
            dir.path().join("assets/test.exe"),
            dir.path().join("assets/alias.png"),
            PathBuf::from("assets/images/demo.png"),
        ] {
            assert!(
                picked_workspace_attachment(&root, "Inbox/note.md", &path).is_err(),
                "picker accepted {path:?}"
            );
        }
    }

    #[test]
    fn attachment_requires_existing_source_and_regular_target() {
        let (dir, root) = setup();
        fs::create_dir(dir.path().join("assets/folder.pdf")).unwrap();
        fs::create_dir(dir.path().join("Inbox/folder.md")).unwrap();
        for (source, target) in [
            ("Inbox/missing.md", "assets/images/demo.png"),
            ("Inbox/folder.md", "assets/images/demo.png"),
            ("assets/images/demo.png", "assets/images/demo.png"),
            ("Inbox/note.md", "assets/missing.png"),
            ("Inbox/note.md", "assets/folder.pdf"),
        ] {
            assert!(prepare_workspace_attachment(&root, source, target).is_err());
        }
    }

    #[test]
    fn attachment_rejects_path_aliases_private_parts_and_unsafe_extensions() {
        let (dir, root) = setup();
        for private in [".quicknote", ".git", ".quicknote-wiki", "cache"] {
            fs::create_dir(dir.path().join(private)).unwrap();
            fs::write(dir.path().join(private).join("report.pdf"), b"private").unwrap();
            assert!(prepare_workspace_attachment(
                &root,
                "Inbox/note.md",
                &format!("{private}/report.pdf")
            )
            .is_err());
        }
        for path in [
            "../demo.pdf",
            "assets/../demo.pdf",
            "assets//demo.pdf",
            "C:/notes/demo.pdf",
            r"\\server\share\demo.pdf",
            "assets/con.pdf",
            "assets/demo.pdf:other",
            "assets/demo.pdf ",
            "assets/demo.pdf.",
        ] {
            assert!(prepare_workspace_attachment(&root, "Inbox/note.md", path).is_err());
        }
        for suffix in [
            "exe", "cmd", "lnk", "url", "html", "svg", "docm", "xlsm", "pptm",
        ] {
            let path = format!("assets/report.{suffix}");
            fs::write(dir.path().join(&path), b"unapproved extension").unwrap();
            assert_eq!(
                prepare_workspace_attachment(&root, "Inbox/note.md", &path)
                    .unwrap_err()
                    .code,
                ErrorCode::UnsupportedFileType
            );
        }
    }

    #[test]
    fn attachment_rejects_another_name_for_the_same_file_object() {
        let (dir, root) = setup();
        fs::hard_link(
            dir.path().join("assets/images/demo.png"),
            dir.path().join("assets/alias.png"),
        )
        .unwrap();
        assert!(prepare_workspace_attachment(&root, "Inbox/note.md", "assets/alias.png").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn attachment_rejects_a_windows_executable_renamed_as_pdf() {
        let (dir, root) = setup();
        let disguised = dir.path().join("assets/report.pdf");
        fs::copy(std::env::current_exe().unwrap(), &disguised).unwrap();
        assert_eq!(
            prepare_workspace_attachment(&root, "Inbox/note.md", "assets/report.pdf")
                .unwrap_err()
                .code,
            ErrorCode::UnsupportedFileType
        );
        let external = external_attachment_document(dir.path());
        assert_eq!(
            prepare_external_attachment_link(&external, "assets/report.pdf")
                .unwrap_err()
                .code,
            ErrorCode::UnsupportedFileType
        );
        assert_eq!(
            picked_external_attachment(&external, &disguised)
                .unwrap_err()
                .code,
            ErrorCode::UnsupportedFileType
        );
    }

    #[cfg(windows)]
    #[test]
    fn attachment_guard_allows_reading_but_blocks_changes_until_handoff() {
        let (dir, root) = setup();
        let attachment =
            prepare_workspace_attachment(&root, "Inbox/note.md", "assets/images/demo.png").unwrap();
        assert_eq!(fs::read(&attachment.path).unwrap(), b"png");
        let writer = fs::OpenOptions::new().write(true).open(&attachment.path);
        assert_eq!(
            writer.unwrap_err().raw_os_error(),
            Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32)
        );
        assert!(fs::rename(
            dir.path().join("assets/images"),
            dir.path().join("assets/renamed")
        )
        .is_err());
        drop(attachment);
        let target = dir.path().join("assets/images/demo.png");
        let _writer = fs::OpenOptions::new().write(true).open(target).unwrap();
        assert_eq!(
            prepare_workspace_attachment(&root, "Inbox/note.md", "assets/images/demo.png")
                .unwrap_err()
                .code,
            ErrorCode::IoError
        );
    }

    #[test]
    fn resolves_parent_relative_asset_inside_workspace() {
        let (_dir, root) = setup();
        let resolved = resolve_asset(&root, "Inbox/note.md", "../assets/images/demo.png")
            .expect("允许工作区内父级相对路径");
        assert!(resolved.ends_with("demo.png"));
    }

    /// F07：Markdown 目标中的百分号编码必须先解码，再解析真实附件。
    #[test]
    fn resolves_percent_encoded_asset_names() {
        let (dir, root) = setup();
        fs::write(
            dir.path()
                .join("assets")
                .join("images")
                .join("demo space.png"),
            b"png",
        )
        .expect("写入带空格图片");
        let resolved = resolve_asset(&root, "Inbox/note.md", "../assets/images/demo%20space.png")
            .expect("百分号编码路径必须可解析");
        assert!(resolved.ends_with("demo space.png"));
        // 编码后的越界路径同样必须拒绝。
        assert_eq!(
            resolve_asset(&root, "Inbox/note.md", "..%2F..%2Foutside.png")
                .expect_err("编码越界必须拒绝")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn reads_scoped_wiki_assets_and_blocks_private_paths() {
        let (dir, root) = setup();
        let wiki = dir.path().join("Inbox/.quicknote-wiki");
        let sibling = dir.path().join("Other/.quicknote-wiki");
        fs::create_dir_all(wiki.join("topics")).expect("Wiki 文档目录");
        fs::create_dir_all(wiki.join("metadata")).expect("Wiki 私有目录");
        fs::create_dir_all(&sibling).expect("另一个 Wiki 目录");
        fs::write(wiki.join("topics/page.md"), "# Wiki").expect("Wiki 文档");
        fs::write(wiki.join("metadata/page.md"), "# Metadata").expect("Wiki 私有文件");
        fs::write(wiki.join("metadata/demo.png"), b"private").expect("Wiki 私有图片");
        fs::write(sibling.join("demo.png"), b"other Wiki").expect("另一个 Wiki 图片");
        fs::write(dir.path().join("assets/images/中文 demo.png"), b"image").expect("工作区内图片");
        let request = |note: &str, src: &str| AssetRequest {
            note: note.to_owned(),
            src: src.to_owned(),
            workspace_id: None,
        };
        let page = "Inbox/.quicknote-wiki/topics/page.md";
        let image = "../../../assets/images/%E4%B8%AD%E6%96%87%20demo.png";
        let (path, bytes) = read_asset(&root, &request(page, image)).expect("Wiki 图片可读");
        assert!(path.ends_with("中文 demo.png"));
        assert_eq!(bytes, b"image");
        for src in [
            "../metadata/demo.png",
            "../../../Other/.quicknote-wiki/demo.png",
            "../../../.git/demo.png",
            "..%2F..%2F..%2F..%2Foutside.png",
            "https://example.invalid/demo.png",
        ] {
            assert!(read_asset(&root, &request(page, src)).is_err(), "{src}");
        }
        assert!(read_asset(
            &root,
            &request("Inbox/.quicknote-wiki/metadata/page.md", image)
        )
        .is_err());

        fs::hard_link(
            dir.path().join("assets/images/中文 demo.png"),
            dir.path().join("assets/images/alias.png"),
        )
        .expect("同卷图片硬链接");
        assert!(read_asset(&root, &request(page, image)).is_err());
        fs::hard_link(wiki.join("topics/page.md"), wiki.join("topics/copy.md"))
            .expect("同卷文档硬链接");
        assert!(read_asset(&root, &request(page, "../../../assets/images/demo.png")).is_err());
    }

    #[test]
    fn rejects_absolute_url_and_outside_paths() {
        let (_dir, root) = setup();
        for src in [
            "C:/Windows/win.ini",
            "/etc/passwd",
            "https://example.com/a.png",
            "assets\\images\\demo.png",
            "../../outside.png",
        ] {
            assert!(
                resolve_asset(&root, "Inbox/note.md", src).is_err(),
                "{src} 必须被拒绝"
            );
        }
    }

    #[test]
    fn rejects_missing_note_and_asset() {
        let (_dir, root) = setup();
        assert_eq!(
            resolve_asset(&root, "Inbox/missing.md", "assets/images/demo.png")
                .expect_err("笔记不存在")
                .code,
            ErrorCode::NoteNotFound
        );
        assert_eq!(
            resolve_asset(&root, "Inbox/note.md", "../assets/images/missing.png")
                .expect_err("图片不存在")
                .code,
            ErrorCode::AssetNotFound
        );
        assert_eq!(
            resolve_asset(&root, "Inbox/note.md", "../../outside.png")
                .expect_err("越界路径即使不存在也必须拒绝")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn rejects_unsupported_image_extension() {
        let (_dir, root) = setup();
        assert_eq!(
            resolve_asset(&root, "Inbox/note.md", "../assets/images/demo.exe")
                .expect_err("非法扩展名")
                .code,
            ErrorCode::UnsupportedFileType
        );
    }

    #[test]
    fn parses_asset_query() {
        let request = parse_asset_query(Some(
            "note=Inbox%2Fnote.md&src=..%2Fassets%2Fimages%2Fdemo.png",
        ))
        .expect("解析查询");
        assert_eq!(request.note, "Inbox/note.md");
        assert_eq!(request.src, "../assets/images/demo.png");
        assert!(parse_asset_query(Some("note=Inbox%2Fnote.md")).is_err());
    }

    #[test]
    fn protocol_query_decodes_external_fields_once_and_keeps_workspace_form() {
        assert_eq!(
            parse_asset_protocol_query(Some(
                "src=.%2Fassets%2F%E5%9B%BE%2520%2523.png&doc=session-a"
            ))
            .unwrap(),
            AssetQuery::External {
                document_id: "session-a".into(),
                src: "./assets/图%20%23.png".into(),
            }
        );
        let workspace = Some("note=.quicknote-wiki%2Fguide.md&src=../assets%2Fdraw.svg&ws=wk");
        assert_eq!(
            parse_asset_protocol_query(workspace).unwrap(),
            AssetQuery::Workspace(parse_asset_query(workspace).unwrap())
        );
    }

    #[test]
    fn protocol_query_rejects_mixed_duplicate_and_malformed_external_fields() {
        for query in [
            "doc=a&note=note.md&src=image.png",
            "doc=a&src=image.png&ws=one",
            "doc=a&src=image.png&extra=1",
            "doc=a&doc=b&src=image.png",
            "doc=a&src=image.png&src=other.png",
            "doc=a&src=image.png&",
            "src=image.png&doc",
            "doc=a",
            "doc=&src=image.png",
            "doc=a&src=%20",
            "doc=%00&src=image.png",
            "doc=%FF&src=image.png",
            "doc=a&src=bad%G0.png",
            "doc=a&src=bad%.png",
        ] {
            assert!(parse_asset_protocol_query(Some(query)).is_err(), "{query}");
        }
    }

    #[test]
    fn validates_external_urls() {
        assert!(validate_external_url("https://example.com/a").is_ok());
        assert!(validate_external_url("http://example.com").is_ok());
        assert!(validate_external_url("mailto:test@example.com").is_ok());
        for url in [
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "not a url",
            "https://",
        ] {
            assert!(validate_external_url(url).is_err(), "{url} 必须被拒绝");
        }
    }

    #[test]
    fn maps_image_mime_types() {
        assert_eq!(mime_for(Path::new("a.PNG")), "image/png");
        assert_eq!(mime_for(Path::new("a.jpeg")), "image/jpeg");
        assert_eq!(mime_for(Path::new("a.webp")), "image/webp");
        assert_eq!(mime_for(Path::new("a.svg")), "image/svg+xml");
        assert_eq!(mime_for(Path::new("a.txt")), "application/octet-stream");
    }
}

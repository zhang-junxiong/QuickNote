use std::collections::BTreeMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::notes::revision_of;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{validate_relative, WorkspaceRoot};

pub const WIKI_DIR: &str = ".quicknote-wiki";
pub const MANIFEST_PATH: &str = "metadata/manifest.json";
pub const MAX_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScopeRules {
    pub recursive: bool,
    pub exclusions: Vec<String>,
}

impl Default for ScopeRules {
    fn default() -> Self {
        Self {
            recursive: true,
            exclusions: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WikiConfig {
    pub wiki_id: String,
    pub source_root_relative: String,
    pub scope_rules: ScopeRules,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub kind: String,
    pub relative_path: String,
    pub source_revision: String,
    pub anchor: Option<String>,
    pub child_wiki_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceEntry {
    pub reference: SourceRef,
    pub title: String,
}

#[derive(Clone, Debug)]
pub struct WikiScan {
    pub sources: Vec<SourceEntry>,
    pub source_set_revision: String,
    pub scope_revision: String,
    pub local_revision: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftDocument {
    pub relative_path: String,
    pub content: String,
    pub sources: Vec<SourceRef>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiManifest {
    pub schema_version: u32,
    pub wiki_id: String,
    pub source_root_relative: String,
    pub scope_rules: ScopeRules,
    pub scope_revision: String,
    pub documents: Vec<WikiDocument>,
    pub release_revision: String,
    pub source_set_revision: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiDocument {
    pub document_id: String,
    pub relative_path: String,
    pub published_revision: String,
    pub generated_base_revision: Option<String>,
    pub sources: Vec<SourceRef>,
    pub last_release_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiRelease {
    pub release_id: String,
    pub parent_release_id: Option<String>,
    pub target_revisions: BTreeMap<String, String>,
    pub source_set_revision: String,
    pub published_at: String,
    pub snapshot_refs: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewBatch {
    pub batch_id: String,
    pub source_root_relative: String,
    pub review_revision: String,
    pub entries: Vec<ReviewEntry>,
    pub operation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewEntry {
    pub relative_path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub conflict: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDecision {
    pub relative_path: String,
    pub action: String,
    pub content: Option<String>,
}

pub fn wiki_relative(source_root: &str, inside: &str) -> String {
    [source_root, WIKI_DIR, inside]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn wiki_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.is_symlink()
    }
}

/// A source reference uses only complete, portable, non-aliased path components.
pub fn check_relative(relative: &str) -> Result<(), AppError> {
    validate_relative(relative)?;
    if relative.split('/').any(|part| {
        part.is_empty()
            || matches!(part, "." | "..")
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|ch| ch.is_control() || ":<>\"|?*".contains(ch))
    }) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "Wiki 路径不是规范相对路径",
        ));
    }
    Ok(())
}

pub fn checked_path(
    root: &WorkspaceRoot,
    relative: &str,
    allow_missing: bool,
) -> Result<PathBuf, AppError> {
    let mut path = root.path().to_path_buf();
    if relative.is_empty() {
        return Ok(path);
    }
    check_relative(relative)?;
    for part in relative.split('/') {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if wiki_link(&metadata) => {
                return Err(AppError::new(
                    ErrorCode::InvalidPath,
                    "Wiki 不读取链接或重解析路径",
                ));
            }
            Ok(_) => {
                let resolved = path.canonicalize()?;
                if !resolved.starts_with(root.path()) {
                    return Err(AppError::new(
                        ErrorCode::PathOutsideWorkspace,
                        "Wiki 路径超出工作区",
                    ));
                }
                path = resolved;
            }
            Err(error) if allow_missing && error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(path)
}

#[cfg(windows)]
fn verify_file(file: &File, path: &Path, label: &str) -> Result<(), AppError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
        FILE_NAME_NORMALIZED,
    };

    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut target = vec![0u16; 32_768];
    // Both Win32 calls use the open file handle and writable buffers of the declared size.
    let length = unsafe {
        if GetFileInformationByHandle(file.as_raw_handle(), &mut info) == 0 {
            return Err(io::Error::last_os_error().into());
        }
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            target.as_mut_ptr(),
            target.len() as u32,
            FILE_NAME_NORMALIZED,
        ) as usize
    };
    if length == 0 || length >= target.len() {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("无法核对 {label} 文件真实路径"),
        ));
    }
    let actual = String::from_utf16_lossy(&target[..length]);
    let friendly = crate::filesystem::paths::display_path;
    if info.nNumberOfLinks != 1
        || friendly(Path::new(&actual)).to_lowercase() != friendly(path).to_lowercase()
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("{label} 文件路径身份已变化或含硬链接"),
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn verify_file(file: &File, path: &Path, label: &str) -> Result<(), AppError> {
    use std::os::unix::fs::MetadataExt;
    let open = file.metadata()?;
    let current = fs::symlink_metadata(path)?;
    if open.nlink() != 1
        || open.dev() != current.dev()
        || open.ino() != current.ino()
        || path.canonicalize()? != path
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("{label} 文件路径身份已变化或含硬链接"),
        ));
    }
    Ok(())
}

pub fn open_limited(path: &Path) -> Result<File, AppError> {
    open_bounded_regular_file(path, MAX_DOCUMENT_BYTES, "Wiki")
}

pub(crate) fn open_bounded_regular_file(
    path: &Path,
    max_bytes: usize,
    label: &str,
) -> Result<File, AppError> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    verify_bounded_regular_file(&file, path, max_bytes, label)?;
    Ok(file)
}

pub(crate) fn verify_bounded_regular_file(
    file: &File,
    path: &Path,
    max_bytes: usize,
    label: &str,
) -> Result<(), AppError> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || wiki_link(&metadata) || metadata.len() > max_bytes as u64 {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("{label} 文件类型无效或超出读取上限"),
        ));
    }
    verify_file(file, path, label)
}

pub fn read_limited_file(file: File) -> Result<Vec<u8>, AppError> {
    let mut bytes = Vec::new();
    file.take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::invalid_argument("Wiki 文件超出读取上限"));
    }
    Ok(bytes)
}

pub fn read_limited(path: &Path) -> Result<Vec<u8>, AppError> {
    read_limited_file(open_limited(path)?)
}

pub fn source_note_path(root: &WorkspaceRoot, relative: &str) -> Result<PathBuf, AppError> {
    if !super::notes::is_markdown(relative) || relative.split('/').any(|part| part.starts_with('.'))
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "Wiki 来源须为工作区内的普通 Markdown",
        ));
    }
    checked_path(root, relative, false)
}

pub fn portable_revision(bytes: &[u8]) -> String {
    let revision = match std::str::from_utf8(bytes) {
        Ok(text) => revision_of(
            text.strip_prefix('\u{feff}')
                .unwrap_or(text)
                .replace("\r\n", "\n")
                .as_bytes(),
        ),
        Err(_) => revision_of(bytes),
    };
    format!("wiki-v1:{revision}")
}

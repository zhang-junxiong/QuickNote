use std::path::{Component, Path, PathBuf};

use crate::domain::error::{AppError, ErrorCode};

/// 规范化后的笔记根目录。所有相对路径解析都必须经过该类型。
#[derive(Debug, Clone)]
pub struct WorkspaceRoot {
    root: PathBuf,
}

impl WorkspaceRoot {
    pub fn new(root: &Path) -> Result<Self, AppError> {
        if !root.is_absolute() {
            return Err(AppError::invalid_argument("笔记根目录必须使用绝对路径"));
        }
        let canonical = root.canonicalize().map_err(|error| {
            AppError::new(ErrorCode::WorkspaceNotFound, "笔记根目录不存在或无法访问")
                .with_details(error.to_string())
        })?;
        if !canonical.is_dir() {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "笔记根目录不是文件夹",
            ));
        }
        Ok(Self { root: canonical })
    }

    pub fn path(&self) -> &Path {
        &self.root
    }

    pub(crate) fn join_checked(&self, relative: &str) -> Result<PathBuf, AppError> {
        validate_relative(relative)?;
        Ok(self.root.join(relative))
    }

    /// 解析一个必须已经存在的路径，并验证规范化后仍位于根目录内。
    pub fn resolve_existing(&self, relative: &str) -> Result<PathBuf, AppError> {
        let joined = self.join_checked(relative)?;
        if !joined.exists() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("路径不存在：{relative}"),
            ));
        }
        let canonical = joined.canonicalize().map_err(|error| {
            AppError::new(ErrorCode::InvalidPath, "路径无法解析").with_details(error.to_string())
        })?;
        self.ensure_inside(&canonical)?;
        Ok(canonical)
    }

    /// 解析写入目标。父目录必须存在且位于根目录内。
    /// 使用真实父目录校验，防止链接/目录联接把写入引到库外。
    pub fn resolve_for_write(&self, relative: &str) -> Result<PathBuf, AppError> {
        let joined = self.join_checked(relative)?;
        let parent = joined
            .parent()
            .ok_or_else(|| AppError::invalid_argument("写入路径缺少父目录"))?;
        if !parent.exists() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("父目录不存在：{relative}"),
            ));
        }
        let canonical_parent = parent.canonicalize().map_err(|error| {
            AppError::new(ErrorCode::InvalidPath, "父目录无法解析").with_details(error.to_string())
        })?;
        self.ensure_inside(&canonical_parent)?;
        Ok(joined)
    }

    fn ensure_inside(&self, path: &Path) -> Result<(), AppError> {
        if path.starts_with(&self.root) {
            Ok(())
        } else {
            Err(AppError::new(
                ErrorCode::PathOutsideWorkspace,
                "路径逃逸出笔记根目录",
            ))
        }
    }
}

/// 相对路径校验：只允许向下的普通路径片段。
pub fn validate_relative(relative: &str) -> Result<(), AppError> {
    if relative.trim().is_empty() {
        return Err(AppError::new(ErrorCode::InvalidPath, "路径不能为空"));
    }
    if relative.contains('\0') {
        return Err(AppError::new(ErrorCode::InvalidPath, "路径包含非法字符"));
    }
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "禁止使用绝对路径",
        ));
    }
    if relative.contains('\\') {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "请使用 / 作为路径分隔符",
        ));
    }
    for component in path.components() {
        match component {
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                if is_windows_reserved(&name) {
                    return Err(AppError::new(
                        ErrorCode::InvalidPath,
                        format!("Windows 保留名称不可用：{name}"),
                    ));
                }
            }
            _ => {
                return Err(AppError::new(
                    ErrorCode::PathOutsideWorkspace,
                    "路径包含 ..、. 或盘符等非法片段",
                ));
            }
        }
    }
    Ok(())
}

fn is_windows_reserved(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim()
        .to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    base.strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

/// Windows canonicalize 会返回 `\\?\` 前缀；展示与配置存储使用友好形式。
pub fn display_path(path: &Path) -> String {
    let text = path.display().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    text
}

/// 真实目录身份：规范化路径 + 文件系统分配的目录标识。
/// 用于导入预览后确认目标目录没有被替换；调用方仍需先校验目录位于工作区内。
pub fn directory_identity(path: &Path) -> Result<String, AppError> {
    let canonical = path.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "目标目录不存在或无法访问")
            .with_details(error.to_string())
    })?;
    let identity = physical_directory_identity(&canonical).map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "无法验证导入目标目录的身份")
            .with_details(error.to_string())
    })?;
    Ok(format!("{}|{identity}", display_path(&canonical)))
}

#[cfg(windows)]
fn physical_directory_identity(path: &Path) -> std::io::Result<String> {
    use std::io;
    use std::os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED},
        Storage::FileSystem::{
            FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
            BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO,
            FILE_READ_ATTRIBUTES,
        },
    };

    let file = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "目标路径不是文件夹",
        ));
    }
    let created = metadata.creation_time();
    let mut info = FILE_ID_INFO::default();
    // SAFETY: File owns an open handle and info is a writable FILE_ID_INFO of the declared size.
    let queried = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&mut info as *mut FILE_ID_INFO).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if queried != 0 {
        let file_id = u128::from_le_bytes(info.FileId.Identifier);
        if file_id != 0 {
            return Ok(format!(
                "{:016x}:{file_id:032x}:{created}",
                info.VolumeSerialNumber
            ));
        }
    } else {
        let error = io::Error::last_os_error();
        if !matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(ERROR_INVALID_FUNCTION | ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED)
        ) {
            return Err(error);
        }
    }

    // 文件系统不支持 128 位标识时尝试旧接口；两个接口都无法返回标识时拒绝导入。
    let mut legacy = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: File owns the same open handle and legacy is a writable BY_HANDLE_FILE_INFORMATION.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut legacy) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let file_id = (u64::from(legacy.nFileIndexHigh) << 32) | u64::from(legacy.nFileIndexLow);
    if file_id == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "文件系统未提供目录标识",
        ));
    }
    Ok(format!(
        "{:08x}:{file_id:016x}:{created}",
        legacy.dwVolumeSerialNumber
    ))
}

#[cfg(not(windows))]
fn physical_directory_identity(path: &Path) -> std::io::Result<String> {
    use std::os::unix::fs::MetadataExt;

    let metadata = std::fs::metadata(path)?;
    if !metadata.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotADirectory,
            "目标路径不是文件夹",
        ));
    }
    Ok(format!(
        "{}:{}:{}",
        metadata.dev(),
        metadata.ino(),
        metadata.ctime()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn strips_extended_length_prefix_for_display() {
        assert_eq!(display_path(Path::new(r"\\?\C:\Notes")), r"C:\Notes");
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\server\share")),
            r"\\server\share"
        );
    }

    #[test]
    fn accepts_nested_relative_path() {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("notes")).expect("创建子目录");
        fs::write(dir.path().join("notes").join("a.md"), "hello").expect("写入文件");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let resolved = root.resolve_existing("notes/a.md").expect("解析笔记");
        assert!(resolved.starts_with(root.path()));
    }

    #[test]
    fn rejects_path_traversal() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let error = root
            .resolve_existing("../escape.md")
            .expect_err("路径穿越必须失败");
        assert_eq!(error.code, ErrorCode::PathOutsideWorkspace);
    }

    #[test]
    fn rejects_absolute_and_backslash_paths() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let absolute = dir.path().join("notes").join("a.md");
        assert_eq!(
            root.resolve_existing(&absolute.to_string_lossy())
                .expect_err("绝对路径必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
        assert_eq!(
            root.resolve_existing("notes\\a.md")
                .expect_err("反斜杠路径必须失败")
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn rejects_windows_reserved_names() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        assert_eq!(
            root.resolve_for_write("CON.md")
                .expect_err("保留名称必须失败")
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn write_target_requires_existing_parent() {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("notes")).expect("创建子目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        assert!(root.resolve_for_write("notes/new.md").is_ok());
        assert_eq!(
            root.resolve_for_write("missing/new.md")
                .expect_err("父目录不存在时必须失败")
                .code,
            ErrorCode::InvalidPath
        );
    }
}

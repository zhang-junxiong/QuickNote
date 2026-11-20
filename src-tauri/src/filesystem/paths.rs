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
    /// M2 的笔记写入与自动保存将使用该入口。
    #[allow(dead_code)]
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
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    if base.len() == 4
        && (base.starts_with("COM") || base.starts_with("LPT"))
        && base.as_bytes()[3].is_ascii_digit()
    {
        return true;
    }
    false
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

use std::path::{Component, Path, PathBuf};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{validate_relative, WorkspaceRoot};
use crate::services::notes::resolve_note;

const ALLOWED_IMAGE_EXTENSIONS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRequest {
    pub note: String,
    pub src: String,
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
pub fn resolve_asset(
    root: &WorkspaceRoot,
    note_relative_path: &str,
    src: &str,
) -> Result<PathBuf, AppError> {
    validate_relative(note_relative_path)?;
    if !note_relative_path.to_ascii_lowercase().ends_with(".md") {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            "图片必须从 Markdown 笔记中引用",
        ));
    }
    validate_image_reference(src)?;
    let note_path = resolve_note(root, note_relative_path)?;
    let note_dir = note_path
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, "笔记路径缺少父目录"))?;
    let note_dir_relative = note_relative_path
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("");
    if !lexically_inside_workspace(note_dir_relative, src) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "图片路径逃逸出工作区",
        ));
    }
    let candidate = note_dir.join(src);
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

pub fn parse_asset_query(query: Option<&str>) -> Result<AssetRequest, AppError> {
    let Some(query) = query else {
        return Err(AppError::new(ErrorCode::InvalidArgument, "缺少资源参数"));
    };
    let mut note: Option<String> = None;
    let mut src: Option<String> = None;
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
            _ => {}
        }
    }
    Ok(AssetRequest {
        note: note.ok_or_else(|| AppError::new(ErrorCode::InvalidArgument, "缺少笔记路径"))?,
        src: src.ok_or_else(|| AppError::new(ErrorCode::InvalidArgument, "缺少图片路径"))?,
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

    #[test]
    fn resolves_parent_relative_asset_inside_workspace() {
        let (_dir, root) = setup();
        let resolved = resolve_asset(&root, "Inbox/note.md", "../assets/images/demo.png")
            .expect("允许工作区内父级相对路径");
        assert!(resolved.ends_with("demo.png"));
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

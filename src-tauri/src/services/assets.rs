use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::domain::dto::AssetInfo;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::security::assets::{is_allowed_image_extension, mime_for};

const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;
const MAX_IMAGE_SIDE: u32 = 20_000;
static SEQUENCE: AtomicU32 = AtomicU32::new(0);

fn assets_dir(root: &WorkspaceRoot) -> PathBuf {
    root.path().join("assets").join("images")
}

fn asset_extension(path: &Path) -> Result<String, AppError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_allowed_image_extension(&extension) {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "只支持 png/jpg/jpeg/gif/webp/bmp/svg 图片",
        ));
    }
    Ok(extension)
}

fn next_file_name(extension: &str, dir: &Path) -> PathBuf {
    for _ in 0..100 {
        let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let name = format!(
            "image-{}-{}-{}.{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%6f"),
            std::process::id(),
            sequence,
            extension
        );
        let candidate = dir.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!(
        "image-{}-{}.{}",
        chrono::Local::now().timestamp_millis(),
        std::process::id(),
        extension
    ))
}

fn info_for(root: &WorkspaceRoot, path: &Path) -> Result<AssetInfo, AppError> {
    let relative = path
        .strip_prefix(root.path())
        .map_err(|_| AppError::new(ErrorCode::PathOutsideWorkspace, "附件不在工作区内"))?;
    let relative_path = relative.to_string_lossy().replace('\\', "/");
    let bytes = std::fs::metadata(path)?.len();
    let (width, height) = image::image_dimensions(path).unwrap_or((0, 0));
    Ok(AssetInfo {
        markdown: format!("![]({relative_path})"),
        relative_path,
        width,
        height,
        bytes,
    })
}

/// 将用户拖入/选择的图片复制到工作区 `assets/images/`。
/// 只复制用户显式提供的源文件，目标始终在工作区内且不会覆盖已有附件。
pub fn import_file(root: &WorkspaceRoot, source: &str) -> Result<AssetInfo, AppError> {
    let source_path = Path::new(source);
    if !source_path.is_file() {
        return Err(AppError::new(
            ErrorCode::AssetNotFound,
            "拖入的文件不存在或不是文件",
        ));
    }
    let extension = asset_extension(source_path)?;
    let source_size = std::fs::metadata(source_path)?.len();
    if source_size > MAX_ASSET_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "图片超过 50MB，已拒绝导入",
        ));
    }
    let dir = assets_dir(root);
    std::fs::create_dir_all(&dir)?;
    let target = next_file_name(&extension, &dir);
    let temp = dir.join(format!(
        ".quicknote-asset-{}-{}.tmp",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(error) = std::fs::copy(source_path, &temp) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::from(error));
    }
    let copied = std::fs::metadata(&temp)?.len();
    if copied != source_size {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::new(ErrorCode::IoError, "图片复制校验失败"));
    }
    if let Err(error) = std::fs::rename(&temp, &target) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::from(error));
    }
    log::info!("图片已导入工作区：{}", display_path(&target));
    info_for(root, &target)
}

/// 读取 Windows 剪贴板图片并保存为工作区 PNG。
pub fn save_clipboard_image(root: &WorkspaceRoot) -> Result<AssetInfo, AppError> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| {
        AppError::new(ErrorCode::ClipboardUnavailable, "无法访问剪贴板")
            .with_details(error.to_string())
    })?;
    let image = clipboard.get_image().map_err(|error| {
        let code = match error {
            arboard::Error::ContentNotAvailable => ErrorCode::ClipboardNoImage,
            _ => ErrorCode::ClipboardUnavailable,
        };
        AppError::new(code, "剪贴板中没有可用图片").with_details(error.to_string())
    })?;
    let width = image.width as u32;
    let height = image.height as u32;
    if width == 0 || height == 0 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "剪贴板图片尺寸无效或过大",
        ));
    }
    let expected = width as usize * height as usize * 4;
    if image.bytes.len() < expected {
        return Err(AppError::new(
            ErrorCode::ClipboardNoImage,
            "剪贴板图片数据不完整",
        ));
    }
    let buffer = image::RgbaImage::from_raw(width, height, image.bytes.to_vec())
        .ok_or_else(|| AppError::new(ErrorCode::ClipboardNoImage, "剪贴板图片数据无效"))?;

    let dir = assets_dir(root);
    std::fs::create_dir_all(&dir)?;
    let target = next_file_name("png", &dir);
    let temp = dir.join(format!(
        ".quicknote-clipboard-{}-{}.tmp",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(error) = buffer.save_with_format(&temp, image::ImageFormat::Png) {
        let _ = std::fs::remove_file(&temp);
        return Err(
            AppError::new(ErrorCode::IoError, "保存剪贴板图片失败").with_details(error.to_string())
        );
    }
    if let Err(error) = std::fs::rename(&temp, &target) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::from(error));
    }
    log::info!("剪贴板图片已保存：{}", display_path(&target));
    info_for(root, &target)
}

pub fn stat(root: &WorkspaceRoot, relative_path: &str) -> Result<AssetInfo, AppError> {
    let full = root.resolve_existing(relative_path)?;
    if !full.is_file() {
        return Err(AppError::new(ErrorCode::AssetNotFound, "附件不存在"));
    }
    if mime_for(&full) == "application/octet-stream" {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "不是受支持的图片",
        ));
    }
    info_for(root, &full)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn imports_image_and_never_overwrites() {
        let workspace = tempfile::tempdir().expect("工作区");
        let source_dir = tempfile::tempdir().expect("源目录");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");
        let source = source_dir.path().join("demo.png");
        fs::write(&source, minimal_png()).expect("写入源图片");

        let first = import_file(&root, source.to_str().expect("路径")).expect("第一次导入");
        let second = import_file(&root, source.to_str().expect("路径")).expect("第二次导入");
        assert_ne!(first.relative_path, second.relative_path);
        assert!(first.relative_path.starts_with("assets/images/"));
        assert!(workspace.path().join(&first.relative_path).is_file());
        assert_eq!(first.width, 1);
        assert_eq!(first.height, 1);
    }

    #[test]
    fn rejects_unsupported_and_missing_files() {
        let workspace = tempfile::tempdir().expect("工作区");
        let source_dir = tempfile::tempdir().expect("源目录");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");
        let text = source_dir.path().join("note.txt");
        fs::write(&text, "text").expect("写入文本");

        assert_eq!(
            import_file(&root, text.to_str().expect("路径"))
                .expect_err("文本文件必须被拒绝")
                .code,
            ErrorCode::UnsupportedFileType
        );
        assert_eq!(
            import_file(&root, "/missing/image.png")
                .expect_err("缺失文件必须被拒绝")
                .code,
            ErrorCode::AssetNotFound
        );
    }

    #[test]
    fn stats_existing_asset() {
        let workspace = tempfile::tempdir().expect("工作区");
        fs::create_dir_all(workspace.path().join("assets/images")).expect("创建目录");
        fs::write(workspace.path().join("assets/images/a.png"), minimal_png()).expect("写入图片");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");

        let info = stat(&root, "assets/images/a.png").expect("读取附件信息");
        assert_eq!(info.width, 1);
        assert_eq!(info.height, 1);
        assert!(info.markdown.contains("assets/images/a.png"));
    }

    fn minimal_png() -> Vec<u8> {
        // 1x1 透明 PNG
        vec![
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ]
    }
}

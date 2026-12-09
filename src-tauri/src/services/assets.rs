use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::ImageEncoder;
use sha2::{Digest, Sha256};

use crate::domain::dto::AssetInfo;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, display_path, WorkspaceRoot};
use crate::security::assets::{
    ensure_external_asset_parent, external_asset_parent, external_asset_root,
    guard_attachment_entry, guard_picked_external_image, is_allowed_image_extension, mime_for,
    read_raster, WorkspaceAttachment, MAX_IMAGE_BYTES,
};
use crate::state::ExternalDoc;

const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;
const MAX_IMAGE_SIDE: u32 = 20_000;
const MAX_CLIPBOARD_RGBA_BYTES: usize = 64 * 1024 * 1024;
static SEQUENCE: AtomicU32 = AtomicU32::new(0);

fn assets_dir(root: &WorkspaceRoot, create: bool) -> Result<PathBuf, AppError> {
    let mut parent = root.path().to_path_buf();
    for relative in ["assets", "assets/images"] {
        let path = root.join_checked(relative)?;
        if create {
            match std::fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        let canonical = root.resolve_existing(relative)?;
        let metadata = std::fs::symlink_metadata(&path)?;
        if is_link_or_reparse(&metadata) || !metadata.is_dir() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "图片附件目录必须是工作区内的真实文件夹",
            ));
        }
        parent = canonical;
    }
    Ok(parent)
}

#[cfg(windows)]
fn is_link_or_reparse(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link_or_reparse(metadata: &std::fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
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
    let dir = assets_dir(root, true)?;
    copy_image(root, &dir, Path::new(source), false).map(|(asset, _)| asset)
}

fn copy_image(
    root: &WorkspaceRoot,
    dir: &Path,
    source_path: &Path,
    record: bool,
) -> Result<(AssetInfo, Option<OwnedImage>), AppError> {
    if !source_path.is_file() {
        return Err(AppError::new(
            ErrorCode::AssetNotFound,
            "选择的图片不存在或不是文件",
        ));
    }
    let extension = asset_extension(source_path)?;
    let source = File::open(source_path)?;
    let source_size = source.metadata()?.len();
    if source_size > MAX_ASSET_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "图片超过 50MB，已拒绝导入",
        ));
    }
    let target = next_file_name(&extension, dir);
    let owned = persist_image_copy(
        dir,
        &target,
        source.take(MAX_ASSET_BYTES + 1),
        source_size,
        record,
        false,
    )?;
    log::info!("图片已导入工作区：{}", display_path(&target));
    Ok((info_for(root, &target)?, owned))
}

pub(crate) fn persist_image_copy(
    dir: &Path,
    target: &Path,
    mut source: impl Read,
    source_size: u64,
    record: bool,
    require_stamp: bool,
) -> Result<Option<OwnedImage>, AppError> {
    let mut temp = tempfile::Builder::new()
        .prefix(".quicknote-asset-")
        .tempfile_in(dir)?;
    let copied = std::io::copy(&mut source, temp.as_file_mut())?;
    if copied != source_size {
        return Err(AppError::new(ErrorCode::IoError, "图片复制校验失败"));
    }
    let owned = if record {
        image_stamp(temp.as_file_mut())?.map(|stamp| OwnedImage {
            name: target.file_name().unwrap_or_default().into(),
            stamp,
        })
    } else {
        None
    };
    if require_stamp && owned.is_none() {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "无法验证新图片的文件身份",
        ));
    }
    temp.persist_noclobber(target)
        .map_err(|failure| AppError::from(failure.error))?;
    Ok(owned)
}

#[derive(PartialEq, Eq)]
struct ImageStamp {
    file: (u64, u64),
    digest: [u8; 32],
}

pub(crate) struct OwnedImage {
    name: std::ffi::OsString,
    stamp: ImageStamp,
}

pub struct ImageImportBatch {
    pub assets: Vec<AssetInfo>,
    directory: String,
    owned: Vec<OwnedImage>,
}

impl OwnedImage {
    pub(crate) fn discard(self, directory: &Path) -> std::io::Result<()> {
        discard_image(&directory.join(self.name), &self.stamp)
    }
}

impl ImageImportBatch {
    pub fn discard(self, root: &WorkspaceRoot) -> Result<(), AppError> {
        let dir = assets_dir(root, false)?;
        self.discard_from(&dir, false)
    }

    fn discard_from(self, dir: &Path, strict: bool) -> Result<(), AppError> {
        if directory_identity(dir)? != self.directory {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "附件目录已变化，无法安全清理",
            ));
        }
        let mut failure = None;
        for image in self.owned {
            // Open and remove only the same physical file with the same bytes. In
            // particular, never delete a replacement created at the same path.
            if let Err(error) = discard_image(&dir.join(image.name), &image.stamp) {
                if strict {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        failure.get_or_insert_with(|| {
                            AppError::new(ErrorCode::IoError, "部分新导入图片无法安全清理")
                                .with_details(error.to_string())
                        });
                    }
                } else {
                    log::warn!("清理未完成的图片导入失败：{error}");
                }
            }
        }
        failure.map_or(Ok(()), Err)
    }

    pub(crate) fn discard_external(self, document: &ExternalDoc) -> Result<(), AppError> {
        if self.owned.is_empty() {
            return Ok(());
        }
        let (root, _parent_guard) = external_asset_parent(document)?;
        let (dir, _destination_guards) = external_image_directory(&root, false)?;
        ensure_external_asset_parent(document, &root)?;
        self.discard_from(&dir, true)
    }
}

pub fn import_selected_files(
    root: &WorkspaceRoot,
    selections: &[PathBuf],
) -> Result<ImageImportBatch, AppError> {
    let dir = assets_dir(root, true)?;
    let mut batch = ImageImportBatch {
        assets: Vec::new(),
        directory: directory_identity(&dir)?,
        owned: Vec::new(),
    };
    for file in selections {
        match copy_image(root, &dir, file, true) {
            Ok((asset, receipt)) => {
                batch.assets.push(asset);
                batch.owned.extend(receipt);
            }
            Err(error) => {
                if let Err(cleanup) = batch.discard(root) {
                    log::warn!("清理未完成的图片导入失败：{cleanup}");
                }
                return Err(error);
            }
        }
    }
    Ok(batch)
}

fn external_image_directory(
    root: &WorkspaceRoot,
    create: bool,
) -> Result<(PathBuf, Vec<File>), AppError> {
    let mut parent = root.path().to_path_buf();
    let mut guards = Vec::new();
    for name in ["assets", "images"] {
        let path = parent.join(name);
        if create {
            match fs::create_dir(&path) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error.into()),
            }
        }
        guards.push(guard_attachment_entry(&path, true, true)?);
        let canonical = path.canonicalize()?;
        if canonical.parent() != Some(parent.as_path())
            || !canonical
                .file_name()
                .and_then(|part| part.to_str())
                .is_some_and(|name_on_disk| {
                    name_on_disk == name
                        || (cfg!(windows) && name_on_disk.eq_ignore_ascii_case(name))
                })
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "图片附件目录不是普通文件夹",
            ));
        }
        parent = canonical;
    }
    Ok((parent, guards))
}

struct ExternalImagePlan {
    source: WorkspaceAttachment,
    relative_path: Option<String>,
    extension: &'static str,
    width: u32,
    height: u32,
    bytes: u64,
}

impl ExternalImagePlan {
    fn asset(&self, relative_path: String) -> AssetInfo {
        external_asset_info(relative_path, self.width, self.height, self.bytes)
    }
}

fn external_asset_info(relative_path: String, width: u32, height: u32, bytes: u64) -> AssetInfo {
    const IMAGE_LINK_ESCAPES: &percent_encoding::AsciiSet = &percent_encoding::CONTROLS
        .add(b' ')
        .add(b'#')
        .add(b'%')
        .add(b'(')
        .add(b')')
        .add(b'[')
        .add(b']');
    let link = percent_encoding::utf8_percent_encode(&relative_path, IMAGE_LINK_ESCAPES);
    AssetInfo {
        markdown: format!("![]({link})"),
        relative_path,
        width,
        height,
        bytes,
    }
}

fn persist_external_raster(
    root: &WorkspaceRoot,
    dir: &Path,
    extension: &str,
    bytes: &[u8],
    expected_size: u64,
) -> Result<(String, OwnedImage), AppError> {
    let target = next_file_name(extension, dir);
    let relative = target
        .strip_prefix(root.path())
        .ok()
        .and_then(Path::to_str)
        .map(|path| path.replace('\\', "/"))
        .ok_or_else(|| AppError::internal("无法生成图片相对路径"))?;
    let receipt = persist_image_copy(dir, &target, bytes, expected_size, true, true)?
        .ok_or_else(|| AppError::internal("缺少新图片的文件身份"))?;
    Ok((relative, receipt))
}

pub(crate) fn import_external_selected_files(
    document: &ExternalDoc,
    selections: &[PathBuf],
) -> Result<ImageImportBatch, AppError> {
    let (root, _document_guards) = external_asset_root(document)?;
    let mut seen = HashSet::new();
    let mut plans = Vec::new();
    for selected in selections {
        let (source, relative_path) = guard_picked_external_image(&root, selected)?;
        if !seen.insert(source.path.clone()) {
            continue;
        }
        let raster = read_raster(source.bounded_file(MAX_IMAGE_BYTES, "图片")?)?;
        let (width, height) = image::ImageReader::new(Cursor::new(&raster.bytes))
            .with_guessed_format()?
            .into_dimensions()
            .ok()
            .filter(|(width, height)| *width > 0 && *height > 0)
            .ok_or_else(|| AppError::invalid_argument("无法读取所选图片的尺寸"))?;
        plans.push(ExternalImagePlan {
            source,
            relative_path,
            extension: raster.mime.strip_prefix("image/").unwrap_or("png"),
            width,
            height,
            bytes: raster.bytes.len() as u64,
        });
    }
    ensure_external_asset_parent(document, &root)?;
    let mut batch = ImageImportBatch {
        assets: Vec::new(),
        directory: String::new(),
        owned: Vec::new(),
    };
    if plans.iter().all(|plan| plan.relative_path.is_some()) {
        batch.assets = plans
            .iter()
            .filter_map(|plan| plan.relative_path.clone().map(|path| plan.asset(path)))
            .collect();
        return Ok(batch);
    }
    let (dir, _destination_guards) = external_image_directory(&root, true)?;
    batch.directory = directory_identity(&dir)?;
    let copied = (|| {
        for plan in plans {
            let relative = if let Some(path) = plan.relative_path.clone() {
                path
            } else {
                ensure_external_asset_parent(document, &root)?;
                let mut file = plan.source.bounded_file(MAX_IMAGE_BYTES, "图片")?;
                file.rewind()?;
                let raster = read_raster(file)?;
                let (relative, receipt) = persist_external_raster(
                    &root,
                    &dir,
                    plan.extension,
                    &raster.bytes,
                    plan.bytes,
                )?;
                batch.owned.push(receipt);
                relative
            };
            batch.assets.push(plan.asset(relative));
        }
        Ok::<(), AppError>(())
    })();
    if let Err(error) = copied {
        if let Err(cleanup) = batch.discard_from(&dir, true) {
            log::warn!("清理未完成的外部图片导入失败：{cleanup}");
        }
        return Err(error);
    }
    Ok(batch)
}

pub(crate) struct PreparedClipboardImage {
    width: u32,
    height: u32,
    png: Vec<u8>,
}

struct BoundedPng {
    bytes: Vec<u8>,
    limit: usize,
}

impl Write for BoundedPng {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > self.limit - self.bytes.len() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "PNG exceeds byte limit",
            ));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn prepare_clipboard_image(
    image: arboard::ImageData<'_>,
) -> Result<PreparedClipboardImage, AppError> {
    let size_error = || AppError::invalid_argument("剪贴板图片尺寸无效或过大");
    let width = u32::try_from(image.width).map_err(|_| size_error())?;
    let height = u32::try_from(image.height).map_err(|_| size_error())?;
    if width == 0 || height == 0 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE {
        return Err(size_error());
    }
    let expected = image
        .width
        .checked_mul(image.height)
        .and_then(|pixels| pixels.checked_mul(4))
        .filter(|size| *size <= MAX_CLIPBOARD_RGBA_BYTES)
        .ok_or_else(size_error)?;
    if image.bytes.len() != expected {
        return Err(AppError::new(
            ErrorCode::ClipboardNoImage,
            "剪贴板图片数据不完整",
        ));
    }
    let mut output = BoundedPng {
        bytes: Vec::new(),
        limit: MAX_IMAGE_BYTES,
    };
    image::codecs::png::PngEncoder::new(&mut output)
        .write_image(&image.bytes, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|error| match &error {
            image::ImageError::IoError(io) if io.kind() == std::io::ErrorKind::InvalidData => {
                AppError::invalid_argument("剪贴板图片超过 12 MiB")
            }
            _ => AppError::new(ErrorCode::IoError, "无法编码剪贴板图片")
                .with_details(error.to_string()),
        })?;
    Ok(PreparedClipboardImage {
        width,
        height,
        png: output.bytes,
    })
}

pub(crate) fn capture_external_clipboard_image() -> Result<PreparedClipboardImage, AppError> {
    prepare_clipboard_image(read_clipboard_image()?)
}

pub(crate) fn import_external_clipboard_image(
    document: &ExternalDoc,
    image: PreparedClipboardImage,
) -> Result<ImageImportBatch, AppError> {
    let (root, _document_guards) = external_asset_root(document)?;
    let (dir, _destination_guards) = external_image_directory(&root, true)?;
    let directory = directory_identity(&dir)?;
    ensure_external_asset_parent(document, &root)?;
    let size = image.png.len() as u64;
    let (relative, owned) = persist_external_raster(&root, &dir, "png", &image.png, size)?;
    Ok(ImageImportBatch {
        assets: vec![external_asset_info(
            relative,
            image.width,
            image.height,
            size,
        )],
        directory,
        owned: vec![owned],
    })
}

fn image_stamp(file: &mut File) -> std::io::Result<Option<ImageStamp>> {
    let Some(id) = file_id(file)? else {
        return Ok(None);
    };
    let mut digest = Sha256::new();
    file.rewind()?;
    let mut source = file.take(MAX_ASSET_BYTES + 1);
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let count = source.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok((source.limit() > 0).then(|| ImageStamp {
        file: id,
        digest: digest.finalize().into(),
    }))
}

#[cfg(windows)]
fn file_id(file: &File) -> std::io::Result<Option<(u64, u64)>> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info is the writable result buffer.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Ok((index != 0 && info.nNumberOfLinks == 1)
        .then_some((u64::from(info.dwVolumeSerialNumber), index)))
}

#[cfg(not(windows))]
fn file_id(file: &File) -> std::io::Result<Option<(u64, u64)>> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((metadata.nlink() == 1).then_some((metadata.dev(), metadata.ino())))
}

#[cfg(windows)]
fn discard_image(path: &Path, stamp: &ImageStamp) -> std::io::Result<()> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Foundation::GENERIC_READ;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };
    let mut file = std::fs::OpenOptions::new()
        .access_mode(GENERIC_READ | DELETE)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    if is_link_or_reparse(&file.metadata()?) || image_stamp(&mut file)?.as_ref() != Some(stamp) {
        return Ok(());
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: using the same exclusively checked handle and the expected info buffer.
    let removed = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if removed == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn discard_image(path: &Path, stamp: &ImageStamp) -> std::io::Result<()> {
    if is_link_or_reparse(&std::fs::symlink_metadata(path)?) {
        return Ok(());
    }
    let mut file = File::open(path)?;
    if image_stamp(&mut file)?.as_ref() == Some(stamp) {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

fn read_clipboard_image() -> Result<arboard::ImageData<'static>, AppError> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| {
        AppError::new(ErrorCode::ClipboardUnavailable, "无法访问剪贴板")
            .with_details(error.to_string())
    })?;
    clipboard.get_image().map_err(|error| {
        let code = match error {
            arboard::Error::ContentNotAvailable => ErrorCode::ClipboardNoImage,
            _ => ErrorCode::ClipboardUnavailable,
        };
        AppError::new(code, "剪贴板中没有可用图片").with_details(error.to_string())
    })
}

/// 读取 Windows 剪贴板图片并保存为工作区 PNG。
pub fn save_clipboard_image(root: &WorkspaceRoot) -> Result<AssetInfo, AppError> {
    let image = read_clipboard_image()?;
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

    let dir = assets_dir(root, true)?;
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

    fn external_note_fixture(parent: &Path) -> ExternalDoc {
        let note = parent.join("example.md");
        fs::write(&note, "# 示例").unwrap();
        ExternalDoc {
            path: note.canonicalize().unwrap(),
            window_label: "external-test".into(),
            parent_identity: Some(directory_identity(parent).unwrap()),
            linked: false,
            pending_anchor: None,
        }
    }

    fn clipboard_fixture() -> arboard::ImageData<'static> {
        arboard::ImageData {
            width: 2,
            height: 1,
            bytes: std::borrow::Cow::Borrowed(&[255, 5, 8, 128, 1, 3, 255, 255]),
        }
    }

    #[test]
    fn external_clipboard_png_limits_dimensions_raw_bytes_and_encoded_output() {
        let prepared = prepare_clipboard_image(clipboard_fixture()).unwrap();
        let actual = image::load_from_memory(&prepared.png).unwrap().into_rgba8();
        assert_eq!(actual.dimensions(), (2, 1));
        assert_eq!(actual.as_raw(), clipboard_fixture().bytes.as_ref());

        for (width, height) in [(0, 1), (1, 0), (usize::MAX, 3), (8192, 4096)] {
            let result = prepare_clipboard_image(arboard::ImageData {
                width,
                height,
                bytes: std::borrow::Cow::Borrowed(&[]),
            });
            assert_eq!(result.err().unwrap().code, ErrorCode::InvalidArgument);
        }
        let incomplete = prepare_clipboard_image(arboard::ImageData {
            bytes: std::borrow::Cow::Borrowed(&[1, 2, 3]),
            ..clipboard_fixture()
        });
        assert_eq!(incomplete.err().unwrap().code, ErrorCode::ClipboardNoImage);

        let mut capped = BoundedPng {
            bytes: Vec::new(),
            limit: 4,
        };
        capped.write_all(&[1, 2, 3, 4]).unwrap();
        assert_eq!(
            capped.write_all(&[5]).unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
        assert_eq!(capped.bytes, [1, 2, 3, 4]);
    }

    #[cfg(windows)]
    #[test]
    fn external_clipboard_only_writes_on_import_and_uses_the_owned_raster_receipt() {
        let folder = tempfile::tempdir().unwrap();
        let document = external_note_fixture(folder.path());
        let image = prepare_clipboard_image(clipboard_fixture()).unwrap();
        assert!(!folder.path().join("assets").exists());
        let png = image.png.clone();
        let batch = import_external_clipboard_image(&document, image).unwrap();
        assert_eq!(batch.assets.len(), 1);
        assert_eq!(batch.assets[0].width, 2);
        let relative = &batch.assets[0].relative_path;
        assert!(relative.starts_with("assets/images/") && relative.ends_with(".png"));
        let copy = folder.path().join(relative);
        assert_eq!(fs::read(&copy).unwrap(), png);
        let raster = crate::security::assets::read_external_raster(&document, relative).unwrap();
        assert_eq!((raster.mime, raster.bytes), ("image/png", png));
        let older = copy.parent().unwrap().join("prior.png");
        fs::write(&older, minimal_png()).unwrap();
        batch.discard_external(&document).unwrap();
        assert!(!copy.exists());
        assert_eq!(fs::read(older).unwrap(), minimal_png());
        assert_eq!(fs::read_to_string(&document.path).unwrap(), "# 示例");
    }

    #[test]
    fn external_picker_in_tree_references_are_encoded_and_never_create_directories() {
        let note = tempfile::tempdir().unwrap();
        fs::create_dir(note.path().join("photos")).unwrap();
        let local = note.path().join("photos/图 # [1].png");
        fs::write(&local, minimal_png()).unwrap();
        let document = external_note_fixture(note.path());
        let batch =
            import_external_selected_files(&document, &[local.clone(), local.clone()]).unwrap();
        assert_eq!(batch.assets.len(), 1);
        assert_eq!(batch.assets[0].relative_path, "photos/图 # [1].png");
        assert_eq!(
            batch.assets[0].markdown,
            "![](photos/%E5%9B%BE%20%23%20%5B1%5D.png)"
        );
        assert_eq!(batch.assets[0].width, 1);
        assert!(batch.owned.is_empty());
        batch.discard_external(&document).unwrap();
        assert_eq!(fs::read(local).unwrap(), minimal_png());
        assert!(!note.path().join("assets").exists());
    }

    #[cfg(windows)]
    #[test]
    fn external_picker_keeps_order_bytes_real_spelling_and_only_discards_its_copies() {
        let note = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir_all(note.path().join("Assets/Images")).unwrap();
        let existing = note.path().join("Assets/Images/existing.png");
        let local = note.path().join("local.png");
        let one = outside.path().join("one.jpg");
        let two = outside.path().join("two.png");
        fs::write(&local, minimal_png()).unwrap();
        fs::write(&one, minimal_png()).unwrap();
        fs::write(&existing, minimal_png()).unwrap();
        image::RgbImage::new(2, 3).save(&two).unwrap();
        let document = external_note_fixture(note.path());
        let batch = import_external_selected_files(
            &document,
            &[one.clone(), local.clone(), one.clone(), two.clone()],
        )
        .unwrap();
        assert_eq!(batch.assets.len(), 3);
        assert_eq!(batch.assets[1].relative_path, "local.png");
        assert_eq!(batch.owned.len(), 2);
        let copied = [&batch.assets[0], &batch.assets[2]].map(|entry| {
            assert!(entry.relative_path.starts_with("Assets/Images/"));
            assert!(entry.relative_path.ends_with(".png"));
            note.path().join(&entry.relative_path)
        });
        assert_eq!(fs::read(&copied[0]).unwrap(), fs::read(&one).unwrap());
        assert_eq!(fs::read(&copied[1]).unwrap(), fs::read(&two).unwrap());
        let changed = b"replacement bytes";
        fs::write(&copied[1], changed).unwrap();
        fs::remove_file(&document.path).unwrap();
        batch.discard_external(&document).unwrap();
        assert!(!copied[0].exists());
        assert_eq!(fs::read(&copied[1]).unwrap(), changed);
        assert_eq!(fs::read(existing).unwrap(), minimal_png());
        assert_eq!(fs::read(local).unwrap(), minimal_png());
        assert_eq!(fs::read(one).unwrap(), minimal_png());
        assert!(two.exists());
    }

    #[cfg(windows)]
    #[test]
    fn external_picker_reports_cleanup_io_errors_and_still_discards_other_owned_files() {
        let note = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let one = outside.path().join("one.png");
        let two = outside.path().join("two.png");
        fs::write(&one, minimal_png()).unwrap();
        fs::write(&two, minimal_png()).unwrap();
        let document = external_note_fixture(note.path());
        let batch = import_external_selected_files(&document, &[one, two]).unwrap();
        let locked = note.path().join(&batch.assets[0].relative_path);
        let other = note.path().join(&batch.assets[1].relative_path);
        let _guard = guard_attachment_entry(&locked, false, false).unwrap();
        assert_eq!(
            batch.discard_external(&document).unwrap_err().code,
            ErrorCode::IoError
        );
        assert_eq!(fs::read(locked).unwrap(), minimal_png());
        assert!(!other.exists());
    }

    #[test]
    fn external_picker_prevalidates_batch_before_writing_or_creating_attachments() {
        let note = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let valid = outside.path().join("valid.png");
        let invalid = outside.path().join("header.png");
        let svg = outside.path().join("image.svg");
        let oversized = outside.path().join("large.png");
        let private = note.path().join(".hidden/hidden.png");
        fs::create_dir(private.parent().unwrap()).unwrap();
        fs::write(&private, minimal_png()).unwrap();
        fs::write(&valid, minimal_png()).unwrap();
        fs::write(&invalid, &minimal_png()[..8]).unwrap();
        fs::write(&svg, "<svg></svg>").unwrap();
        File::create(&oversized)
            .unwrap()
            .set_len(MAX_IMAGE_BYTES as u64 + 1)
            .unwrap();
        let document = external_note_fixture(note.path());
        for rejected in [invalid, svg, oversized, private] {
            assert!(import_external_selected_files(&document, &[valid.clone(), rejected]).is_err());
            assert!(!note.path().join("assets").exists());
        }
    }

    #[test]
    fn external_picker_refuses_to_write_to_replaced_registered_parent() {
        let sandbox = tempfile::tempdir().unwrap();
        let parent = sandbox.path().join("original");
        fs::create_dir(&parent).unwrap();
        let original = external_note_fixture(&parent);
        let selected = sandbox.path().join("outside.png");
        fs::write(&selected, minimal_png()).unwrap();
        fs::rename(&parent, sandbox.path().join("old")).unwrap();
        fs::create_dir(&parent).unwrap();
        let _replacement = external_note_fixture(&parent);
        assert!(import_external_selected_files(&original, &[selected]).is_err());
        assert!(!parent.join("assets").exists());
    }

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
    fn selected_image_batch_keeps_sources_and_prior_attachments() {
        let workspace = tempfile::tempdir().unwrap();
        let sources = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(workspace.path()).unwrap();
        let first = sources.path().join("第一张 #1.png");
        let second = sources.path().join("第二张.png");
        fs::write(&first, minimal_png()).unwrap();
        fs::write(&second, minimal_png()).unwrap();
        let images = import_selected_files(&root, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(images.assets.len(), 2);
        let directory = workspace.path().join("assets/images");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        let invalid = sources.path().join("不支持.txt");
        fs::write(&invalid, "text").unwrap();
        assert!(import_selected_files(&root, &[second.clone(), invalid]).is_err());
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        for image in images.assets {
            assert_eq!(
                fs::read(workspace.path().join(image.relative_path)).unwrap(),
                minimal_png()
            );
        }
        assert_eq!(fs::read(first).unwrap(), minimal_png());
        assert_eq!(fs::read(second).unwrap(), minimal_png());
    }

    #[test]
    fn discarded_images_remove_only_original_unmodified_batch_files() {
        let workspace = tempfile::tempdir().unwrap();
        let sources = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(workspace.path()).unwrap();
        let source = sources.path().join("demo.png");
        fs::write(&source, minimal_png()).unwrap();
        let batch = import_selected_files(&root, &[source.clone(), source.clone(), source.clone()])
            .unwrap();
        let outputs: Vec<_> = batch
            .assets
            .iter()
            .map(|image| workspace.path().join(&image.relative_path))
            .collect();
        let mut changed = minimal_png();
        changed[0] ^= 1;
        fs::write(&outputs[1], &changed).unwrap();
        let moved = sources.path().join("prior copy.png");
        fs::rename(&outputs[2], &moved).unwrap();
        fs::write(&outputs[2], minimal_png()).unwrap();

        batch.discard(&root).unwrap();

        assert!(!outputs[0].exists());
        assert_eq!(fs::read(&outputs[1]).unwrap(), changed);
        assert_eq!(fs::read(&outputs[2]).unwrap(), minimal_png());
        assert_eq!(fs::read(moved).unwrap(), minimal_png());
        assert_eq!(fs::read(source).unwrap(), minimal_png());
    }

    #[test]
    fn discarded_images_never_clean_a_replaced_destination_directory() {
        let workspace = tempfile::tempdir().unwrap();
        let sources = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(workspace.path()).unwrap();
        let source = sources.path().join("demo.png");
        fs::write(&source, minimal_png()).unwrap();
        let batch = import_selected_files(&root, &[source]).unwrap();
        let target = workspace.path().join(&batch.assets[0].relative_path);
        let dir = target.parent().unwrap();
        let old = workspace.path().join("previous-images");
        fs::rename(dir, &old).unwrap();
        fs::create_dir(dir).unwrap();
        fs::write(&target, "other file").unwrap();
        assert_eq!(
            batch.discard(&root).unwrap_err().code,
            ErrorCode::WorkspaceInvalid
        );
        assert_eq!(fs::read(target).unwrap(), b"other file");
        assert_eq!(fs::read_dir(old).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn imports_into_existing_windows_directory_with_different_case() {
        let workspace = tempfile::tempdir().unwrap();
        let directory = workspace.path().join("Assets/Images");
        fs::create_dir_all(&directory).unwrap();
        let root = WorkspaceRoot::new(workspace.path()).unwrap();
        let sources = tempfile::tempdir().unwrap();
        let source = sources.path().join("demo.png");
        fs::write(&source, minimal_png()).unwrap();
        import_file(&root, source.to_str().unwrap()).unwrap();
        assert_eq!(fs::read_dir(directory).unwrap().count(), 1);
    }

    #[test]
    fn image_destination_rejects_directory_links() {
        let sources = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let source = sources.path().join("demo.png");
        fs::write(&source, minimal_png()).unwrap();
        for relative in ["assets", "assets/images"] {
            let workspace = tempfile::tempdir().unwrap();
            let root = WorkspaceRoot::new(workspace.path()).unwrap();
            let link = workspace.path().join(relative);
            fs::create_dir_all(link.parent().unwrap()).unwrap();
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let output = std::process::Command::new("cmd.exe")
                    .args(["/D", "/V:OFF", "/C"])
                    .raw_arg(r#"mklink /J "%QN_ASSET_TEST_LINK%" "%QN_ASSET_TEST_TARGET%""#)
                    .env("QN_ASSET_TEST_LINK", display_path(&link))
                    .env("QN_ASSET_TEST_TARGET", display_path(outside.path()))
                    .output()
                    .unwrap();
                assert!(output.status.success(), "无法创建测试目录联接");
            }
            #[cfg(not(windows))]
            std::os::unix::fs::symlink(outside.path(), &link).unwrap();
            let error = import_file(&root, source.to_str().unwrap()).unwrap_err();
            assert_eq!(error.code, ErrorCode::PathOutsideWorkspace);
            assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
            #[cfg(windows)]
            fs::remove_dir(link).unwrap();
        }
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

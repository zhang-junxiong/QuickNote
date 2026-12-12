//! Archive, path, privacy and integrity validation.

use super::model::GIT_BUNDLE_DECLARED_PATH;
use super::model::MAX_ENTRIES;
use super::model::MAX_FILE_BYTES;
use super::model::MAX_GIT_BUNDLE_BYTES;
use super::model::MAX_MANIFEST_BYTES;
use super::model::MAX_RELATIVE_PATH_UNITS;
use super::model::MAX_TOTAL_BYTES;
use super::BackupEntry;
use super::BackupManifest;
use super::BACKUP_FORMAT_VERSION;
use super::MANIFEST_NAME;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::display_path;
use sha2::Digest;
use sha2::Sha256;
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::Component;
use std::path::Path;
use zip::ZipArchive;

pub(super) fn zip_error(error: zip::result::ZipError) -> AppError {
    AppError::new(ErrorCode::InvalidArgument, "备份归档读写失败").with_details(error.to_string())
}

/// 路径是否相同或位于另一个路径内部（Windows 下不区分大小写）。
pub(super) fn is_same_or_inside(path: &Path, root: &Path) -> bool {
    let path_key = display_path(path)
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    let root_key = display_path(root)
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    path_key == root_key
        || path_key
            .strip_prefix(&root_key)
            .map(|rest| rest.starts_with('\\') || rest.starts_with('/'))
            .unwrap_or(false)
}

pub(super) fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

pub(super) fn hash_file(path: &Path) -> Result<(String, u64), AppError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        total += read as u64;
        hasher.update(&buffer[..read]);
    }
    Ok((format!("{:x}", hasher.finalize()), total))
}

/// 应用私有目录片段：Git 管理目录、本机共享元数据与恢复/备份临时目录。
/// 注意：`.quicknote-wiki` 是已发布 Wiki 内容，不属于私有目录。
fn is_private_segment(segment: &str) -> bool {
    segment == ".git"
        || segment == ".quicknote"
        || segment == ".quicknote-internal"
        || segment.starts_with(".quicknote-tmp-")
        || segment.starts_with(".quicknote-backup-")
        || segment.starts_with(".quicknote-restore-")
}

/// 凭据类文件：普通文件载荷与 Git 历史使用同一边界。
/// 只匹配明确的凭据文件名，避免把标题包含 token/secret 的正常笔记排除。
pub(super) fn is_private_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".key")
        || lower.ends_with(".keyx")
        || lower.ends_with(".pem")
        || lower.ends_with(".pfx")
        || lower.ends_with(".p12")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
        || lower == ".npmrc"
        || lower == ".netrc"
        || lower == "credentials"
        || lower == "credentials.json"
}

/// 备份范围排除规则（F08）：私有路径规则在**每一层**都生效。
/// `allow_root_identity` 只对根层级的 `.quicknote/workspace.json` 放行。
pub(super) fn is_private_path(relative: &str, allow_root_identity: bool) -> bool {
    let lower = relative.replace('\\', "/").to_lowercase();
    let segments: Vec<&str> = lower.split('/').filter(|item| !item.is_empty()).collect();
    if segments.is_empty() {
        return true;
    }
    let root_identity_allowed =
        allow_root_identity && segments.len() == 2 && segments[0] == ".quicknote";
    for (index, segment) in segments.iter().enumerate() {
        if !is_private_segment(segment) {
            continue;
        }
        if *segment == ".quicknote"
            && allow_root_identity
            && index == 0
            && segments.len() == 2
            && segments[1] == "workspace.json"
        {
            continue;
        }
        return true;
    }
    if root_identity_allowed && segments[1] == "workspace.json" {
        return false;
    }
    segments
        .last()
        .map(|name| is_private_file_name(name))
        .unwrap_or(false)
}

/// 目录是否应整体跳过（不进入其中）。根层级的 `.quicknote` 仍要进入，
/// 以便取到共享身份文件。
pub(super) fn is_skipped_dir(relative: &str) -> bool {
    let lower = relative.replace('\\', "/").to_lowercase();
    let segments: Vec<&str> = lower.split('/').filter(|item| !item.is_empty()).collect();
    for (index, segment) in segments.iter().enumerate() {
        if *segment == ".git"
            || *segment == ".quicknote-internal"
            || segment.starts_with(".quicknote-tmp-")
            || segment.starts_with(".quicknote-backup-")
            || segment.starts_with(".quicknote-restore-")
        {
            return true;
        }
        if *segment == ".quicknote" && index > 0 {
            return true;
        }
    }
    false
}

/// 备份范围：笔记、附件、已发布 Wiki 与共享身份文件。
/// 明确排除 Git 管理目录、临时文件与本机私有数据（任意层级）。
pub(super) fn should_include(relative: &Path) -> bool {
    let text = relative.to_string_lossy().replace('\\', "/");
    if is_private_path(&text, true) {
        return false;
    }
    relative
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| !name.starts_with(".quicknote-tmp-"))
        .unwrap_or(false)
}

pub(super) fn read_manifest(archive: &mut ZipArchive<File>) -> Result<BackupManifest, AppError> {
    let file = archive
        .by_name(MANIFEST_NAME)
        .map_err(|_| AppError::new(ErrorCode::InvalidArgument, "备份文件缺少清单"))?;
    // 任何归档都必须在读取前限制清单大小，避免恶意归档耗尽内存。
    if file.size() > MAX_MANIFEST_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份清单超出大小上限，已拒绝读取",
        ));
    }
    let mut limited = file.take(MAX_MANIFEST_BYTES + 1);
    let mut text = String::new();
    limited.read_to_string(&mut text)?;
    if text.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份清单超出大小上限，已拒绝读取",
        ));
    }
    let manifest = serde_json::from_str::<BackupManifest>(&text).map_err(|error| {
        AppError::new(ErrorCode::InvalidArgument, "备份清单无法解析")
            .with_details(error.to_string())
    })?;
    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份格式版本不受支持，请使用匹配版本恢复",
        ));
    }
    validate_manifest_scope(&manifest.entries, manifest.workspace_lineage_id.as_deref())?;
    Ok(manifest)
}

/// 清单条目与 lineage 的硬上限必须在暂存前校验，
/// 避免超量条目或按不安全字节边界截取 lineage。
pub(super) fn validate_manifest_scope(
    entries: &[BackupEntry],
    lineage: Option<&str>,
) -> Result<(), AppError> {
    if entries.len() > MAX_ENTRIES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份清单条目数超出上限，已拒绝处理",
        ));
    }
    if let Some(lineage) = lineage {
        let valid = !lineage.is_empty()
            && lineage.len() <= 128
            && lineage
                .chars()
                .all(|value| value.is_ascii_alphanumeric() || matches!(value, '-' | '_' | '.'));
        if !valid {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                "备份清单的工作区身份格式无效，已拒绝处理",
            ));
        }
    }
    Ok(())
}

/// 清单中的 Git 声明必须自洽：声明与载荷、范围与校验信息不能矛盾。
pub(super) fn validate_git_declaration(manifest: &BackupManifest) -> Result<(), AppError> {
    match (&manifest.git, manifest.include_git) {
        (Some(info), true) => {
            if info.bundle_path != GIT_BUNDLE_DECLARED_PATH {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "备份的 Git 载荷路径不在允许范围内，已拒绝恢复",
                ));
            }
            if info.bytes == 0 || info.bytes > MAX_GIT_BUNDLE_BYTES {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "备份缺少有效的 Git 载荷长度校验，已拒绝恢复",
                ));
            }
            if info.sha256.len() != 64
                || !info.sha256.chars().all(|value| value.is_ascii_hexdigit())
            {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "备份缺少有效的 Git 载荷 SHA-256 校验，已拒绝恢复",
                ));
            }
            for reference in &info.refs {
                if !reference.starts_with("refs/")
                    || reference
                        .chars()
                        .any(|value| value.is_control() || value == ' ')
                {
                    return Err(AppError::new(
                        ErrorCode::InvalidArgument,
                        format!("备份声明了非法 Git 引用：{reference}"),
                    ));
                }
            }
            Ok(())
        }
        (None, true) => Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份声明包含 Git 历史，但清单缺少 Git 信息，已拒绝恢复",
        )),
        (Some(_), false) => Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份未声明包含 Git 历史，但清单包含 Git 信息，已拒绝恢复",
        )),
        (None, false) => Ok(()),
    }
}

/// 校验归档内相对路径，拒绝越界、绝对路径、保留名、大小写冲突与非规范写法。
pub(super) fn validate_entry_path(relative: &str) -> Result<(), AppError> {
    if relative.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidPath, "备份条目路径为空"));
    }
    if relative.encode_utf16().count() > MAX_RELATIVE_PATH_UNITS {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!(
                "备份条目路径超出产品支持范围（最多 {MAX_RELATIVE_PATH_UNITS} 个路径字符）：{relative}；请缩短目录层级或文件名后重试"
            ),
        ));
    }
    if relative.contains('\0') || relative.contains('\\') {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "备份条目路径包含非法字符",
        ));
    }
    if relative.contains(':') {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "备份条目路径包含盘符或备用数据流",
        ));
    }
    // 路径必须是规范形式：不带 `./`、空片段、重复分隔符与结尾斜杠。
    if relative.starts_with('/')
        || relative.ends_with('/')
        || relative.contains("//")
        || relative
            .split('/')
            .any(|segment| segment == "." || segment.is_empty())
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("备份条目路径不是规范形式：{relative}"),
        ));
    }
    let path = Path::new(relative);
    for component in path.components() {
        let Component::Normal(name) = component else {
            return Err(AppError::new(
                ErrorCode::PathOutsideWorkspace,
                "备份条目路径包含越界片段",
            ));
        };
        let name = name.to_string_lossy();
        if name.ends_with('.') || name.ends_with(' ') {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("备份条目包含 Windows 非法名称：{name}"),
            ));
        }
        let base = name.split('.').next().unwrap_or(&name).to_ascii_uppercase();
        if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (base.len() == 4
                && (base.starts_with("COM") || base.starts_with("LPT"))
                && base.as_bytes()[3].is_ascii_digit())
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("备份条目包含 Windows 保留名称：{name}"),
            ));
        }
    }
    // 保留路径：Git 管理目录与本机私有目录一律拒绝恢复（根共享身份文件除外）。
    if is_private_path(relative, true) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("备份条目包含保留路径：{relative}"),
        ));
    }
    Ok(())
}

/// 创建和恢复共用条目约束，包括单条校验无法发现的名称冲突。
pub(super) fn validate_manifest_entries(entries: &[BackupEntry]) -> Result<(), AppError> {
    let mut seen = HashSet::new();
    let mut directories = HashSet::new();
    let mut total_bytes = 0u64;
    for entry in entries {
        validate_entry_path(&entry.path)?;
        if entry.bytes > MAX_FILE_BYTES {
            return Err(AppError::invalid_argument(format!(
                "备份条目超出单文件上限：{}",
                entry.path
            )));
        }
        total_bytes += entry.bytes;
        if total_bytes > MAX_TOTAL_BYTES {
            return Err(AppError::invalid_argument("备份总体积超出上限"));
        }
        let key = entry.path.to_lowercase();
        if !seen.insert(key.clone()) {
            return Err(AppError::invalid_argument(format!(
                "备份包含重复或大小写冲突的条目：{}",
                entry.path
            )));
        }
        for (separator, _) in key.match_indices('/') {
            directories.insert(key[..separator].to_string());
        }
    }
    // 文件路径不能占用其他条目需要的目录名。
    for directory in &directories {
        if seen.contains(directory) {
            return Err(AppError::invalid_argument(format!(
                "备份条目与目录路径冲突：{directory}"
            )));
        }
    }
    Ok(())
}

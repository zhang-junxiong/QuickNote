//! Restore validated payloads through an isolated staging directory.

use super::git_history::restore_git_history;
use super::model::LEGACY_GIT_BUNDLE_ARCHIVE_PATH;
use super::model::MAX_ENTRIES;
use super::model::MAX_FILE_BYTES;
use super::model::MAX_GIT_BUNDLE_BYTES;
use super::validation::is_same_or_inside;
use super::validation::read_manifest;
use super::validation::validate_git_declaration;
use super::validation::validate_manifest_entries;
use super::validation::zip_error;
use super::RestoreResult;
use super::GIT_BUNDLE_PATH;
use super::MANIFEST_NAME;
use super::PAYLOAD_PREFIX;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::display_path;
use sha2::Digest;
use sha2::Sha256;
use std::fs::File;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use zip::ZipArchive;

/// 从备份恢复到新目录。先在目标父目录下建立暂存目录，校验通过后再发布。
/// `forbidden_roots` 中的既有工作区不得被写入（F09）。
pub fn restore_backup_guarded(
    archive_path: &Path,
    target_parent: &Path,
    directory_name: Option<String>,
    forbidden_roots: &[PathBuf],
) -> Result<RestoreResult, AppError> {
    if !archive_path.is_absolute() || !archive_path.is_file() {
        return Err(AppError::invalid_argument("备份文件不存在或路径无效"));
    }
    if !target_parent.is_absolute() || !target_parent.is_dir() {
        return Err(AppError::invalid_argument("恢复目标目录无效"));
    }
    // 规范化目标父目录：比较与写入都基于真实路径，避免 `..` 绕过校验。
    let canonical_target = target_parent.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "恢复目标目录无法访问")
            .with_details(error.to_string())
    })?;
    // F09：不得把恢复结果写进任何已注册工作区内部。
    for root in forbidden_roots {
        let Ok(canonical_root) = root.canonicalize() else {
            continue;
        };
        if is_same_or_inside(&canonical_target, &canonical_root) {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "恢复目标位于现有工作区内部，已停止恢复",
            ));
        }
    }
    let file = File::open(archive_path)?;
    let mut archive = ZipArchive::new(file).map_err(zip_error)?;
    let manifest = read_manifest(&mut archive)?;
    validate_git_declaration(&manifest)?;
    // 归档条目数同样设上限：清单之外的大量条目不应进入后续扫描或暂存。
    if archive.len() > MAX_ENTRIES + 2 {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份归档条目数超出上限，已拒绝恢复",
        ));
    }

    validate_manifest_entries(&manifest.entries)?;

    let mut warnings = Vec::new();
    // 归档内不得出现清单之外的载荷条目。
    let mut has_git_payload = false;
    let has_new_git_payload = archive.file_names().any(|name| name == GIT_BUNDLE_PATH);
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(zip_error)?;
        let name = entry.name().to_string();
        if name == MANIFEST_NAME {
            continue;
        }
        let is_git_payload = name == GIT_BUNDLE_PATH
            || (!has_new_git_payload
                && manifest.git.is_some()
                && name == LEGACY_GIT_BUNDLE_ARCHIVE_PATH);
        if is_git_payload {
            // Git 历史载荷必须是普通文件，且长度清单一致。
            let Some(info) = manifest.git.as_ref() else {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "备份包含未声明的 Git 历史载荷，已拒绝恢复",
                ));
            };
            if entry.is_dir() {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "Git 历史载荷不是普通文件，已拒绝恢复",
                ));
            }
            if entry.size() > MAX_GIT_BUNDLE_BYTES {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "备份中的 Git 历史载荷超出上限",
                ));
            }
            if entry.size() != info.bytes {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    "Git 历史载荷长度与清单不一致，已拒绝恢复",
                ));
            }
            has_git_payload = true;
            continue;
        }
        if !name.starts_with(PAYLOAD_PREFIX) {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                format!("备份包含未知条目：{name}"),
            ));
        }
        if entry.is_dir() {
            continue;
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                "备份包含链接条目，已拒绝恢复",
            ));
        }
        // 只剥离一层归档前缀；用户目录本身可以合法地叫 `payload/`。
        let relative = name
            .strip_prefix(PAYLOAD_PREFIX)
            .unwrap_or(&name)
            .to_string();
        if !manifest.entries.iter().any(|item| item.path == relative) {
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                format!("备份包含清单外的条目：{relative}"),
            ));
        }
    }
    // 清单声明了 Git 历史就必须有对应载荷，否则明确拒绝恢复。
    if manifest.include_git && !has_git_payload {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份声明包含 Git 历史，但归档缺少历史载荷，已拒绝恢复",
        ));
    }
    if !manifest.include_git && has_git_payload {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "备份包含未声明的 Git 历史载荷，已拒绝恢复",
        ));
    }

    let staging = canonical_target.join(format!(
        ".quicknote-restore-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir(&staging)?;

    let restore_result = (|| -> Result<(usize, u64), AppError> {
        let mut count = 0usize;
        let mut bytes = 0u64;
        for entry in &manifest.entries {
            let name = format!("{PAYLOAD_PREFIX}{}", entry.path);
            let mut source = archive.by_name(&name).map_err(|error| {
                AppError::new(ErrorCode::InvalidArgument, "备份缺少清单条目")
                    .with_details(error.to_string())
            })?;
            let target = staging.join(&entry.path);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut file = File::create(&target)?;
            let mut hasher = Sha256::new();
            let mut buffer = vec![0u8; 64 * 1024];
            let mut written = 0u64;
            loop {
                let read = source.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                written += read as u64;
                if written > MAX_FILE_BYTES {
                    return Err(AppError::new(
                        ErrorCode::InvalidArgument,
                        "备份条目解压后超出单文件上限",
                    ));
                }
                hasher.update(&buffer[..read]);
                file.write_all(&buffer[..read])?;
            }
            file.flush()?;
            let digest = format!("{:x}", hasher.finalize());
            if written != entry.bytes || !digest.eq_ignore_ascii_case(&entry.sha256) {
                return Err(AppError::new(
                    ErrorCode::InvalidArgument,
                    format!("备份条目校验失败：{}", entry.path),
                ));
            }
            count += 1;
            bytes += written;
        }
        Ok((count, bytes))
    })();

    let (count, bytes) = match restore_result {
        Ok(value) => value,
        Err(error) => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(error);
        }
    };

    let git_restored = match restore_git_history(&staging, &mut archive, &manifest, &mut warnings) {
        Ok(value) => value,
        Err(error) => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(error);
        }
    };

    let name = directory_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            manifest
                .workspace_lineage_id
                .as_ref()
                .map(|value| format!("quicknote-{}", value.chars().take(8).collect::<String>()))
                .unwrap_or_else(|| "quicknote-restored".to_string())
        });
    if name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) || name.ends_with('.') {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(AppError::invalid_argument("恢复目录名称不合法"));
    }
    let final_path = canonical_target.join(&name);
    if final_path.exists() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "目标目录已存在，已停止恢复",
        ));
    }
    if let Err(error) = std::fs::rename(&staging, &final_path) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(
            AppError::new(ErrorCode::IoError, "发布恢复目录失败").with_details(error.to_string())
        );
    }
    log::info!("备份已恢复到新目录：{}", display_path(&final_path));
    Ok(RestoreResult {
        path: display_path(&final_path),
        entries: count,
        total_bytes: bytes,
        workspace_lineage_id: manifest.workspace_lineage_id,
        git_restored,
        warnings,
    })
}

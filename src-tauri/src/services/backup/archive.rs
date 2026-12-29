//! Collect files and write or inspect portable backups.

use super::git_history::create_git_bundle;
use super::git_history::TempFileGuard;
use super::model::MAX_FILE_BYTES;
use super::model::MAX_MANIFEST_BYTES;
use super::summarize;
use super::validation::hash_bytes;
use super::validation::hash_file;
use super::validation::is_private_file_name;
use super::validation::is_private_path;
use super::validation::is_same_or_inside;
use super::validation::is_skipped_dir;
use super::validation::read_manifest;
use super::validation::should_include;
use super::validation::validate_entry_path;
use super::validation::validate_manifest_entries;
use super::validation::validate_manifest_scope;
use super::validation::zip_error;
use super::BackupCreateResult;
use super::BackupEntry;
use super::BackupInspection;
use super::BackupManifest;
use super::BACKUP_FORMAT_VERSION;
use super::GIT_BUNDLE_PATH;
use super::MANIFEST_NAME;
use super::PAYLOAD_PREFIX;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::display_path;
use crate::filesystem::paths::WorkspaceRoot;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;
use zip::ZipArchive;
use zip::ZipWriter;

pub(super) fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

type SourceFile = (String, PathBuf, u64, String);
struct Inventory {
    files: Vec<SourceFile>,
    entries: Vec<BackupEntry>,
    warnings: Vec<String>,
    skipped_private: usize,
    revision: String,
}

fn collect_files(
    root: &WorkspaceRoot,
    warnings: &mut Vec<String>,
    skipped: &mut usize,
) -> Result<Vec<SourceFile>, AppError> {
    let mut collected = Vec::new();
    let mut stack = vec![root.path().to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) => {
                warnings.push(format!("跳过无法读取的目录：{}", error.kind()));
                continue;
            }
        };
        for entry in entries {
            let entry = entry?;
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path)?;
            let file_type = metadata.file_type();
            if crate::services::wiki_model::wiki_link(&metadata) {
                warnings.push(format!(
                    "跳过链接：{}",
                    path.strip_prefix(root.path())
                        .unwrap_or(&path)
                        .to_string_lossy()
                ));
                continue;
            }
            let relative = match path.strip_prefix(root.path()) {
                Ok(relative) => relative.to_path_buf(),
                Err(_) => continue,
            };
            if file_type.is_dir() {
                if relative.components().count() > 32 {
                    warnings.push("目录层级过深，已跳过".to_string());
                    continue;
                }
                // 私有目录在任意层级都要整体跳过，避免把 Git 数据或本机元数据写进备份。
                let relative_text = relative.to_string_lossy().replace('\\', "/");
                if is_skipped_dir(&relative_text) {
                    *skipped += 1;
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let relative_text = relative.to_string_lossy().replace('\\', "/");
            if is_private_path(&relative_text, true) {
                *skipped += 1;
                if relative
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(is_private_file_name)
                    .unwrap_or(false)
                {
                    warnings.push(format!("跳过疑似凭据文件：{relative_text}"));
                }
                continue;
            }
            if !should_include(&relative) {
                continue;
            }
            // 与恢复共用同一路径约束：不能在创建阶段交付一个后续无法恢复的 ZIP。
            validate_entry_path(&relative_text)?;
            if metadata.len() > MAX_FILE_BYTES {
                warnings.push(format!("跳过超大文件：{}", relative.to_string_lossy()));
                continue;
            }
            let (hash, size) = hash_file(&path)?;
            collected.push((relative_text, path, size, hash));
        }
    }
    collected.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(collected)
}

fn inventory(
    root: &WorkspaceRoot,
    include_git: bool,
    lineage: Option<&str>,
) -> Result<Inventory, AppError> {
    let mut warnings = Vec::new();
    if root.path().join(".git/info/sparse-checkout").try_exists()? {
        if include_git {
            return Err(AppError::invalid_argument(
                "当前只检出了部分目录。请切换为全部目录后再备份 Git 历史，或仅备份当前已检出的文件。",
            ));
        }
        warnings.push("本次仅备份本机已检出的文件。".to_string());
    }
    let mut skipped_private = 0;
    let files = collect_files(root, &mut warnings, &mut skipped_private)?;
    let entries: Vec<BackupEntry> = files
        .iter()
        .map(|(path, _, size, hash)| BackupEntry {
            path: path.clone(),
            bytes: *size,
            sha256: hash.clone(),
        })
        .collect();
    validate_manifest_scope(&entries, lineage)?;
    validate_manifest_entries(&entries)?;
    warnings.sort();
    let revision = hash_bytes(
        &serde_json::to_vec(&(
            display_path(root.path()),
            lineage,
            include_git,
            &entries,
            &warnings,
            skipped_private,
        ))
        .map_err(|_| AppError::internal("无法校验备份清单"))?,
    );
    Ok(Inventory {
        files,
        entries,
        warnings,
        skipped_private,
        revision,
    })
}

/// 只读检查工作区载荷。附件识别仅用于分组，不决定收录范围。
pub fn preview_backup(
    root: &WorkspaceRoot,
    include_git: bool,
    lineage: Option<&str>,
    draft_count: Option<usize>,
) -> Result<super::BackupPreview, AppError> {
    let inventory = inventory(root, include_git, lineage)?;
    let catalog = crate::services::attachments::audit(root);
    let references_incomplete = catalog
        .as_ref()
        .map_or(true, |info| info.incomplete || info.has_wiki);
    let referenced: std::collections::HashSet<_> = catalog
        .into_iter()
        .flat_map(|info| info.files)
        .filter(|item| !item.notes.is_empty())
        .map(|item| item.path.to_lowercase())
        .collect();
    let mut preview = super::BackupPreview {
        revision: inventory.revision,
        notes: vec![],
        attachments: vec![],
        other: vec![],
        total_bytes: 0,
        draft_count,
        references_incomplete,
        skipped_private: inventory.skipped_private,
        warnings: inventory.warnings,
    };
    for entry in inventory.entries {
        preview.total_bytes += entry.bytes;
        if crate::services::notes::is_markdown(&entry.path) {
            preview.notes.push(entry.path);
        } else if referenced.contains(&entry.path.to_lowercase()) {
            preview.attachments.push(entry.path);
        } else {
            preview.other.push(entry.path);
        }
    }
    if preview.other.iter().any(|p| {
        p.split('/')
            .any(|part| part.eq_ignore_ascii_case(".obsidian"))
    }) {
        preview
            .warnings
            .push("包含 Obsidian 设置和可能的插件数据，请勿将整库备份用作分享包。".into());
    }
    Ok(preview)
}

#[cfg(test)]
pub fn create_backup(
    root: &WorkspaceRoot,
    output: &Path,
    include_git: bool,
    lineage_id: Option<String>,
) -> Result<BackupCreateResult, AppError> {
    create_checked(root, output, include_git, lineage_id, None)
}

/// 创建手动 ZIP 备份。写入临时文件并校验后再原子发布。
pub fn create_checked(
    root: &WorkspaceRoot,
    output: &Path,
    include_git: bool,
    lineage_id: Option<String>,
    expected: Option<&str>,
) -> Result<BackupCreateResult, AppError> {
    if !output.is_absolute() {
        return Err(AppError::invalid_argument("备份输出路径必须是绝对路径"));
    }
    // 规范化后比较，避免用 `..` 绕过“不得写入笔记库内部”的限制。
    let canonical_output = output
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .map(|parent| parent.join(output.file_name().unwrap_or_default()))
        .unwrap_or_else(|| output.to_path_buf());
    if is_same_or_inside(&canonical_output, root.path()) {
        return Err(AppError::invalid_argument(
            "备份文件不能保存在笔记库目录内部",
        ));
    }
    let parent = output
        .parent()
        .ok_or_else(|| AppError::invalid_argument("备份输出路径缺少父目录"))?;

    let Inventory {
        files,
        entries,
        mut warnings,
        revision,
        ..
    } = inventory(root, include_git, lineage_id.as_deref())?;
    if expected.is_some_and(|token| token != revision) {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "文件或备份范围已变化，请重新查看清单后再创建备份",
        ));
    }
    std::fs::create_dir_all(parent)?;

    let git_bundle = if include_git {
        create_git_bundle(root, &mut warnings)?
    } else {
        None
    };
    let (git_info, git_bundle) = git_bundle.map_or((None, None), |(info, path)| {
        (Some(info), Some(TempFileGuard(path)))
    });

    let manifest = BackupManifest {
        format_version: BACKUP_FORMAT_VERSION,
        workspace_lineage_id: lineage_id,
        created_at: now_iso(),
        include_git: git_info.is_some(),
        entries,
        git: git_info,
    };

    let temp_path = parent.join(format!(
        ".quicknote-backup-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let write_result = write_archive(
        &temp_path,
        &manifest,
        &files,
        git_bundle.as_ref().map(|bundle| bundle.0.as_path()),
    );
    if let Err(error) = write_result {
        let _ = std::fs::remove_file(&temp_path);
        return Err(error);
    }
    let archive_bytes = std::fs::metadata(&temp_path)?.len();
    if let Err(error) = std::fs::rename(&temp_path, output) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(
            AppError::new(ErrorCode::IoError, "发布备份文件失败").with_details(error.to_string())
        );
    }
    log::info!(
        "已创建手动备份：{}（{}）",
        display_path(output),
        summarize(&manifest)
    );
    Ok(BackupCreateResult {
        path: display_path(output),
        bytes: archive_bytes,
        entries: manifest.entries.len(),
        include_git: manifest.include_git,
        lineage_id: manifest.workspace_lineage_id,
        warnings,
    })
}

pub(super) fn write_archive(
    temp_path: &Path,
    manifest: &BackupManifest,
    files: &[(String, PathBuf, u64, String)],
    git_bundle: Option<&Path>,
) -> Result<(), AppError> {
    let manifest_text = serde_json::to_string_pretty(manifest).map_err(|error| {
        AppError::internal("备份清单序列化失败").with_details(error.to_string())
    })?;
    if manifest_text.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(AppError::invalid_argument(
            "备份清单超出大小上限，未创建备份。请缩短路径或拆分工作区后重试",
        ));
    }

    let file = File::create(temp_path)?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file(MANIFEST_NAME, options).map_err(zip_error)?;
    zip.write_all(manifest_text.as_bytes())?;

    for (relative, path, expected_size, expected_hash) in files {
        let entry_name = format!("{PAYLOAD_PREFIX}{relative}");
        zip.start_file(&entry_name, options).map_err(zip_error)?;
        let bytes = std::fs::read(path)?;
        if bytes.len() as u64 != *expected_size || hash_bytes(&bytes) != *expected_hash {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                format!("备份期间文件发生变化：{relative}"),
            ));
        }
        zip.write_all(&bytes)?;
    }

    if let Some(bundle) = git_bundle {
        let bytes = std::fs::read(bundle)?;
        zip.start_file(GIT_BUNDLE_PATH, options)
            .map_err(zip_error)?;
        zip.write_all(&bytes)?;
    }

    zip.finish().map_err(zip_error)?;
    Ok(())
}

pub fn inspect_backup(archive_path: &Path) -> Result<BackupInspection, AppError> {
    let file = File::open(archive_path)?;
    let archive_bytes = file.metadata()?.len();
    let mut archive = ZipArchive::new(file).map_err(zip_error)?;
    let manifest = read_manifest(&mut archive)?;
    let total_bytes: u64 = manifest.entries.iter().map(|entry| entry.bytes).sum();
    Ok(BackupInspection {
        path: display_path(archive_path),
        format_version: manifest.format_version,
        created_at: manifest.created_at,
        workspace_lineage_id: manifest.workspace_lineage_id,
        include_git: manifest.include_git,
        entries: manifest.entries.len(),
        total_bytes,
        archive_bytes,
        warnings: Vec::new(),
    })
}

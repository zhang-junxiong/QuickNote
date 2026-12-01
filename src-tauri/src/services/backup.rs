use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::git::payload;
use crate::git::runner;
use crate::git::sync;

pub const BACKUP_FORMAT_VERSION: u32 = 1;
pub const MANIFEST_NAME: &str = "quicknote-backup.json";
pub const PAYLOAD_PREFIX: &str = "payload/";
/// 应用内部 Git 载荷的归档路径。它位于 `payload/` 之外，
/// 与用户文件路径彻底隔离，避免普通文件 `git/history.bundle` 被误认成历史载荷。
pub const GIT_BUNDLE_PATH: &str = ".quicknote-internal/git-history.bundle";
/// 上一版把 Git 载荷放在 `payload/git/history.bundle`。读取器必须兼容该位置；
/// 只有归档中没有新内部路径时才按旧载荷处理，避免误伤普通用户文件。
const LEGACY_GIT_BUNDLE_ARCHIVE_PATH: &str = "payload/git/history.bundle";
/// 清单中声明的相对载荷路径（保持格式兼容）。
const GIT_BUNDLE_DECLARED_PATH: &str = "git/history.bundle";

const MAX_ENTRIES: usize = 20_000;
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_GIT_BUNDLE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
const MAX_HISTORY_LINES: usize = 200_000;
/// 工作区内相对路径的产品支持上限，按 UTF-16 码元计数（与 Windows 路径语义一致）。
/// 不能用 UTF-8 字节数判断，否则含中文的合法 Windows 路径会被错误拒绝。
const MAX_RELATIVE_PATH_UNITS: usize = 240;
const GIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
/// 恢复 Git 历史时的临时引用命名空间，避免与目标仓库已有分支冲突。
const GIT_TEMP_REF_PREFIX: &str = "refs/quicknote-backup/";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBackupInfo {
    pub bundle_path: String,
    /// HEAD 指向的分支（短名）。分离 HEAD 时为空。
    pub head: Option<String>,
    /// HEAD 的提交哈希，用于恢复后核对。
    #[serde(default)]
    pub head_commit: Option<String>,
    pub refs: Vec<String>,
    /// Git 载荷字节数与独立 SHA-256，恢复前必须校验。
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: u32,
    #[serde(default)]
    pub workspace_lineage_id: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub include_git: bool,
    pub entries: Vec<BackupEntry>,
    #[serde(default)]
    pub git: Option<GitBackupInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateResult {
    pub path: String,
    pub bytes: u64,
    pub entries: usize,
    pub include_git: bool,
    pub lineage_id: Option<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub path: String,
    pub format_version: u32,
    pub created_at: String,
    pub workspace_lineage_id: Option<String>,
    pub include_git: bool,
    pub entries: usize,
    pub total_bytes: u64,
    pub archive_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub path: String,
    pub entries: usize,
    pub total_bytes: u64,
    pub workspace_lineage_id: Option<String>,
    pub git_restored: bool,
    pub warnings: Vec<String>,
}

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

fn zip_error(error: zip::result::ZipError) -> AppError {
    AppError::new(ErrorCode::InvalidArgument, "备份归档读写失败").with_details(error.to_string())
}

/// 路径是否相同或位于另一个路径内部（Windows 下不区分大小写）。
fn is_same_or_inside(path: &Path, root: &Path) -> bool {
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

/// Windows 规范化路径带 `\\?\` 前缀，Git 无法打开这类路径；去掉前缀后再传给 Git。
fn git_path(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn hash_file(path: &Path) -> Result<(String, u64), AppError> {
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
fn is_private_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".key")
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
fn is_private_path(relative: &str, allow_root_identity: bool) -> bool {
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
fn is_skipped_dir(relative: &str) -> bool {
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
fn should_include(relative: &Path) -> bool {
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

fn collect_files(
    root: &WorkspaceRoot,
    warnings: &mut Vec<String>,
) -> Result<Vec<(String, PathBuf, u64, String)>, AppError> {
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
        for entry in entries.flatten() {
            let path = entry.path();
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            if file_type.is_symlink() {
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
            let metadata = std::fs::metadata(&path)?;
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

/// 创建手动 ZIP 备份。写入临时文件并校验后再原子发布。
pub fn create_backup(
    root: &WorkspaceRoot,
    output: &Path,
    include_git: bool,
    lineage_id: Option<String>,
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

    let mut warnings = Vec::new();
    if root.path().join(".git/info/sparse-checkout").try_exists()? {
        if include_git {
            return Err(AppError::invalid_argument(
                "当前只检出了部分目录。请切换为全部目录后再备份 Git 历史，或仅备份当前已检出的文件。",
            ));
        }
        warnings.push("本次仅备份本机已检出的文件。".to_string());
    }
    let files = collect_files(root, &mut warnings)?;
    let entries: Vec<BackupEntry> = files
        .iter()
        .map(|(path, _, size, hash)| BackupEntry {
            path: path.clone(),
            bytes: *size,
            sha256: hash.clone(),
        })
        .collect();
    validate_manifest_scope(&entries, lineage_id.as_deref())?;
    validate_manifest_entries(&entries)?;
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

fn write_archive(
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

/// Git 历史中出现即视为私有/敏感的路径：与普通文件载荷使用同一边界。
fn is_sensitive_history_path(path: &str) -> bool {
    path != payload::IDENTITY_PATH && is_private_path(path, false)
}

/// 解析历史扫描输出。超过行数上限视为截断，必须停止含历史备份。
fn sensitive_hits_from_log(stdout: &str) -> Result<Vec<String>, AppError> {
    let mut hits: Vec<String> = Vec::new();
    if !stdout.is_empty() && !stdout.ends_with('\0') {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "Git 历史路径清单不完整，已停止含历史的备份",
        ));
    }
    for (index, path) in stdout.split_terminator('\0').enumerate() {
        if index + 1 > MAX_HISTORY_LINES {
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "Git 历史过大，扫描结果被截断，已停止含历史的备份",
            ));
        }
        if path.is_empty() {
            continue;
        }
        if is_sensitive_history_path(path) && !hits.iter().any(|item| item == path) {
            hits.push(path.to_string());
        }
    }
    Ok(hits)
}

/// 检查 Git runner 的完整输出状态：失败或输出被截断都必须停止，
/// 不能把不完整的扫描结果当成“没有敏感文件”。
fn sensitive_hits_from_output(output: &runner::GitOutput) -> Result<Vec<String>, AppError> {
    if !output.success {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "无法扫描 Git 历史，已停止含历史的备份",
        )
        .with_details(output.stderr.chars().take(500).collect::<String>()));
    }
    if output.truncated {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "Git 历史扫描输出被截断，已停止含历史的备份",
        ));
    }
    sensitive_hits_from_log(&output.stdout)
}

/// 扫描 Git 历史中出现过的敏感文件。命中时不得把历史打进备份。
/// Git 命令失败或输出被截断时停止处理，不能静默当成“无敏感文件”。
fn scan_git_history_for_sensitive_paths(root: &WorkspaceRoot) -> Result<Vec<String>, AppError> {
    let output = runner::run_git(
        root.path(),
        &[
            "log",
            "--all",
            "--full-history",
            "--name-only",
            "--no-renames",
            "--pretty=format:",
            "-m",
            "-z",
        ],
        GIT_TIMEOUT,
    )?;
    let mut sensitive = sensitive_hits_from_output(&output)?;
    if sensitive.is_empty() && !payload::safe_lineage_history(root.path())? {
        sensitive.push(payload::IDENTITY_PATH.to_string());
    }
    Ok(sensitive)
}

fn create_git_bundle(
    root: &WorkspaceRoot,
    warnings: &mut Vec<String>,
) -> Result<Option<(GitBackupInfo, PathBuf)>, AppError> {
    if !sync::is_repository(root.path()) {
        warnings.push("当前目录不是 Git 仓库，已跳过 Git 历史备份".to_string());
        return Ok(None);
    }
    // F08：历史里出现已知敏感文件时，不导出历史，避免把凭据写进备份。
    let sensitive = scan_git_history_for_sensitive_paths(root)?;
    if !sensitive.is_empty() {
        warnings.push(format!(
            "Git 历史包含疑似敏感文件（{}），已跳过 Git 历史备份",
            sensitive.join("、")
        ));
        log::warn!("Git 历史包含疑似敏感文件，已跳过 Git 历史备份");
        return Ok(None);
    }
    // 声明、传输与恢复使用同一份 refs 清单。
    let ref_output = runner::run_git(
        root.path(),
        &["for-each-ref", "--format=%(refname)"],
        GIT_TIMEOUT,
    )?;
    if !ref_output.success {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "无法读取 Git 引用，已停止含历史的备份",
        ));
    }
    let mut refs: Vec<String> = ref_output
        .stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    refs.sort();
    refs.dedup();
    if refs.is_empty() {
        warnings.push("Git 仓库还没有可备份的引用，已跳过 Git 历史备份".to_string());
        return Ok(None);
    }
    let bundle_dir = std::env::temp_dir().join("quicknote-backup");
    std::fs::create_dir_all(&bundle_dir)?;
    let bundle_path = bundle_dir.join(format!("{}.bundle", uuid::Uuid::new_v4().simple()));
    // 显式包含声明的 refs 与 HEAD，保证 bundle 范围与清单一致。
    let mut args: Vec<String> = vec![
        "bundle".to_string(),
        "create".to_string(),
        bundle_path.to_string_lossy().to_string(),
    ];
    args.extend(refs.iter().cloned());
    args.push("HEAD".to_string());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = runner::run_git(root.path(), &arg_refs, GIT_TIMEOUT)?;
    if !output.success {
        warnings.push("Git 历史导出失败，已跳过 Git 备份".to_string());
        let _ = std::fs::remove_file(&bundle_path);
        return Ok(None);
    }
    let verify = runner::run_git(
        root.path(),
        &["bundle", "verify", &bundle_path.to_string_lossy()],
        GIT_TIMEOUT,
    )?;
    if !verify.success {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "Git 历史自检失败，已停止含历史的备份",
        ));
    }
    let (sha256, bytes) = hash_file(&bundle_path)?;
    let head = runner::run_git(
        root.path(),
        &["symbolic-ref", "--short", "HEAD"],
        GIT_TIMEOUT,
    )
    .ok()
    .filter(|output| output.success)
    .map(|output| output.stdout.trim().to_string())
    .filter(|value| !value.is_empty());
    let head_commit = runner::run_git(root.path(), &["rev-parse", "HEAD"], GIT_TIMEOUT)
        .ok()
        .filter(|output| output.success)
        .map(|output| output.stdout.trim().to_string())
        .filter(|value| !value.is_empty());
    Ok(Some((
        GitBackupInfo {
            // 清单只保存相对载荷路径，不写入本机绝对路径。
            bundle_path: "git/history.bundle".to_string(),
            head,
            head_commit,
            refs,
            bytes,
            sha256,
        },
        bundle_path,
    )))
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<BackupManifest, AppError> {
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
fn validate_manifest_scope(entries: &[BackupEntry], lineage: Option<&str>) -> Result<(), AppError> {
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
fn validate_git_declaration(manifest: &BackupManifest) -> Result<(), AppError> {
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

/// 校验归档内相对路径，拒绝越界、绝对路径、保留名、大小写冲突与非规范写法。
fn validate_entry_path(relative: &str) -> Result<(), AppError> {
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
fn validate_manifest_entries(entries: &[BackupEntry]) -> Result<(), AppError> {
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

/// 清理备份或恢复期间创建的临时 Git 载荷。
struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn restore_git_history(
    staging: &Path,
    archive: &mut ZipArchive<File>,
    manifest: &BackupManifest,
    warnings: &mut Vec<String>,
) -> Result<bool, AppError> {
    let Some(info) = &manifest.git else {
        return Ok(false);
    };
    // 清单声明了 Git 历史，载荷缺失时必须明确拒绝（不能静默降级为纯文件恢复）。
    // 新版内部路径优先；上一版归档把同一载荷放在 `payload/git/history.bundle`。
    let bundle_archive_path = if archive.file_names().any(|name| name == GIT_BUNDLE_PATH) {
        GIT_BUNDLE_PATH
    } else {
        LEGACY_GIT_BUNDLE_ARCHIVE_PATH
    };
    if bundle_archive_path == LEGACY_GIT_BUNDLE_ARCHIVE_PATH {
        log::info!("恢复上一版备份布局中的 Git 历史载荷");
    }
    let mut bundle_entry = archive.by_name(bundle_archive_path).map_err(|_| {
        AppError::new(
            ErrorCode::InvalidArgument,
            "备份声明包含 Git 历史，但归档缺少历史载荷，已停止恢复",
        )
    })?;
    // 临时载荷放在暂存目录之外，避免与用户文件同名互相覆盖。
    let bundle_path = staging
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!(
            ".quicknote-git-bundle-{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
    // 任何错误路径都必须清理临时载荷。
    let _bundle_guard = TempFileGuard(bundle_path.clone());
    let mut file = File::create(&bundle_path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut written = 0u64;
    loop {
        let read = bundle_entry.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        written += read as u64;
        if written > MAX_GIT_BUNDLE_BYTES {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::InvalidArgument,
                "Git 历史载荷超出上限，已停止恢复",
            ));
        }
        hasher.update(&buffer[..read]);
        file.write_all(&buffer[..read])?;
    }
    file.flush()?;
    drop(file);
    // Git 载荷使用独立长度与 SHA-256 校验，避免清单其余部分合法但历史被替换。
    let digest = format!("{:x}", hasher.finalize());
    if written != info.bytes || !digest.eq_ignore_ascii_case(info.sha256.trim()) {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "Git 历史载荷校验失败，已停止恢复",
        ));
    }

    // 目标仓库固定以 main 作为初始分支：备份里的分支同名时也不会与检出分支冲突。
    let verify = runner::run_git(
        staging,
        &["-c", "init.defaultBranch=main", "init", "--quiet"],
        GIT_TIMEOUT,
    )?;
    if !verify.success {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "无法初始化恢复后的 Git 仓库",
        ));
    }
    // `git bundle verify` 必须在仓库内执行，因此先 init 再校验。
    let bundle_argument = git_path(&bundle_path);
    let verified = runner::run_git(
        staging,
        &["bundle", "verify", &bundle_argument],
        GIT_TIMEOUT,
    )?;
    if !verified.success {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "Git 历史包校验失败，已停止恢复",
        )
        .with_details(verified.stderr.chars().take(500).collect::<String>()));
    }
    // F09：目标仓库的初始分支可能与备份同名（例如都是 main）。
    // 直接 fetch 到 refs/heads/* 会因“正在检出的分支”而被拒绝，
    // 因此先把**所有** refs 取到临时命名空间，再用 update-ref 写回声明的引用。
    // 这样 refs/stash 等普通引用与分支、标签使用同一范围。
    let temp_head_ref = format!("{GIT_TEMP_REF_PREFIX}HEAD");
    let detached = info.head.as_deref().map(str::trim).unwrap_or("").is_empty();
    let mut fetch_args: Vec<String> = vec![
        "fetch".to_string(),
        "--quiet".to_string(),
        bundle_argument.clone(),
        format!("+refs/*:{GIT_TEMP_REF_PREFIX}*"),
    ];
    if detached && info.head_commit.is_some() {
        // 分离 HEAD 的提交可能不在任何 ref 下，单独取到临时引用。
        fetch_args.push(format!("+HEAD:{temp_head_ref}"));
    }
    let fetch_refs: Vec<&str> = fetch_args.iter().map(String::as_str).collect();
    let fetch = runner::run_git(staging, &fetch_refs, GIT_TIMEOUT)?;
    if !fetch.success {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(
            AppError::new(ErrorCode::GitNotARepository, "恢复 Git 历史失败")
                .with_details(fetch.stderr.chars().take(500).collect::<String>()),
        );
    }

    // 把临时引用写回原名，保持备份声明的 refs 结构。
    let listed = runner::run_git(
        staging,
        &["for-each-ref", "--format=%(refname)", GIT_TEMP_REF_PREFIX],
        GIT_TIMEOUT,
    )?;
    if !listed.success {
        let _ = std::fs::remove_file(&bundle_path);
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "读取恢复的 Git 引用失败",
        ));
    }
    let temp_refs: Vec<String> = listed
        .stdout
        .lines()
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_string)
        .collect();
    for temp_ref in &temp_refs {
        let Some(original) = temp_ref.strip_prefix(GIT_TEMP_REF_PREFIX) else {
            continue;
        };
        if original == "HEAD" {
            continue;
        }
        let original = format!("refs/{original}");
        let resolved = runner::run_git(staging, &["rev-parse", "--verify", temp_ref], GIT_TIMEOUT)?;
        if !resolved.success {
            continue;
        }
        let sha = resolved.stdout.trim().to_string();
        let update = runner::run_git(staging, &["update-ref", &original, &sha], GIT_TIMEOUT)?;
        if !update.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                format!("恢复 Git 引用失败：{original}"),
            ));
        }
    }

    // 分离 HEAD：按清单记录的提交恢复，不能假定某个分支。
    if detached {
        let Some(head_commit) = info
            .head_commit
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "备份缺少 HEAD 提交信息，已停止恢复",
            ));
        };
        let exists = runner::run_git(
            staging,
            &["cat-file", "-e", &format!("{head_commit}^{{commit}}")],
            GIT_TIMEOUT,
        )?;
        if !exists.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "恢复的 Git 历史缺少 HEAD 提交",
            ));
        }
        let update = runner::run_git(
            staging,
            &["update-ref", "--no-deref", "HEAD", head_commit],
            GIT_TIMEOUT,
        )?;
        if !update.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "恢复的 Git 历史无法设置 HEAD",
            ));
        }
    }

    // 清理临时引用命名空间。
    for temp_ref in &temp_refs {
        let _ = runner::run_git(staging, &["update-ref", "-d", temp_ref], GIT_TIMEOUT);
    }

    // 校验备份声明的 refs 都已恢复（包含 refs/stash、分支、标签与远端跟踪引用）。
    for declared in &info.refs {
        let exists = runner::run_git(
            staging,
            &["rev-parse", "--verify", "--quiet", declared],
            GIT_TIMEOUT,
        )?;
        if !exists.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                format!("恢复的 Git 历史缺少声明的引用：{declared}"),
            ));
        }
    }

    if !detached {
        let head = info
            .head
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "main".to_string());
        let head_ref = if head.starts_with("refs/") {
            head
        } else {
            format!("refs/heads/{head}")
        };
        let resolved =
            runner::run_git(staging, &["rev-parse", "--verify", &head_ref], GIT_TIMEOUT)?;
        if !resolved.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "恢复的 Git 历史缺少 HEAD 指向的分支",
            ));
        }
        // 声明的 HEAD 提交必须与分支指向一致。
        if let Some(expected) = info
            .head_commit
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if !resolved.stdout.trim().eq_ignore_ascii_case(expected) {
                let _ = std::fs::remove_file(&bundle_path);
                return Err(AppError::new(
                    ErrorCode::GitNotARepository,
                    "恢复的 Git 历史 HEAD 与遗留提交不一致",
                ));
            }
        }
        let symbolic = runner::run_git(staging, &["symbolic-ref", "HEAD", &head_ref], GIT_TIMEOUT)?;
        if !symbolic.success {
            let _ = std::fs::remove_file(&bundle_path);
            return Err(AppError::new(
                ErrorCode::GitNotARepository,
                "恢复的 Git 历史无法设置 HEAD",
            ));
        }
    }
    // 只重建索引，不检出覆盖工作区文件：未提交的工作树内容必须原样保留。
    let _ = runner::run_git(staging, &["read-tree", "HEAD"], GIT_TIMEOUT);
    let _ = std::fs::remove_file(&bundle_path);
    warnings.push("Git 历史已恢复到独立仓库，工作树文件保持备份内容".to_string());
    Ok(true)
}

/// 生成一个不含本机私有数据的备份清单摘要，供日志与交付记录使用。
pub fn summarize(manifest: &BackupManifest) -> String {
    format!(
        "entries={} git={} lineage={}",
        manifest.entries.len(),
        manifest.include_git,
        manifest
            .workspace_lineage_id
            .as_deref()
            .map(|value| value.chars().take(8).collect::<String>())
            .unwrap_or_else(|| "-".to_string())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 不带工作区守卫的恢复，用于验证纯文件恢复路径。
    fn restore(archive: &Path, target: &Path, name: &str) -> Result<RestoreResult, AppError> {
        restore_backup_guarded(archive, target, Some(name.to_string()), &[])
    }

    fn workspace() -> (tempfile::TempDir, WorkspaceRoot) {
        let dir = tempfile::tempdir().expect("临时目录");
        // 笔记库放在子目录里，备份文件写在临时目录根部（库外）。
        let notes = dir.path().join("notes");
        std::fs::create_dir_all(notes.join("Inbox")).expect("Inbox");
        std::fs::write(notes.join("Inbox").join("a.md"), "# A").expect("笔记");
        std::fs::create_dir_all(notes.join("assets").join("images")).expect("附件目录");
        std::fs::write(notes.join("assets").join("images").join("x.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&notes).expect("根目录");
        (dir, root)
    }

    #[test]
    fn creates_backup_with_manifest_and_hashes() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        let result =
            create_backup(&root, &output, false, Some("lineage-1".to_string())).expect("备份");
        assert!(output.exists());
        assert_eq!(result.entries, 2);
        let inspection = inspect_backup(&output).expect("检查");
        assert_eq!(inspection.format_version, BACKUP_FORMAT_VERSION);
        assert_eq!(
            inspection.workspace_lineage_id.as_deref(),
            Some("lineage-1")
        );
    }

    #[test]
    fn backup_rejects_registered_non_ascii_lineage_before_creating_output() {
        use crate::services::workspace_registry::WorkspaceRegistry;

        let (holder, root) = workspace();
        let shared = root.path().join(".quicknote");
        std::fs::create_dir(&shared).expect("共享身份目录");
        std::fs::write(
            shared.join("workspace.json"),
            r#"{"schemaVersion":1,"workspaceLineageId":"资料库"}"#,
        )
        .expect("已有共享身份");
        let mut registry =
            WorkspaceRegistry::load(&holder.path().join("app-data"), None).expect("注册表");
        let record = registry.add(root.path()).expect("登记已有工作区");
        assert_eq!(record.lineage_id.as_deref(), Some("资料库"));

        let destination = holder.path().join("exports");
        let error = create_backup(
            &root,
            &destination.join("backup.zip"),
            false,
            record.lineage_id,
        )
        .expect_err("创建端必须拒绝无法读取的身份");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("工作区身份格式无效"));
        assert!(!destination.exists());
    }

    #[test]
    fn backup_rejects_unicode_folded_path_collision_without_replacing_archive() {
        let (holder, root) = workspace();
        let destination = holder.path().join("exports");
        let output = destination.join("backup.zip");
        create_backup(&root, &output, false, None).expect("原有的有效备份");
        let original = std::fs::read(&output).expect("原有备份内容");

        // NTFS 可同时存放这两个文件，恢复使用的路径小写规则会把二者视为同名。
        let inbox = root.path().join("Inbox");
        for name in ["K.md", "K.md"] {
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(inbox.join(name))
                .expect("两个不同的源文件")
                .write_all(name.as_bytes())
                .expect("笔记内容");
        }

        let error = create_backup(&root, &output, false, None).expect_err("创建端必须拒绝名称冲突");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("重复或大小写冲突"));
        assert_eq!(std::fs::read(&output).expect("保留旧归档"), original);
        assert_eq!(
            std::fs::read_dir(&destination).expect("备份目录").count(),
            1
        );
        for name in ["K.md", "K.md"] {
            assert_eq!(
                std::fs::read(inbox.join(name)).expect("保留原笔记"),
                name.as_bytes()
            );
        }
    }

    /// 构造一个手工归档，用于验证恶意或损坏载荷的拒绝路径。
    fn craft_archive(path: &Path, manifest: serde_json::Value, payloads: &[(&str, &[u8])]) {
        let file = File::create(path).expect("创建归档");
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file(MANIFEST_NAME, options).expect("清单");
        zip.write_all(manifest.to_string().as_bytes())
            .expect("写清单");
        for (name, bytes) in payloads {
            zip.start_file(*name, options).expect("载荷");
            zip.write_all(bytes).expect("写载荷");
        }
        zip.finish().expect("完成归档");
    }

    /// F08：私有路径排除规则必须在每一层生效。
    #[test]
    fn backup_excludes_private_paths_at_every_level() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("Inbox");
        std::fs::create_dir_all(workspace.join(".quicknote")).expect("共享目录");
        std::fs::create_dir_all(workspace.join("Inbox").join(".quicknote")).expect("嵌套私有目录");
        std::fs::create_dir_all(workspace.join("Inbox").join(".git")).expect("嵌套 Git 目录");
        std::fs::write(workspace.join("Inbox").join("a.md"), "# A").expect("笔记");
        std::fs::write(
            workspace.join(".quicknote").join("workspace.json"),
            "{\"workspaceLineageId\":\"lineage-1\"}",
        )
        .expect("共享身份");
        std::fs::write(
            workspace.join(".quicknote").join("private.json"),
            "{\"token\":\"secret\"}",
        )
        .expect("私有数据");
        std::fs::write(
            workspace
                .join("Inbox")
                .join(".quicknote")
                .join("private.json"),
            "{\"token\":\"secret\"}",
        )
        .expect("嵌套私有数据");
        std::fs::write(
            workspace.join("Inbox").join(".git").join("config"),
            "secret",
        )
        .expect("嵌套 Git 配置");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let output = holder.path().join("backup.zip");
        let result = create_backup(&root, &output, false, None).expect("备份");
        let manifest = read_manifest_entries(&output);
        assert!(manifest.contains(&"Inbox/a.md".to_string()));
        assert!(manifest.contains(&".quicknote/workspace.json".to_string()));
        // 嵌套的私有路径与 Git 管理目录都不得进入归档。
        assert!(!manifest.contains(&".quicknote/private.json".to_string()));
        assert!(!manifest.contains(&"Inbox/.quicknote/private.json".to_string()));
        assert!(!manifest.contains(&"Inbox/.git/config".to_string()));
        assert_eq!(result.entries, manifest.len());
    }

    /// 读取归档清单中的条目路径，便于断言归档范围。
    fn read_manifest_entries(archive_path: &Path) -> Vec<String> {
        let file = File::open(archive_path).expect("打开归档");
        let mut archive = ZipArchive::new(file).expect("读取归档");
        let manifest = read_manifest(&mut archive).expect("清单");
        manifest
            .entries
            .into_iter()
            .map(|entry| entry.path)
            .collect()
    }

    /// F08：Git 历史含敏感文件时不得导出历史。
    #[test]
    fn backup_skips_git_history_with_sensitive_files() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# A").expect("笔记");
        std::fs::write(workspace.join(".env"), "TOKEN=secret\n").expect("敏感文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let init = runner::run_git(
            &workspace,
            &["init", "--quiet", "--initial-branch=main"],
            GIT_TIMEOUT,
        )
        .expect("初始化 Git");
        assert!(init.success);
        runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
        runner::run_git(
            &workspace,
            &["config", "user.email", "e2e@local"],
            GIT_TIMEOUT,
        )
        .expect("邮箱");
        runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
        runner::run_git(
            &workspace,
            &["commit", "-m", "init", "--no-verify"],
            GIT_TIMEOUT,
        )
        .expect("提交");

        let archive = holder.path().join("sensitive-git.zip");
        let created = create_backup(&root, &archive, true, None).expect("备份");
        assert!(!created.include_git);
        assert!(created
            .warnings
            .iter()
            .any(|warning| warning.contains("敏感文件")));
        // 敏感文件本身仍在工作区，备份不会删除用户数据。
        assert!(workspace.join(".env").exists());
    }

    /// F08：声明了 Git 历史但载荷缺失时必须拒绝恢复。
    #[test]
    fn restore_rejects_missing_declared_git_payload() {
        let holder = tempfile::tempdir().expect("临时目录");
        let broken = holder.path().join("missing-git.zip");
        craft_archive(
            &broken,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "includeGit": true,
                "git": {
                    "bundlePath": "git/history.bundle",
                    "head": "refs/heads/main",
                    "refs": ["refs/heads/main"]
                },
                "entries": [{
                    "path": "Inbox/a.md",
                    "bytes": 4,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                }]
            }),
            &[("payload/Inbox/a.md", b"# A\n")],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(restore(&broken, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    /// F08：保留路径与非规范路径必须拒绝恢复。
    #[test]
    fn restore_rejects_reserved_and_non_normalized_paths() {
        let holder = tempfile::tempdir().expect("临时目录");
        let reserved = holder.path().join("reserved.zip");
        craft_archive(
            &reserved,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "includeGit": false,
                "entries": [{
                    "path": ".git/config",
                    "bytes": 4,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                }]
            }),
            &[("payload/.git/config", b"data")],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(restore(&reserved, &target, "notes").is_err());

        let non_normalized = holder.path().join("non-normalized.zip");
        craft_archive(
            &non_normalized,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "includeGit": false,
                "entries": [{
                    "path": "Inbox/./a.md",
                    "bytes": 4,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                }]
            }),
            &[("payload/Inbox/./a.md", b"# A\n")],
        );
        assert!(restore(&non_normalized, &target, "notes2").is_err());
        assert!(!target.join("notes").exists());
        assert!(!target.join("notes2").exists());
    }

    /// F08：恢复失败后原库必须保持完整。
    #[test]
    fn failed_restore_keeps_source_workspace_intact() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        create_backup(&root, &output, false, None).expect("备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(target.join("notes")).expect("已存在目录");
        assert!(restore(&output, &target, "notes").is_err());
        // 源库不受影响。
        assert!(root.path().join("Inbox").join("a.md").exists());
        assert_eq!(
            std::fs::read_to_string(root.path().join("Inbox").join("a.md")).expect("读取"),
            "# A"
        );
    }

    /// F09：恢复不得写入现有工作区内部。
    #[test]
    fn restore_refuses_to_write_into_existing_workspace() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        create_backup(&root, &output, false, None).expect("备份");
        let inside = root.path().join("restored-here");
        std::fs::create_dir_all(&inside).expect("目标");
        let error = restore_backup_guarded(
            &output,
            &inside,
            Some("notes".to_string()),
            &[root.path().to_path_buf()],
        )
        .expect_err("不得写入现有工作区");
        assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
        assert!(!inside.join("notes").exists());
    }

    #[test]
    fn round_trip_restores_into_new_directory() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        create_backup(&root, &output, false, Some("lineage-1".to_string())).expect("备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let result = restore(&output, &target, "notes").expect("恢复");
        let restored = PathBuf::from(&result.path);
        assert!(restored.join("Inbox").join("a.md").exists());
        assert_eq!(
            std::fs::read_to_string(restored.join("Inbox").join("a.md")).expect("读取"),
            "# A"
        );
        assert!(restored
            .join("assets")
            .join("images")
            .join("x.png")
            .exists());
    }

    #[test]
    fn rejects_tampered_archive() {
        let holder = tempfile::tempdir().expect("临时目录");
        let broken = holder.path().join("broken.zip");
        // 手工构造一个清单与载荷不一致的归档：写入时校验哈希必须失败。
        {
            let file = File::create(&broken).expect("创建归档");
            let mut zip = ZipWriter::new(file);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let manifest = serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-21T00:00:00+08:00",
                "includeGit": false,
                "entries": [{
                    "path": "Inbox/a.md",
                    "bytes": 5,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                }]
            })
            .to_string();
            zip.start_file(MANIFEST_NAME, options).expect("清单");
            zip.write_all(manifest.as_bytes()).expect("写清单");
            zip.start_file("payload/Inbox/a.md", options).expect("载荷");
            zip.write_all(b"# B\n").expect("写载荷");
            zip.finish().expect("完成归档");
        }
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(restore(&broken, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    #[test]
    fn rejects_truncated_archive() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        create_backup(&root, &output, false, None).expect("备份");
        let bytes = std::fs::read(&output).expect("读取归档");
        let truncated = holder.path().join("truncated.zip");
        std::fs::write(&truncated, &bytes[..bytes.len() / 2]).expect("写入截断归档");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(restore(&truncated, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    #[test]
    fn rejects_existing_target_directory() {
        let (holder, root) = workspace();
        let output = holder.path().join("backup.zip");
        create_backup(&root, &output, false, None).expect("备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(target.join("notes")).expect("已存在目录");
        assert!(restore(&output, &target, "notes").is_err());
    }

    #[test]
    fn includes_git_history_when_requested() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# A").expect("笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let init = runner::run_git(
            &workspace,
            &["init", "--quiet", "--initial-branch=main"],
            GIT_TIMEOUT,
        )
        .expect("初始化 Git");
        assert!(init.success);
        runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
        runner::run_git(
            &workspace,
            &["config", "user.email", "e2e@local"],
            GIT_TIMEOUT,
        )
        .expect("邮箱");
        runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
        runner::run_git(
            &workspace,
            &["commit", "-m", "init", "--no-verify"],
            GIT_TIMEOUT,
        )
        .expect("提交");

        let archive = holder.path().join("with-git.zip");
        let created = create_backup(&root, &archive, true, Some("lineage-1".to_string()))
            .expect("含 Git 的备份");
        assert!(created.include_git);

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复");
        assert!(restored.git_restored);
        let restored_root = PathBuf::from(&restored.path);
        assert!(restored_root.join(".git").is_dir());
        let log =
            runner::run_git(&restored_root, &["log", "--oneline"], GIT_TIMEOUT).expect("日志");
        assert!(log.success);
        assert!(log.stdout.contains("init"));
        // 工作区文件来自 ZIP 载荷，历史恢复不得覆盖它们。
        assert!(restored_root.join("a.md").exists());
    }

    /// F09：目标初始分支与备份同为 main 时也要能恢复，
    /// 并保留声明的 refs、HEAD 与未提交的工作树内容。
    #[test]
    fn git_round_trip_preserves_refs_head_and_working_tree() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# 已提交\n").expect("笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let init = runner::run_git(
            &workspace,
            &["init", "--quiet", "--initial-branch=main"],
            GIT_TIMEOUT,
        )
        .expect("初始化 Git");
        assert!(init.success);
        runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
        runner::run_git(
            &workspace,
            &["config", "user.email", "e2e@local"],
            GIT_TIMEOUT,
        )
        .expect("邮箱");
        runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
        runner::run_git(
            &workspace,
            &["commit", "-m", "init", "--no-verify"],
            GIT_TIMEOUT,
        )
        .expect("提交");
        runner::run_git(&workspace, &["tag", "v1.0.0"], GIT_TIMEOUT).expect("打标签");
        // 未提交的工作树内容。
        std::fs::write(workspace.join("a.md"), "# 已提交\n未提交改动\n").expect("未提交改动");

        let archive = holder.path().join("round-trip.zip");
        let created = create_backup(&root, &archive, true, None).expect("含 Git 的备份");
        assert!(created.include_git);

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复（目标初始分支同为 main）");
        assert!(restored.git_restored);
        let restored_root = PathBuf::from(&restored.path);

        // 声明的 refs 必须存在。
        for reference in ["refs/heads/main", "refs/tags/v1.0.0"] {
            let exists = runner::run_git(
                &restored_root,
                &["rev-parse", "--verify", "--quiet", reference],
                GIT_TIMEOUT,
            )
            .expect("校验引用");
            assert!(exists.success, "缺少引用：{reference}");
        }
        // HEAD 必须指向声明的分支。
        let head = runner::run_git(
            &restored_root,
            &["symbolic-ref", "--short", "HEAD"],
            GIT_TIMEOUT,
        )
        .expect("读取 HEAD");
        assert!(head.success);
        assert_eq!(head.stdout.trim(), "main");
        // 未提交的工作树内容必须保留。
        assert_eq!(
            std::fs::read_to_string(restored_root.join("a.md")).expect("读取"),
            "# 已提交\n未提交改动\n"
        );
        let status = runner::run_git(&restored_root, &["status", "--porcelain"], GIT_TIMEOUT)
            .expect("读取状态");
        assert!(
            status.stdout.contains("a.md"),
            "未提交改动应当保留在工作树中：{}",
            status.stdout
        );
        // 临时引用命名空间不得残留。
        let temp = runner::run_git(
            &restored_root,
            &["for-each-ref", "--format=%(refname)", GIT_TEMP_REF_PREFIX],
            GIT_TIMEOUT,
        )
        .expect("检查临时引用");
        assert!(temp.stdout.trim().is_empty());
    }

    #[test]
    fn validates_entry_paths() {
        assert!(validate_entry_path("Inbox/a.md").is_ok());
        assert!(validate_entry_path("../escape.md").is_err());
        assert!(validate_entry_path("C:/a.md").is_err());
        assert!(validate_entry_path("Inbox\\a.md").is_err());
        assert!(validate_entry_path("Inbox/a.md:stream").is_err());
        assert!(validate_entry_path("Inbox/CON.md").is_err());
        assert!(validate_entry_path("Inbox/a.md ").is_err());
    }

    /// F08：已发布 Wiki 与共享身份必须完整往返，私有目录与凭据文件不得进入归档。
    #[test]
    fn backup_includes_published_wiki_and_excludes_credentials() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("Inbox");
        std::fs::create_dir_all(workspace.join(".quicknote-wiki").join("pages")).expect("Wiki");
        std::fs::create_dir_all(workspace.join(".quicknote")).expect("共享目录");
        std::fs::write(workspace.join("Inbox").join("a.md"), "# A").expect("笔记");
        std::fs::write(
            workspace.join(".quicknote-wiki").join("manifest.json"),
            "{\"title\":\"知识库\"}",
        )
        .expect("Wiki 清单");
        std::fs::write(
            workspace
                .join(".quicknote-wiki")
                .join("pages")
                .join("home.md"),
            "# 首页",
        )
        .expect("Wiki 页面");
        std::fs::write(
            workspace.join(".quicknote").join("workspace.json"),
            "{\"workspaceLineageId\":\"lineage-1\"}",
        )
        .expect("共享身份");
        std::fs::write(
            workspace.join(".quicknote").join("private.json"),
            "{\"token\":\"secret\"}",
        )
        .expect("私有数据");
        std::fs::write(workspace.join(".env"), "TOKEN=secret\n").expect("凭据文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let archive = holder.path().join("wiki.zip");
        let created =
            create_backup(&root, &archive, false, Some("lineage-1".to_string())).expect("备份");
        let manifest = read_manifest_of(&archive);
        let paths: Vec<&str> = manifest
            .entries
            .iter()
            .map(|item| item.path.as_str())
            .collect();
        assert!(paths.contains(&"Inbox/a.md"));
        assert!(paths.contains(&".quicknote-wiki/manifest.json"));
        assert!(paths.contains(&".quicknote-wiki/pages/home.md"));
        assert!(paths.contains(&".quicknote/workspace.json"));
        assert!(!paths.contains(&".quicknote/private.json"));
        assert!(!paths.contains(&".env"));
        assert!(created
            .warnings
            .iter()
            .any(|warning| warning.contains("凭据")));

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复");
        let restored_root = PathBuf::from(&restored.path);
        assert_eq!(
            std::fs::read_to_string(
                restored_root
                    .join(".quicknote-wiki")
                    .join("pages")
                    .join("home.md")
            )
            .expect("Wiki 页面"),
            "# 首页"
        );
        assert_eq!(
            std::fs::read_to_string(restored_root.join(".quicknote-wiki").join("manifest.json"))
                .expect("Wiki 清单"),
            "{\"title\":\"知识库\"}"
        );
        assert!(restored_root
            .join(".quicknote")
            .join("workspace.json")
            .exists());
        assert!(!restored_root.join(".env").exists());
    }

    /// F08：普通文件载荷与 Git 历史使用同一条私有数据边界。
    #[test]
    fn file_and_history_private_boundary_is_consistent() {
        // 已发布 Wiki 不是私有目录。
        assert!(!is_private_path(".quicknote-wiki/manifest.json", true));
        assert!(!is_private_path(".quicknote-wiki/pages/home.md", true));
        // 私有元数据与凭据在两条链路中都排除。
        assert!(is_private_path(".quicknote/private.json", true));
        assert!(is_sensitive_history_path(".quicknote/private.json"));
        assert!(is_private_path(".env", true));
        assert!(is_sensitive_history_path(".env"));
        assert!(is_private_path("Inbox/.env.local", true));
        assert!(is_sensitive_history_path("Inbox/.env.local"));
        assert!(is_private_path("Inbox/server.pem", true));
        assert!(is_sensitive_history_path("Inbox/server.pem"));
        // 根共享身份文件进入历史须单独验证所有版本的数据。
        assert!(!is_private_path(".quicknote/workspace.json", true));
        assert!(is_private_path(".quicknote/workspace.json", false));
        assert!(!is_sensitive_history_path(".quicknote/workspace.json"));
        assert!(is_sensitive_history_path(".QuickNote/workspace.json"));
        assert!(is_sensitive_history_path("Inbox/.quicknote/workspace.json"));
        assert!(is_sensitive_history_path(".quicknote/workspace.json "));
        // 标题中含 token 的正常笔记不会被误排除。
        assert!(!is_private_path("Inbox/token-notes.md", true));
        assert!(!is_sensitive_history_path("Inbox/token-notes.md"));
    }

    #[test]
    fn shared_lineage_git_history_round_trips_and_rejects_a_repaired_sensitive_blob() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        let identity = workspace.join(payload::IDENTITY_PATH);
        std::fs::create_dir_all(identity.parent().unwrap()).unwrap();
        let clean = r#"{"schemaVersion":1,"workspaceLineageId":"g4-lineage-fixture"}"#;
        std::fs::write(&identity, clean).unwrap();
        std::fs::write(workspace.join("note.md"), "# G4 合成笔记\n").unwrap();
        let root = WorkspaceRoot::new(&workspace).unwrap();
        let git = |args: &[&str]| {
            let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
            assert!(output.success, "git {args:?} 失败：{}", output.stderr);
            output.stdout.trim().to_string()
        };
        git(&["init", "--initial-branch=main"]);
        git(&["config", "user.name", "G4 fixture"]);
        git(&["config", "user.email", "fixture@test.local"]);
        git(&["add", "-A"]);
        git(&["commit", "-m", "first sync with shared lineage"]);
        let head = git(&["rev-parse", "HEAD"]);

        let safe_archive = holder.path().join("g4-history.zip");
        let backup = create_backup(
            &root,
            &safe_archive,
            true,
            Some("g4-lineage-fixture".into()),
        )
        .unwrap();
        assert!(backup.include_git);
        let destination = holder.path().join("restore");
        std::fs::create_dir(&destination).unwrap();
        let restored = restore(&safe_archive, &destination, "notes").unwrap();
        assert!(restored.git_restored);
        let restored_path = Path::new(&restored.path);
        assert_eq!(
            std::fs::read_to_string(restored_path.join(payload::IDENTITY_PATH)).unwrap(),
            clean
        );
        let restored_head =
            runner::run_git(restored_path, &["rev-parse", "HEAD"], GIT_TIMEOUT).unwrap();
        assert!(restored_head.success);
        assert_eq!(restored_head.stdout.trim(), head);

        // Both branch tips are clean. The earlier disallowed blob remains reachable
        // only through the second branch and must still stop history export.
        git(&["checkout", "-b", "synthetic-secondary"]);
        const MARKER: &str = "QUICKNOTE_SYNTHETIC_CREDENTIAL_SENTINEL";
        std::fs::write(&identity, format!(r#"{{"schemaVersion":1,"workspaceLineageId":"g4-lineage-fixture","accessToken":"{MARKER}"}}"#)).unwrap();
        git(&["add", "--", payload::IDENTITY_PATH]);
        git(&["commit", "-m", "synthetic sensitive history fixture"]);
        std::fs::write(&identity, clean).unwrap();
        git(&["add", "--", payload::IDENTITY_PATH]);
        git(&["commit", "-m", "restore safe shared identity"]);
        git(&["checkout", "main"]);
        assert_eq!(git(&["rev-parse", "HEAD"]), head);
        let skipped = holder.path().join("without-sensitive-history.zip");
        let backup =
            create_backup(&root, &skipped, true, Some("g4-lineage-fixture".into())).unwrap();
        assert!(!backup.include_git);
        assert!(backup
            .warnings
            .iter()
            .any(|warning| warning.contains(payload::IDENTITY_PATH)));
        assert!(backup
            .warnings
            .iter()
            .all(|warning| !warning.contains(MARKER)));
        assert!(read_manifest_of(&skipped).git.is_none());
    }

    fn read_manifest_of(archive_path: &Path) -> BackupManifest {
        let file = File::open(archive_path).expect("打开归档");
        let mut archive = ZipArchive::new(file).expect("读取归档");
        read_manifest(&mut archive).expect("清单")
    }

    /// F09：符合路径和数量限制的中文文件也可能使序列化清单超过读取上限。
    #[test]
    fn oversized_serialized_manifest_is_rejected_before_creating_zip() {
        let holder = tempfile::tempdir().expect("临时目录");
        let temp_zip = holder.path().join("backup.tmp");
        let segment = "工作资料归档目录".repeat(6);
        let entries: Vec<_> = (0..12_000)
            .map(|index| {
                let path = format!("{segment}/{segment}/{segment}/笔记-{index}.md");
                validate_entry_path(&path).expect("合规中文路径");
                BackupEntry {
                    path,
                    bytes: 0,
                    sha256: hash_bytes(b""),
                }
            })
            .collect();
        let manifest = BackupManifest {
            format_version: BACKUP_FORMAT_VERSION,
            workspace_lineage_id: None,
            created_at: now_iso(),
            include_git: false,
            entries,
            git: None,
        };
        validate_manifest_scope(&manifest.entries, manifest.workspace_lineage_id.as_deref())
            .expect("清单条目数未超过上限");

        let error = write_archive(&temp_zip, &manifest, &[], None).expect_err("超限清单不得写入");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("备份清单超出大小上限"));
        assert!(!temp_zip.exists());
    }

    /// F08：清单超限时必须在预读阶段拒绝。
    #[test]
    fn rejects_oversized_manifest() {
        let holder = tempfile::tempdir().expect("临时目录");
        let archive = holder.path().join("huge-manifest.zip");
        let padding = "x".repeat(MAX_MANIFEST_BYTES as usize + 1);
        craft_archive(
            &archive,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": padding,
                "includeGit": false,
                "entries": []
            }),
            &[],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(inspect_backup(&archive).is_err());
        assert!(restore(&archive, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    /// F08：Git 载荷的独立 SHA-256 不匹配时必须停止恢复。
    #[test]
    fn rejects_git_payload_with_wrong_hash() {
        let holder = tempfile::tempdir().expect("临时目录");
        let archive = holder.path().join("bad-git.zip");
        craft_archive(
            &archive,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "includeGit": true,
                "git": {
                    "bundlePath": "git/history.bundle",
                    "head": "main",
                    "headCommit": "0000000000000000000000000000000000000000",
                    "refs": ["refs/heads/main"],
                    "bytes": 3,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                },
                "entries": []
            }),
            &[(GIT_BUNDLE_PATH, b"abc")],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(restore(&archive, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    /// F08：Git runner 标记输出截断时，即使已有部分内容也必须停止导出历史。
    #[test]
    fn history_scan_stops_when_git_output_is_truncated() {
        let truncated = runner::GitOutput {
            success: true,
            code: Some(0),
            stdout: "Inbox/a.md\0".to_string(),
            stderr: String::new(),
            timed_out: false,
            truncated: true,
        };
        assert!(sensitive_hits_from_output(&truncated).is_err());
        let complete = runner::GitOutput {
            success: true,
            code: Some(0),
            stdout: "Inbox/a.md\0.env\0".to_string(),
            stderr: String::new(),
            timed_out: false,
            truncated: false,
        };
        assert_eq!(
            sensitive_hits_from_output(&complete).expect("完整输出"),
            vec![".env".to_string()]
        );
    }

    /// F08：清单条目数超限时必须在暂存前拒绝。
    #[test]
    fn rejects_manifest_with_too_many_entries() {
        let holder = tempfile::tempdir().expect("临时目录");
        let archive = holder.path().join("too-many.zip");
        let entries: Vec<serde_json::Value> = (0..=MAX_ENTRIES)
            .map(|index| {
                serde_json::json!({
                    "path": format!("Inbox/{index}.md"),
                    "bytes": 1,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                })
            })
            .collect();
        craft_archive(
            &archive,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "includeGit": false,
                "entries": entries
            }),
            &[],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(inspect_backup(&archive).is_err());
        assert!(restore(&archive, &target, "notes").is_err());
        assert!(!target.join("notes").exists());
    }

    /// F08：lineage 必须在暂存前校验，不能按不安全字节边界截取。
    #[test]
    fn rejects_invalid_lineage_before_staging() {
        for lineage in ["中文身份", "", "valid/../escape", &"a".repeat(129)] {
            let holder = tempfile::tempdir().expect("临时目录");
            let archive = holder.path().join("bad-lineage.zip");
            craft_archive(
                &archive,
                serde_json::json!({
                    "formatVersion": BACKUP_FORMAT_VERSION,
                    "createdAt": "2026-11-22T00:00:00+08:00",
                    "workspaceLineageId": lineage,
                    "includeGit": false,
                    "entries": []
                }),
                &[],
            );
            let target = holder.path().join("restored");
            std::fs::create_dir_all(&target).expect("目标");
            assert!(
                restore(&archive, &target, "").is_err(),
                "lineage 必须被拒绝：{lineage:?}"
            );
            assert!(std::fs::read_dir(&target)
                .expect("目标目录")
                .next()
                .is_none());
        }
    }

    /// F09：用户普通文件 `git/history.bundle` 属于文件载荷，
    /// 纯文件 ZIP 必须能完整恢复，不能被误认成 Git 历史。
    #[test]
    fn plain_file_named_git_history_bundle_round_trips() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(workspace.join("git")).expect("普通 git 目录");
        std::fs::write(
            workspace.join("git").join("history.bundle"),
            b"plain user data",
        )
        .expect("普通文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let archive = holder.path().join("plain.zip");
        let created = create_backup(&root, &archive, false, None).expect("纯文件备份");
        assert!(!created.include_git);

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("纯文件恢复必须成功");
        let restored_root = PathBuf::from(&restored.path);
        assert_eq!(
            std::fs::read(restored_root.join("git").join("history.bundle")).expect("恢复文件"),
            b"plain user data"
        );
        assert!(!restored.git_restored);
    }

    /// F09：用户目录本身叫 `payload/` 时，归档前缀只能剥离一层。
    #[test]
    fn round_trip_preserves_user_payload_prefix_directory() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(workspace.join("payload").join("Inbox")).expect("payload/Inbox");
        std::fs::write(
            workspace.join("payload").join("Inbox").join("ordinary.md"),
            "# ordinary\n\n字节内容\n",
        )
        .expect("普通笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let archive = holder.path().join("payload-prefix.zip");
        create_backup(&root, &archive, false, None).expect("纯文件备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复自己的归档");
        assert_eq!(
            std::fs::read_to_string(
                PathBuf::from(&restored.path)
                    .join("payload")
                    .join("Inbox")
                    .join("ordinary.md")
            )
            .expect("恢复文件"),
            "# ordinary\n\n字节内容\n"
        );
    }

    /// F09：合法 Windows 中文嵌套路径的 UTF-8 字节数可以超过 240，
    /// 但按 UTF-16 计数的相对路径仍在产品支持范围内，必须能备份并原样恢复。
    #[test]
    fn chinese_nested_path_with_long_utf8_round_trips() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        let segment = "中文目录".repeat(5);
        let relative = format!("{segment}/{segment}/{segment}/{segment}/说明.md");
        assert!(
            relative.len() > MAX_RELATIVE_PATH_UNITS,
            "测试样本的 UTF-8 字节数必须超过旧阈值"
        );
        assert!(relative.encode_utf16().count() <= MAX_RELATIVE_PATH_UNITS);
        let file = workspace.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        std::fs::create_dir_all(file.parent().expect("父目录")).expect("创建中文嵌套目录");
        let content = "# 中文嵌套\n\n字节内容\n".as_bytes();
        std::fs::write(&file, content).expect("写入笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let archive = holder.path().join("chinese-nested.zip");
        create_backup(&root, &archive, false, None).expect("中文嵌套路径必须可备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("中文嵌套路径必须可恢复");
        let restored_file = PathBuf::from(&restored.path)
            .join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        assert_eq!(std::fs::read(&restored_file).expect("恢复文件"), content);
    }

    /// F09：超过产品支持范围的相对路径必须在创建 ZIP 前给出可操作错误，
    /// 而不是交付成功后才在恢复端失败。
    #[test]
    fn rejects_relative_paths_beyond_supported_units_before_backup() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        let segment = "中".repeat(60);
        let relative = format!("{segment}/{segment}/{segment}/{segment}/a.md");
        assert!(relative.encode_utf16().count() > MAX_RELATIVE_PATH_UNITS);
        let file = workspace.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        std::fs::create_dir_all(file.parent().expect("父目录")).expect("创建深层目录");
        std::fs::write(&file, "# long\n").expect("写入深层笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let archive = holder.path().join("too-long.zip");
        let error = create_backup(&root, &archive, false, None).expect_err("超限路径必须拒绝");
        assert_eq!(error.code, ErrorCode::InvalidPath);
        assert!(error.message.contains("产品支持范围"));
        assert!(!archive.exists(), "拒绝时不得发布 ZIP");
    }

    /// 把当前布局的归档改写成上一版的 Git 载荷位置。
    fn rewrite_to_legacy_git_layout(path: &Path) {
        let source = File::open(path).expect("打开归档");
        let mut archive = ZipArchive::new(source).expect("读取归档");
        let temp = path.with_extension("legacy.tmp");
        let target = File::create(&temp).expect("创建归档");
        let mut writer = ZipWriter::new(target);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut buffer = vec![0u8; 64 * 1024];
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).expect("条目");
            let name = if entry.name() == GIT_BUNDLE_PATH {
                LEGACY_GIT_BUNDLE_ARCHIVE_PATH
            } else {
                entry.name()
            };
            writer.start_file(name, options).expect("写条目");
            loop {
                let read = entry.read(&mut buffer).expect("读条目");
                if read == 0 {
                    break;
                }
                writer.write_all(&buffer[..read]).expect("写条目");
            }
        }
        writer.finish().expect("完成归档");
        std::fs::rename(&temp, path).expect("替换归档");
    }

    /// F09：上一版 `861ad06` 生成的含 Git v1 ZIP 使用
    /// `payload/git/history.bundle`，新读取器必须兼容并安全恢复。
    #[test]
    fn restores_previous_version_git_payload_location() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let git = |args: &[&str]| {
            let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
            assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
        };
        git(&["init", "--quiet", "--initial-branch=main"]);
        git(&["config", "user.name", "E2E"]);
        git(&["config", "user.email", "e2e@local"]);
        git(&["add", "-A"]);
        git(&["commit", "-m", "init", "--no-verify"]);

        let archive = holder.path().join("legacy-git.zip");
        create_backup(&root, &archive, true, None).expect("含 Git 备份");
        rewrite_to_legacy_git_layout(&archive);

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("兼容旧 Git 载荷位置");
        assert!(restored.git_restored);
        assert!(PathBuf::from(&restored.path).join("a.md").is_file());
    }

    /// F09：新版归档同时包含用户 `git/history.bundle` 与 Git 历史时，
    /// 用户文件不能被误认成内部载荷。
    #[test]
    fn new_git_backup_keeps_user_git_history_bundle_file() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(workspace.join("git")).expect("普通 git 目录");
        std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
        std::fs::write(workspace.join("git").join("history.bundle"), "user data")
            .expect("用户文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let git = |args: &[&str]| {
            let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
            assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
        };
        git(&["init", "--quiet", "--initial-branch=main"]);
        git(&["config", "user.name", "E2E"]);
        git(&["config", "user.email", "e2e@local"]);
        git(&["add", "-A"]);
        git(&["commit", "-m", "init", "--no-verify"]);

        let archive = holder.path().join("new-git.zip");
        create_backup(&root, &archive, true, None).expect("含 Git 备份");
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复");
        assert!(restored.git_restored);
        assert_eq!(
            std::fs::read_to_string(
                PathBuf::from(&restored.path)
                    .join("git")
                    .join("history.bundle")
            )
            .expect("用户文件"),
            "user data"
        );
    }

    /// F09：带 Git 历史恢复时，用户普通文件 `.quicknote-git-bundle` 不得被覆盖或删除。
    #[test]
    fn git_restore_keeps_user_file_named_quicknote_git_bundle() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
        std::fs::write(workspace.join(".quicknote-git-bundle"), "user data").expect("用户文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let git = |args: &[&str]| {
            let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
            assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
        };
        git(&["init", "--quiet", "--initial-branch=main"]);
        git(&["config", "user.name", "E2E"]);
        git(&["config", "user.email", "e2e@local"]);
        git(&["add", "-A"]);
        git(&["commit", "-m", "init", "--no-verify"]);

        let archive = holder.path().join("with-git.zip");
        let created = create_backup(&root, &archive, true, None).expect("含 Git 备份");
        assert!(created.include_git);

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复");
        assert!(restored.git_restored);
        assert_eq!(
            std::fs::read_to_string(PathBuf::from(&restored.path).join(".quicknote-git-bundle"))
                .expect("用户文件必须保留"),
            "user data"
        );
        // 内部临时载荷不得残留在恢复父目录。
        let leftovers: Vec<String> = std::fs::read_dir(&target)
            .expect("目标目录")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with(".quicknote-git-bundle-"))
            .collect();
        assert!(leftovers.is_empty(), "残留临时载荷：{leftovers:?}");
    }

    /// F08：历史扫描输出被截断时停止处理，不能当作“无敏感文件”。
    #[test]
    fn history_scan_stops_on_truncated_output() {
        let mut text = String::new();
        for _ in 0..(MAX_HISTORY_LINES + 1) {
            text.push_str("Inbox/a.md\0");
        }
        assert!(sensitive_hits_from_log(&text).is_err());
        let hits = sensitive_hits_from_log("Inbox/a.md\0.env\0").expect("正常扫描");
        assert_eq!(hits, vec![".env".to_string()]);
    }

    /// F09：真实仓库包含 stash 时，声明、传输与恢复的 refs 范围一致。
    #[test]
    fn git_round_trip_restores_stash_and_all_refs() {
        let holder = tempfile::tempdir().expect("临时目录");
        let workspace = holder.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        std::fs::write(workspace.join("a.md"), "# 已提交\n").expect("笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let git = |args: &[&str]| {
            let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
            assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
            output.stdout.trim().to_string()
        };
        git(&["init", "--quiet", "--initial-branch=main"]);
        git(&["config", "user.name", "E2E"]);
        git(&["config", "user.email", "e2e@local"]);
        git(&["add", "-A"]);
        git(&["commit", "-m", "init", "--no-verify"]);
        git(&["tag", "v1.0.0"]);
        git(&["branch", "feature"]);
        let main_sha = git(&["rev-parse", "refs/heads/main"]);
        let tag_sha = git(&["rev-parse", "refs/tags/v1.0.0"]);

        // 普通 git stash 产生 refs/stash。
        std::fs::write(workspace.join("a.md"), "# 被 stash\n").expect("修改");
        git(&["stash", "push", "-m", "wip"]);
        let stash_sha = git(&["rev-parse", "refs/stash"]);
        // 恢复工作树后的未提交内容：应随 ZIP 载荷保留。
        std::fs::write(workspace.join("a.md"), "# 未提交内容\n").expect("未提交修改");

        let archive = holder.path().join("stash.zip");
        let created = create_backup(&root, &archive, true, None).expect("含 Git 的备份");
        assert!(created.include_git);
        let manifest = read_manifest_of(&archive);
        let info = manifest.git.expect("Git 清单");
        for reference in [
            "refs/heads/main",
            "refs/heads/feature",
            "refs/tags/v1.0.0",
            "refs/stash",
        ] {
            assert!(
                info.refs.iter().any(|item| item == reference),
                "清单缺少引用：{reference}"
            );
        }
        assert!(info.bytes > 0);
        assert_eq!(info.sha256.len(), 64);
        assert_eq!(info.head.as_deref(), Some("main"));
        assert_eq!(info.head_commit.as_deref(), Some(main_sha.as_str()));

        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        let restored = restore(&archive, &target, "notes").expect("恢复含 stash 的备份");
        assert!(restored.git_restored);
        let restored_root = PathBuf::from(&restored.path);
        let restored_git = |args: &[&str]| {
            let output =
                runner::run_git(&restored_root, args, GIT_TIMEOUT).expect("运行恢复仓库 Git");
            assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
            output.stdout.trim().to_string()
        };
        assert_eq!(restored_git(&["rev-parse", "refs/stash"]), stash_sha);
        assert_eq!(restored_git(&["rev-parse", "refs/heads/main"]), main_sha);
        assert_eq!(restored_git(&["rev-parse", "refs/tags/v1.0.0"]), tag_sha);
        assert_eq!(restored_git(&["symbolic-ref", "--short", "HEAD"]), "main");
        // 未提交内容来自 ZIP 载荷，恢复后仍保留。
        assert_eq!(
            std::fs::read_to_string(restored_root.join("a.md")).expect("读取"),
            "# 未提交内容\n"
        );
        let status = restored_git(&["status", "--porcelain"]);
        assert!(status.contains("a.md"), "未提交改动应当保留：{status}");
        // 临时引用命名空间不得残留。
        let temp = restored_git(&["for-each-ref", "--format=%(refname)", GIT_TEMP_REF_PREFIX]);
        assert!(temp.is_empty());
    }
}

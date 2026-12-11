//! Validate, export and restore optional Git history.

use super::model::GIT_TEMP_REF_PREFIX;
use super::model::GIT_TIMEOUT;
use super::model::LEGACY_GIT_BUNDLE_ARCHIVE_PATH;
use super::model::MAX_GIT_BUNDLE_BYTES;
use super::model::MAX_HISTORY_LINES;
use super::validation::hash_file;
use super::validation::is_private_path;
use super::BackupManifest;
use super::GitBackupInfo;
use super::GIT_BUNDLE_PATH;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::payload;
use crate::git::runner;
use crate::git::sync;
use sha2::Digest;
use sha2::Sha256;
use std::fs::File;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use zip::ZipArchive;

/// Windows 规范化路径带 `\\?\` 前缀，Git 无法打开这类路径；去掉前缀后再传给 Git。
fn git_path(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Git 历史中出现即视为私有/敏感的路径：与普通文件载荷使用同一边界。
pub(super) fn is_sensitive_history_path(path: &str) -> bool {
    path != payload::IDENTITY_PATH && is_private_path(path, false)
}

/// 解析历史扫描输出。超过行数上限视为截断，必须停止含历史备份。
pub(super) fn sensitive_hits_from_log(stdout: &str) -> Result<Vec<String>, AppError> {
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
pub(super) fn sensitive_hits_from_output(
    output: &runner::GitOutput,
) -> Result<Vec<String>, AppError> {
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

pub(super) fn create_git_bundle(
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

/// 清理备份或恢复期间创建的临时 Git 载荷。
pub(super) struct TempFileGuard(pub(super) PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(super) fn restore_git_history(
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

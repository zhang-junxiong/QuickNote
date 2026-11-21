use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::domain::dto::{ConflictDetail, RemoteInfo, SyncChange, SyncPreview, SyncResult};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{display_path, validate_relative};
use crate::git::auth::GitAuth;
use crate::git::runner::{self, GitOutput};

pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
pub const CLONE_TIMEOUT: Duration = Duration::from_secs(300);
pub const SYNC_COMMIT_PREFIX: &str = "QuickNote sync:";
const MAX_CONFLICT_TEXT: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct SyncOptions {
    pub remote_url: String,
    pub branch: String,
    pub device: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Local,
    Remote,
    Both,
    Merged,
}

pub type Resolutions = BTreeMap<String, Resolution>;

/// 允许 Gitee HTTPS；调试构建额外允许本地绝对路径/file://，用于自动化测试 bare remote。
pub fn validate_remote_url(url: &str) -> Result<(), AppError> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_argument("Gitee 仓库地址不能为空"));
    }
    if trimmed.chars().any(char::is_control) || trimmed.contains(char::is_whitespace) {
        return Err(AppError::invalid_argument("Gitee 仓库地址包含非法字符"));
    }
    if trimmed.starts_with("https://") {
        let parsed = url::Url::parse(trimmed).map_err(|error| {
            AppError::invalid_argument("Gitee 仓库地址格式无效").with_details(error.to_string())
        })?;
        if parsed.scheme() != "https" {
            return Err(AppError::invalid_argument("只允许 HTTPS 仓库地址"));
        }
        if parsed.host_str() != Some("gitee.com") {
            return Err(AppError::invalid_argument("仅支持 gitee.com 仓库地址"));
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(AppError::invalid_argument("仓库地址不能包含用户名或 Token"));
        }
        if parsed.query().is_some() || parsed.fragment().is_some() {
            return Err(AppError::invalid_argument("仓库地址不能包含查询参数或片段"));
        }
        let segments: Vec<_> = parsed
            .path_segments()
            .map(|segments| segments.filter(|segment| !segment.is_empty()).collect())
            .unwrap_or_default();
        if segments.len() < 2 {
            return Err(AppError::invalid_argument(
                "Gitee 仓库地址必须包含 owner/repo",
            ));
        }
        return Ok(());
    }
    // 自动化测试使用本地 bare remote；发布版默认不允许本地路径远端。
    let allow_local = cfg!(debug_assertions)
        || std::env::var("QUICKNOTE_ALLOW_LOCAL_REMOTE")
            .map(|value| value == "1")
            .unwrap_or(false);
    if allow_local {
        let path = trimmed.strip_prefix("file://").unwrap_or(trimmed);
        let candidate = Path::new(path);
        if candidate.is_absolute() {
            log::warn!("允许本地测试远端（仅测试）：{trimmed}");
            return Ok(());
        }
    }
    Err(AppError::invalid_argument(
        "只支持 https://gitee.com/owner/repo 形式的仓库地址",
    ))
}

/// 同步引擎允许的远端：Gitee/GitHub HTTPS，或调试构建的本地测试远端。
/// 配置页仍使用更严格的 `validate_remote_url`（只允许 Gitee）。
pub fn validate_sync_remote_url(url: &str) -> Result<(), AppError> {
    if validate_remote_url(url).is_ok() {
        return Ok(());
    }
    let trimmed = url.trim();
    if trimmed.starts_with("https://") {
        let parsed = url::Url::parse(trimmed).map_err(|error| {
            AppError::invalid_argument("远端仓库地址格式无效").with_details(error.to_string())
        })?;
        if parsed.host_str() == Some("github.com")
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.query().is_none()
            && parsed.fragment().is_none()
        {
            let segments: Vec<_> = parsed
                .path_segments()
                .map(|segments| segments.filter(|segment| !segment.is_empty()).collect())
                .unwrap_or_default();
            if segments.len() >= 2 {
                return Ok(());
            }
        }
    }
    Err(AppError::invalid_argument(
        "只支持 Gitee/GitHub HTTPS 或调试本地的仓库地址",
    ))
}

pub fn validate_branch(branch: &str) -> Result<(), AppError> {
    let trimmed = branch.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(AppError::invalid_argument("分支名称无效"));
    }
    if trimmed.starts_with('.')
        || trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.contains("@{")
        || trimmed == "HEAD"
    {
        return Err(AppError::invalid_argument("分支名称无效"));
    }
    if !trimmed
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "-._/".contains(character))
    {
        return Err(AppError::invalid_argument("分支名称包含非法字符"));
    }
    Ok(())
}

fn git(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
) -> Result<GitOutput, AppError> {
    runner::run_git_with_auth(cwd, args, timeout, auth)
}

fn git_error(message: &str, output: &GitOutput) -> AppError {
    let details = format!(
        "code={:?} timed_out={} stderr={}",
        output.code,
        output.timed_out,
        output.stderr.chars().take(2000).collect::<String>()
    );
    log::warn!("{message}：{details}");
    AppError::new(runner::classify(&output.stderr, output.timed_out), message).with_details(details)
}

fn git_ok(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
) -> Result<String, AppError> {
    let output = git(cwd, args, timeout, auth)?;
    if !output.success {
        log::warn!(
            "Git 命令失败：args={args:?} code={:?} timed_out={} stderr={}",
            output.code,
            output.timed_out,
            output.stderr
        );
        return Err(git_error("Git 操作失败", &output));
    }
    Ok(output.stdout.trim().to_string())
}

fn git_best_effort(cwd: &Path, args: &[&str]) -> Option<String> {
    git(cwd, args, Duration::from_secs(10), None)
        .ok()
        .filter(|output| output.success)
        .map(|output| output.stdout.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn git_show_bytes(
    root: &Path,
    reference: &str,
    relative_path: &str,
) -> Result<Option<Vec<u8>>, AppError> {
    let spec = format!("{reference}:{relative_path}");
    let output = runner::run_git_bytes(
        root,
        &["show", "--no-textconv", &spec],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success {
        return Ok(None);
    }
    Ok(Some(output.stdout))
}

fn same_directory(left: &Path, right: &Path) -> bool {
    fn normalized(path: &Path) -> Option<String> {
        let canonical = path.canonicalize().ok()?;
        Some(
            display_path(&canonical)
                .replace('/', "\\")
                .trim_end_matches('\\')
                .to_lowercase(),
        )
    }
    match (normalized(left), normalized(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

/// 仅当工作区根目录本身就是 Git 仓库根目录时返回 true。
/// 若笔记目录位于其他仓库的子目录中，不能把父仓库当作笔记仓库操作，
/// 否则可能把父仓库的远端与提交历史纳入同步。
pub fn is_repository(root: &Path) -> bool {
    let Some(toplevel) = git_best_effort(root, &["rev-parse", "--show-toplevel"]) else {
        return false;
    };
    if toplevel.is_empty() {
        return false;
    }
    same_directory(Path::new(&toplevel), root)
}

pub fn current_branch(root: &Path) -> Option<String> {
    git_best_effort(root, &["symbolic-ref", "--short", "HEAD"])
}

pub fn has_head(root: &Path) -> bool {
    git_best_effort(root, &["rev-parse", "--verify", "HEAD"]).is_some()
}

fn remote_ref(branch: &str) -> String {
    format!("refs/remotes/origin/{branch}")
}

fn remote_empty(root: &Path, branch: &str) -> bool {
    git_best_effort(root, &["rev-parse", "--verify", &remote_ref(branch)]).is_none()
}

fn merge_base(root: &Path, branch: &str) -> Option<String> {
    if !has_head(root) || remote_empty(root, branch) {
        return None;
    }
    git_best_effort(root, &["merge-base", "HEAD", &remote_ref(branch)])
}

fn ahead_behind(root: &Path, branch: &str) -> (u32, u32) {
    if remote_empty(root, branch) {
        return (0, 0);
    }
    let Ok(text) = git_ok(
        root,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("HEAD...{}", remote_ref(branch)),
        ],
        Duration::from_secs(30),
        None,
    ) else {
        return (0, 0);
    };
    let mut parts = text.split_whitespace();
    let ahead = parts
        .next()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let behind = parts
        .next()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    (ahead, behind)
}

fn ensure_ignore_file(root: &Path) -> Result<(), AppError> {
    let path = root.join(".gitignore");
    if path.exists() {
        return Ok(());
    }
    let content = [
        "# QuickNote 本地数据（不应提交）",
        ".quicknote/",
        ".quicknote-tmp-*",
        "*.tmp",
        "*.log",
        ".env",
        "*.key",
        "*.pem",
        "",
    ]
    .join("\n");
    crate::filesystem::atomic::write_atomic(&path, content.as_bytes())
}

/// 仅在用户没有 Git 身份时补一个本地身份，避免同步提交因缺少 user.name 失败。
fn ensure_identity(root: &Path) -> Result<(), AppError> {
    if git_best_effort(root, &["config", "user.name"]).is_none() {
        git_ok(
            root,
            &["config", "user.name", "QuickNote"],
            Duration::from_secs(10),
            None,
        )?;
    }
    if git_best_effort(root, &["config", "user.email"]).is_none() {
        git_ok(
            root,
            &["config", "user.email", "quicknote@localhost"],
            Duration::from_secs(10),
            None,
        )?;
    }
    Ok(())
}

/// 初始化本地 Git 仓库。返回是否执行了初始化。
pub fn ensure_repository(root: &Path, branch: &str) -> Result<bool, AppError> {
    validate_branch(branch)?;
    if is_repository(root) {
        ensure_identity(root)?;
        return Ok(false);
    }
    git_ok(root, &["init", "-b", branch], Duration::from_secs(30), None)?;
    ensure_ignore_file(root)?;
    ensure_identity(root)?;
    log::info!("已初始化本地 Git 仓库，分支 {branch}");
    Ok(true)
}

pub fn ensure_remote(root: &Path, url: &str, auth: Option<&GitAuth>) -> Result<(), AppError> {
    let _ = auth;
    let existing = git_best_effort(root, &["remote", "get-url", "origin"]);
    if existing.is_some() {
        git_ok(
            root,
            &["remote", "set-url", "origin", url],
            Duration::from_secs(15),
            None,
        )?;
    } else {
        git_ok(
            root,
            &["remote", "add", "origin", url],
            Duration::from_secs(15),
            None,
        )?;
    }
    Ok(())
}

pub fn fetch(root: &Path, url: &str, auth: Option<&GitAuth>) -> Result<(), AppError> {
    ensure_remote(root, url, auth)?;
    let output = git(root, &["fetch", "--prune", "origin"], NETWORK_TIMEOUT, auth)?;
    if !output.success {
        return Err(git_error("获取远端仓库失败", &output));
    }
    Ok(())
}

pub fn remote_info(url: &str, auth: Option<&GitAuth>) -> Result<RemoteInfo, AppError> {
    validate_sync_remote_url(url)?;
    let cwd = std::env::temp_dir();
    let heads = git(&cwd, &["ls-remote", "--heads", url], NETWORK_TIMEOUT, auth)?;
    if !heads.success {
        return Err(git_error("无法连接远端仓库", &heads));
    }
    let mut branches = Vec::new();
    for line in heads.stdout.lines() {
        if let Some(reference) = line.split('\t').nth(1) {
            if let Some(name) = reference.strip_prefix("refs/heads/") {
                branches.push(name.to_string());
            }
        }
    }
    branches.sort();
    let head = git(
        &cwd,
        &["ls-remote", "--symref", url, "HEAD"],
        NETWORK_TIMEOUT,
        auth,
    )?;
    let mut default_branch = None;
    if head.success {
        for line in head.stdout.lines() {
            if let Some(rest) = line.strip_prefix("ref: ") {
                if let Some(reference) = rest.split('\t').next() {
                    default_branch = reference
                        .strip_prefix("refs/heads/")
                        .map(|value| value.to_string());
                }
            }
        }
    }
    Ok(RemoteInfo {
        url: url.trim().to_string(),
        default_branch,
        is_empty: branches.is_empty(),
        branches,
    })
}

/// 克隆到新目录。目标必须不存在或为空；绝不覆盖或清空已有内容。
pub fn clone_repository(
    parent: &Path,
    url: &str,
    target: &Path,
    branch: Option<&str>,
    auth: Option<&GitAuth>,
) -> Result<(), AppError> {
    validate_remote_url(url)?;
    if let Some(branch) = branch {
        validate_branch(branch)?;
    }
    if target.exists() {
        let mut entries = std::fs::read_dir(target)?;
        if entries.next().is_some() {
            return Err(AppError::invalid_argument(
                "目标目录不是空目录，QuickNote 不会覆盖已有文件",
            ));
        }
    }
    if !parent.is_dir() {
        return Err(AppError::invalid_argument("克隆目标父目录不存在"));
    }
    let target_text = display_path(target);
    let mut args = vec!["clone", "--origin", "origin"];
    if let Some(branch) = branch {
        args.push("--branch");
        args.push(branch);
    }
    args.push("--");
    args.push(url);
    args.push(&target_text);
    let output = git(parent, &args, CLONE_TIMEOUT, auth)?;
    if !output.success {
        return Err(git_error("克隆 Gitee 仓库失败", &output));
    }
    if !target.join(".git").is_dir() {
        return Err(AppError::new(
            ErrorCode::IoError,
            "克隆完成但未找到 Git 仓库",
        ));
    }
    // 保持 Markdown 原始换行，不受用户全局 autocrlf 配置影响。
    let _ = git(
        target,
        &["config", "core.autocrlf", "false"],
        Duration::from_secs(10),
        None,
    );
    let _ = git(
        target,
        &["config", "core.safecrlf", "false"],
        Duration::from_secs(10),
        None,
    );
    Ok(())
}

fn change_kind(status: &str) -> &'static str {
    if status.contains('D') {
        "deleted"
    } else if status.contains('A') {
        "added"
    } else if status.contains('R') {
        "renamed"
    } else {
        "modified"
    }
}

/// 解析 `git status --porcelain=v2 -z`。
fn parse_status_v2(output: &str) -> Vec<SyncChange> {
    let mut changes = Vec::new();
    let mut tokens = output.split('\0').filter(|token| !token.is_empty());
    while let Some(entry) = tokens.next() {
        if let Some(path) = entry.strip_prefix("? ") {
            changes.push(SyncChange {
                path: path.to_string(),
                kind: "added".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: None,
            });
            continue;
        }
        if entry.starts_with("1 ") {
            let parts: Vec<&str> = entry.splitn(9, ' ').collect();
            if parts.len() < 9 {
                continue;
            }
            changes.push(SyncChange {
                path: parts[8].to_string(),
                kind: change_kind(parts[1]).to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: None,
            });
            continue;
        }
        if entry.starts_with("2 ") {
            let parts: Vec<&str> = entry.splitn(10, ' ').collect();
            if parts.len() < 10 {
                continue;
            }
            let old_path = tokens.next().map(|value| value.to_string());
            changes.push(SyncChange {
                path: parts[9].to_string(),
                kind: "renamed".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path,
            });
            continue;
        }
        if entry.starts_with("u ") {
            let parts: Vec<&str> = entry.splitn(11, ' ').collect();
            if parts.len() >= 11 {
                changes.push(SyncChange {
                    path: parts[10].to_string(),
                    kind: "conflict".to_string(),
                    direction: "both".to_string(),
                    is_binary: false,
                    old_path: None,
                });
            }
        }
    }
    changes
}

fn worktree_changes(root: &Path) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--find-renames",
        ],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success {
        return Err(git_error("读取本地变更失败", &output));
    }
    Ok(parse_status_v2(&output.stdout))
}

/// 解析 `git diff --name-status -z -M`。
fn parse_name_status(output: &str) -> Vec<SyncChange> {
    let mut changes = Vec::new();
    let mut tokens = output.split('\0').filter(|token| !token.is_empty());
    while let Some(status) = tokens.next() {
        let Some(first_char) = status.chars().next() else {
            continue;
        };
        if matches!(first_char, 'R' | 'C') {
            let Some(old_path) = tokens.next() else {
                break;
            };
            let Some(new_path) = tokens.next() else {
                break;
            };
            changes.push(SyncChange {
                path: new_path.to_string(),
                kind: "renamed".to_string(),
                direction: "local-to-remote".to_string(),
                is_binary: false,
                old_path: Some(old_path.to_string()),
            });
            continue;
        }
        let Some(path) = tokens.next() else {
            break;
        };
        let kind = match first_char {
            'A' => "added",
            'D' => "deleted",
            'M' | 'T' => "modified",
            _ => "modified",
        };
        changes.push(SyncChange {
            path: path.to_string(),
            kind: kind.to_string(),
            direction: "local-to-remote".to_string(),
            is_binary: false,
            old_path: None,
        });
    }
    changes
}

fn committed_changes(root: &Path, base: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &["diff", "--name-status", "-z", "-M", base, "HEAD"],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success {
        return Err(git_error("读取本地提交差异失败", &output));
    }
    Ok(parse_name_status(&output.stdout))
}

fn remote_changes(root: &Path, base: &str, branch: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &[
            "diff",
            "--name-status",
            "-z",
            "-M",
            base,
            &remote_ref(branch),
        ],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success {
        return Err(git_error("读取远端差异失败", &output));
    }
    let mut changes = parse_name_status(&output.stdout);
    for change in &mut changes {
        change.direction = "remote-to-local".to_string();
    }
    Ok(changes)
}

fn remote_all_files(root: &Path, branch: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &["ls-tree", "-r", "--name-only", "-z", &remote_ref(branch)],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success {
        return Ok(Vec::new());
    }
    Ok(output
        .stdout
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(|path| SyncChange {
            path: path.to_string(),
            kind: "added".to_string(),
            direction: "remote-to-local".to_string(),
            is_binary: false,
            old_path: None,
        })
        .collect())
}

fn is_binary_extension(path: &str) -> bool {
    let lower = path.to_lowercase();
    [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".pdf", ".zip", ".7z", ".rar",
        ".exe", ".dll", ".so", ".dylib", ".mp3", ".mp4", ".mov", ".woff", ".woff2",
    ]
    .iter()
    .any(|extension| lower.ends_with(extension))
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|byte| *byte == 0)
}

fn mark_binary(root: &Path, change: &mut SyncChange) {
    if is_binary_extension(&change.path) {
        change.is_binary = true;
        return;
    }
    let path = root.join(&change.path);
    if let Ok(metadata) = std::fs::metadata(&path) {
        if metadata.is_file() && metadata.len() <= 2 * 1024 * 1024 {
            if let Ok(bytes) = std::fs::read(&path) {
                change.is_binary = looks_binary(&bytes);
            }
        }
    } else if let Some(root_relative) = change.old_path.as_deref() {
        let old = root.join(root_relative);
        if let Ok(bytes) = std::fs::read(old) {
            change.is_binary = looks_binary(&bytes);
        }
    }
}

/// 不应提交到笔记仓库的文件。
pub fn is_blocked_path(path: &str) -> bool {
    let lower = path.replace('\\', "/").to_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    lower.starts_with(".quicknote/")
        || lower.contains("/.quicknote/")
        || lower.starts_with(".git/")
        || lower.contains("/.git/")
        || lower.ends_with(".tmp")
        || lower.ends_with(".log")
        || lower.starts_with(".quicknote-tmp-")
        || lower.contains("/.quicknote-tmp-")
        || name == ".env"
        || name.ends_with(".key")
        || name.ends_with(".pem")
        || name.ends_with(".pfx")
        || name.ends_with(".p12")
        || name.starts_with("id_rsa")
}

fn merge_operation_in_progress(root: &Path) -> Option<String> {
    let git_dir = root.join(".git");
    for (file, label) in [
        ("MERGE_HEAD", "未完成的合并"),
        ("rebase-merge", "未完成的 rebase"),
        ("rebase-apply", "未完成的 rebase"),
        ("CHERRY_PICK_HEAD", "未完成的 cherry-pick"),
        ("REVERT_HEAD", "未完成的 revert"),
    ] {
        if git_dir.join(file).exists() {
            return Some(label.to_string());
        }
    }
    if git_dir.join("index.lock").exists() {
        return Some("Git index.lock 存在，可能仍有 Git 操作进行中".to_string());
    }
    None
}

/// 尚未初始化 Git 时扫描本地文件，作为首次同步的新增预览。
fn scan_untracked_files(root: &Path) -> Result<Vec<SyncChange>, AppError> {
    fn walk(base: &Path, current: &Path, output: &mut Vec<SyncChange>) -> Result<(), AppError> {
        if output.len() >= 5000 {
            return Ok(());
        }
        let entries = match std::fs::read_dir(current) {
            Ok(entries) => entries,
            Err(_) => return Ok(()),
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".git" || name == ".quicknote" || name == "node_modules" {
                continue;
            }
            // 不跟随符号链接，避免预览扫描到工作区外的目标。
            if std::fs::symlink_metadata(&path)
                .map(|metadata| metadata.file_type().is_symlink())
                .unwrap_or(true)
            {
                continue;
            }
            let relative = path
                .strip_prefix(base)
                .map(|value| value.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            if relative.is_empty() || is_blocked_path(&relative) {
                continue;
            }
            if path.is_dir() {
                walk(base, &path, output)?;
            } else if path.is_file() {
                output.push(SyncChange {
                    path: relative,
                    kind: "added".to_string(),
                    direction: "local-to-remote".to_string(),
                    is_binary: false,
                    old_path: None,
                });
            }
            if output.len() >= 5000 {
                return Ok(());
            }
        }
        Ok(())
    }

    let mut output = Vec::new();
    walk(root, root, &mut output)?;
    output.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(output)
}

fn path_set(changes: &[SyncChange]) -> BTreeSet<String> {
    let mut paths = BTreeSet::new();
    for change in changes {
        paths.insert(change.path.clone());
        if let Some(old_path) = &change.old_path {
            paths.insert(old_path.clone());
        }
    }
    paths
}

fn detect_conflicts(
    local: &[SyncChange],
    remote: &[SyncChange],
    resolutions: &Resolutions,
) -> Vec<SyncChange> {
    let local_paths = path_set(local);
    let mut conflicts = Vec::new();
    for remote_change in remote {
        if !local_paths.contains(&remote_change.path) {
            continue;
        }
        if resolutions.contains_key(&remote_change.path) {
            continue;
        }
        let local_change = local
            .iter()
            .find(|change| change.path == remote_change.path);
        if local_change.map(|change| change.kind.as_str()) == Some("deleted")
            && remote_change.kind == "deleted"
        {
            continue;
        }
        conflicts.push(SyncChange {
            path: remote_change.path.clone(),
            kind: "conflict".to_string(),
            direction: "both".to_string(),
            is_binary: local_change.map(|change| change.is_binary).unwrap_or(false)
                || remote_change.is_binary,
            old_path: remote_change.old_path.clone(),
        });
    }
    conflicts
}

fn empty_preview(options: &SyncOptions) -> SyncPreview {
    SyncPreview {
        configured: false,
        remote_url: None,
        branch: options.branch.clone(),
        device_name: options.device.clone(),
        repo_initialized: false,
        requires_init: false,
        remote_empty: false,
        local_changes: Vec::new(),
        remote_changes: Vec::new(),
        conflicts: Vec::new(),
        blocked_files: Vec::new(),
        ahead: 0,
        behind: 0,
        can_auto_sync: false,
        warnings: Vec::new(),
        last_sync_at: None,
    }
}

/// 生成同步预览。会执行 fetch（只读网络操作），不会修改本地文件。
pub fn preview(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    auth: Option<&GitAuth>,
    last_sync_at: Option<String>,
) -> Result<SyncPreview, AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    let mut preview = empty_preview(options);
    preview.configured = true;
    preview.remote_url = Some(options.remote_url.clone());
    preview.last_sync_at = last_sync_at;

    let repo_initialized = is_repository(root);
    preview.repo_initialized = repo_initialized;
    if let Some(reason) = merge_operation_in_progress(root) {
        preview
            .warnings
            .push(format!("{reason}，请先完成或中止后再同步"));
        return Ok(preview);
    }

    if !repo_initialized {
        preview.requires_init = true;
        preview.warnings.push(
            "当前笔记目录尚未初始化 Git；确认同步后将创建本地仓库并提交允许同步的文件".to_string(),
        );
    } else {
        let branch = current_branch(root);
        if let Some(current) = &branch {
            if current != &options.branch {
                preview.warnings.push(format!(
                    "当前分支为 {current}，与配置分支 {} 不一致，请先切换分支",
                    options.branch
                ));
                return Ok(preview);
            }
        }
    }

    let worktree = if repo_initialized {
        worktree_changes(root)?
    } else {
        scan_untracked_files(root)?
    };
    // 首次同步前的扫描有 5000 个文件上限；明确提示，避免用户误以为预览已列出全部文件。
    let scan_truncated = !repo_initialized && worktree.len() >= 5000;
    let mut blocked = Vec::new();
    let mut local_map: BTreeMap<String, SyncChange> = BTreeMap::new();
    for change in worktree {
        if is_blocked_path(&change.path)
            || change
                .old_path
                .as_deref()
                .map(is_blocked_path)
                .unwrap_or(false)
        {
            blocked.push(change.path);
            continue;
        }
        local_map.insert(change.path.clone(), change);
    }
    blocked.sort();
    blocked.dedup();
    if scan_truncated {
        preview.warnings.push(
            "本地文件超过 5000 个，预览仅列出前 5000 个；同步执行时会处理全部允许同步的文件"
                .to_string(),
        );
    }

    if repo_initialized {
        if let Ok(remote_info) = remote_info(&options.remote_url, auth) {
            preview.remote_empty = remote_info.is_empty;
        }
        if let Err(error) = fetch(root, &options.remote_url, auth) {
            preview.warnings.push(error.message.clone());
            return Ok(preview);
        }
        preview.remote_empty = remote_empty(root, &options.branch);
        let base = merge_base(root, &options.branch);
        if let Some(base) = base.as_deref() {
            for change in committed_changes(root, base)? {
                local_map.entry(change.path.clone()).or_insert(change);
            }
            let mut remote = remote_changes(root, base, &options.branch)?;
            for change in &mut remote {
                mark_binary(root, change);
            }
            preview.remote_changes = remote;
        } else if !preview.remote_empty && has_head(root) {
            preview
                .warnings
                .push("本地与远端没有共同历史，不能自动合并".to_string());
            preview.remote_changes = remote_all_files(root, &options.branch)?;
        } else if !preview.remote_empty && !has_head(root) {
            preview.warnings.push(
                "本地仓库尚无提交，远端已有内容；不能自动合并，请改用克隆方式或先手工处理"
                    .to_string(),
            );
            preview.remote_changes = remote_all_files(root, &options.branch)?;
        }
    } else {
        match remote_info(&options.remote_url, auth) {
            Ok(info) => {
                preview.remote_empty = info.is_empty;
                if !info.is_empty {
                    preview.warnings.push(
                        "远端仓库已有内容且本地尚未初始化 Git，不能自动合并；请改用克隆方式连接"
                            .to_string(),
                    );
                }
            }
            Err(error) => {
                preview
                    .warnings
                    .push(format!("无法连接远端仓库：{}", error.message));
                return Ok(preview);
            }
        }
    }

    preview.local_changes = local_map.into_values().collect();
    for change in &mut preview.local_changes {
        mark_binary(root, change);
    }
    preview.blocked_files = blocked;
    preview.conflicts =
        detect_conflicts(&preview.local_changes, &preview.remote_changes, resolutions);
    if !resolutions.is_empty() {
        preview
            .warnings
            .push(format!("已记录 {} 个冲突解决方案", resolutions.len()));
    }
    if let Some(reason) = merge_operation_in_progress(root) {
        preview.warnings.push(reason);
    }

    preview.ahead = if repo_initialized {
        ahead_behind(root, &options.branch).0
    } else {
        0
    };
    preview.behind = if repo_initialized {
        ahead_behind(root, &options.branch).1
    } else {
        0
    };
    preview.can_auto_sync = preview.conflicts.is_empty()
        && !preview
            .warnings
            .iter()
            .any(|warning| warning.contains("不能自动合并") || warning.contains("不一致"));
    Ok(preview)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), AppError> {
    if cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(
            ErrorCode::OperationCancelled,
            "同步已取消，本地数据未被修改",
        ));
    }
    Ok(())
}

fn commit_message(device: &str) -> String {
    format!(
        "{} {} {}",
        SYNC_COMMIT_PREFIX,
        device,
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    )
}

fn stage_local_changes(root: &Path) -> Result<Vec<String>, AppError> {
    let changes = worktree_changes(root)?;
    let mut staged = Vec::new();
    for change in changes {
        if is_blocked_path(&change.path) {
            continue;
        }
        let output = git(
            root,
            &["add", "-A", "--", &change.path],
            Duration::from_secs(30),
            None,
        )?;
        if !output.success {
            return Err(git_error("暂存本地变更失败", &output));
        }
        if let Some(old_path) = &change.old_path {
            let output = git(
                root,
                &["add", "-A", "--", old_path],
                Duration::from_secs(30),
                None,
            )?;
            if !output.success {
                return Err(git_error("暂存重命名旧路径失败", &output));
            }
        }
        staged.push(change.path);
    }
    Ok(staged)
}

fn commit_staged(root: &Path, device: &str) -> Result<bool, AppError> {
    let diff = git(
        root,
        &["diff", "--cached", "--quiet"],
        Duration::from_secs(30),
        None,
    )?;
    if diff.success {
        return Ok(false);
    }
    let message = commit_message(device);
    let output = git(
        root,
        &["commit", "-m", &message, "--no-verify"],
        Duration::from_secs(60),
        None,
    )?;
    if !output.success {
        return Err(git_error("创建本地同步提交失败", &output));
    }
    Ok(true)
}

fn push(root: &Path, branch: &str, auth: Option<&GitAuth>) -> Result<(), AppError> {
    let output = git(
        root,
        &["push", "origin", &format!("HEAD:{branch}")],
        NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success {
        let text = output.stderr.to_lowercase();
        if text.contains("non-fast-forward") || text.contains("rejected") {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "远端在同步期间有新提交，已停止推送，请重新预览",
            )
            .with_details(output.stderr.chars().take(2000).collect::<String>()));
        }
        return Err(git_error("推送到 Gitee 失败", &output));
    }
    Ok(())
}

/// 执行同步。调用方必须已获取仓库级互斥锁，并在 UI 层完成所有窗口 flush。
pub fn execute(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    cancel: &AtomicBool,
    auth: Option<&GitAuth>,
) -> Result<SyncResult, AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    check_cancel(cancel)?;
    let mut warnings = Vec::new();
    let mut result = SyncResult {
        success: false,
        initialized: false,
        committed: false,
        merged: false,
        pushed: false,
        pulled: 0,
        added: 0,
        modified: 0,
        deleted: 0,
        pushed_files: 0,
        message: String::new(),
        warnings: Vec::new(),
    };

    let initialized = ensure_repository(root, &options.branch)?;
    result.initialized = initialized;
    if let Some(current) = current_branch(root) {
        if current != options.branch {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                format!("当前分支为 {current}，与配置分支 {} 不一致", options.branch),
            ));
        }
    }
    if let Some(reason) = merge_operation_in_progress(root) {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            format!("{reason}，请先处理后再同步"),
        ));
    }

    let local_snapshot: Vec<SyncChange> = worktree_changes(root)?
        .into_iter()
        .filter(|change| !is_blocked_path(&change.path))
        .collect();
    for change in &local_snapshot {
        match change.kind.as_str() {
            "added" => result.added += 1,
            "deleted" => result.deleted += 1,
            _ => result.modified += 1,
        }
    }
    check_cancel(cancel)?;
    fetch(root, &options.remote_url, auth)?;
    check_cancel(cancel)?;

    let repository_empty = remote_empty(root, &options.branch);
    let base_before = merge_base(root, &options.branch);
    if !repository_empty && base_before.is_none() && has_head(root) {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "本地与远端没有共同历史，QuickNote 不会自动覆盖任何一方",
        ));
    }

    let staged = stage_local_changes(root)?;
    result.pushed_files = staged.len() as u32;
    result.committed = commit_staged(root, &options.device)?;
    check_cancel(cancel)?;

    if !repository_empty {
        let base = merge_base(root, &options.branch).or(base_before);
        let Some(base) = base else {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "无法计算本地与远端的共同历史",
            ));
        };
        let mut remote = remote_changes(root, &base, &options.branch)?;
        let local_committed = committed_changes(root, &base)?;
        let mut local_for_conflict = local_committed;
        for change in worktree_changes(root)? {
            if !is_blocked_path(&change.path) {
                local_for_conflict.push(change);
            }
        }
        let conflicts = detect_conflicts(&local_for_conflict, &remote, resolutions);
        if !conflicts.is_empty() {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                format!("检测到 {} 个冲突，已停止同步", conflicts.len()),
            )
            .with_details(
                conflicts
                    .iter()
                    .map(|change| change.path.clone())
                    .collect::<Vec<_>>()
                    .join("\n"),
            ));
        }
        let (ahead_now, behind) = ahead_behind(root, &options.branch);
        if behind > 0 {
            let mut args = if ahead_now == 0 {
                vec!["merge", "--ff-only"]
            } else {
                vec!["merge", "--no-ff", "--no-edit"]
            };
            if ahead_now > 0 && !resolutions.is_empty() {
                args.push("-X");
                args.push("ours");
            }
            let merge_target = format!("origin/{}", options.branch);
            args.push(&merge_target);
            let merge_output = git(root, &args, NETWORK_TIMEOUT, auth)?;
            if !merge_output.success {
                let _ = git(root, &["merge", "--abort"], Duration::from_secs(30), None);
                return Err(git_error(
                    "自动合并失败，已中止合并，本地提交保留",
                    &merge_output,
                ));
            }
            result.merged = true;
            result.pulled = remote.len() as u32;
            for change in &mut remote {
                mark_binary(root, change);
            }
        }
    }
    check_cancel(cancel)?;

    let (ahead_after, _) = ahead_behind(root, &options.branch);
    let needs_push = repository_empty || ahead_after > 0;
    if needs_push {
        push(root, &options.branch, auth)?;
        result.pushed = true;
    }

    let _ = fetch(root, &options.remote_url, auth);
    let local_head = git_best_effort(root, &["rev-parse", "HEAD"]);
    let remote_head = git_best_effort(root, &["rev-parse", &remote_ref(&options.branch)]);
    if local_head.is_some() && local_head != remote_head {
        warnings.push("同步完成后远端 HEAD 与本地不一致，请重新预览确认".to_string());
    }
    if !result.pushed && !result.merged && !result.committed {
        result.message = "已是最新，无需同步".to_string();
    } else {
        result.message = "同步完成".to_string();
    }
    result.success = true;
    result.warnings = warnings;
    Ok(result)
}

fn read_conflict_content(bytes: Option<Vec<u8>>) -> (Option<String>, bool) {
    let Some(bytes) = bytes else {
        return (None, false);
    };
    if looks_binary(&bytes) {
        return (None, true);
    }
    match String::from_utf8(bytes) {
        Ok(text) => {
            let text = if text.len() > MAX_CONFLICT_TEXT {
                text.chars().take(MAX_CONFLICT_TEXT).collect()
            } else {
                text
            };
            (Some(text), false)
        }
        Err(_) => (None, true),
    }
}

pub fn conflict_detail(root: &Path, branch: &str, path: &str) -> Result<ConflictDetail, AppError> {
    validate_relative(path)?;
    validate_branch(branch)?;
    if !is_repository(root) {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "当前笔记目录不是 Git 仓库",
        ));
    }
    let local_bytes = match std::fs::read(root.join(path)) {
        Ok(bytes) => Some(bytes),
        Err(_) => git_show_bytes(root, "HEAD", path)?,
    };
    let remote_bytes = git_show_bytes(root, &format!("origin/{branch}"), path)?;
    let base_bytes =
        merge_base(root, branch).and_then(|base| git_show_bytes(root, &base, path).ok().flatten());
    let (local_content, local_binary) = read_conflict_content(local_bytes);
    let (remote_content, remote_binary) = read_conflict_content(remote_bytes);
    let (base_content, base_binary) = read_conflict_content(base_bytes);
    Ok(ConflictDetail {
        path: path.to_string(),
        local_content,
        remote_content,
        base_content,
        is_binary: local_binary || remote_binary || base_binary || is_binary_extension(path),
        local_label: "本地版本".to_string(),
        remote_label: format!("远端 origin/{branch}"),
    })
}

pub fn remote_file_bytes(root: &Path, branch: &str, path: &str) -> Result<Vec<u8>, AppError> {
    validate_relative(path)?;
    git_show_bytes(root, &format!("origin/{branch}"), path)?.ok_or_else(|| {
        AppError::new(
            ErrorCode::GitMergeConflict,
            "远端不存在该文件，无法保留远端版本",
        )
    })
}

pub fn default_clone_parent(target: &Path) -> Result<PathBuf, AppError> {
    target
        .parent()
        .map(|parent| parent.to_path_buf())
        .ok_or_else(|| AppError::invalid_argument("目标目录缺少父目录"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_remote_urls() {
        assert!(validate_remote_url("https://gitee.com/owner/notes").is_ok());
        assert!(validate_remote_url("https://gitee.com/owner/notes.git").is_ok());
        assert!(validate_remote_url("http://gitee.com/owner/notes").is_err());
        assert!(validate_remote_url("https://token@gitee.com/owner/notes").is_err());
        assert!(validate_remote_url("https://github.com/owner/notes").is_err());
        assert!(validate_remote_url("https://gitee.com/owner").is_err());
        assert!(validate_remote_url("ssh://git@gitee.com/owner/notes").is_err());
    }

    #[test]
    fn validates_sync_remote_urls() {
        assert!(validate_sync_remote_url("https://gitee.com/owner/notes").is_ok());
        assert!(validate_sync_remote_url("https://github.com/owner/notes.git").is_ok());
        assert!(validate_sync_remote_url("https://token@github.com/owner/notes").is_err());
        assert!(validate_sync_remote_url("https://github.com/owner").is_err());
        assert!(validate_sync_remote_url("http://github.com/owner/notes").is_err());
        assert!(validate_sync_remote_url("https://example.com/owner/notes").is_err());
    }

    #[test]
    fn validates_branches() {
        assert!(validate_branch("main").is_ok());
        assert!(validate_branch("feature/sync-v2").is_ok());
        assert!(validate_branch("").is_err());
        assert!(validate_branch("../evil").is_err());
        assert!(validate_branch("bad branch").is_err());
        assert!(validate_branch("refs.lock").is_err());
    }

    #[test]
    fn parses_status_v2_entries() {
        let output = "1 .M N... 100644 100644 100644 abc abc note.md\0? Inbox/new.md\0";
        let parsed = parse_status_v2(output);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].path, "note.md");
        assert_eq!(parsed[0].kind, "modified");
        assert_eq!(parsed[1].kind, "added");
    }

    #[test]
    fn parses_rename_in_status_v2() {
        let output = "2 R. N... 100644 100644 100644 abc abc R100 new.md\0old.md\0";
        let parsed = parse_status_v2(output);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].kind, "renamed");
        assert_eq!(parsed[0].path, "new.md");
        assert_eq!(parsed[0].old_path.as_deref(), Some("old.md"));
    }

    #[test]
    fn blocks_sensitive_paths() {
        assert!(is_blocked_path(".env"));
        assert!(is_blocked_path("Inbox/.env"));
        assert!(is_blocked_path("logs/app.log"));
        assert!(is_blocked_path(".quicknote/cache.json"));
        assert!(is_blocked_path("token.key"));
        assert!(is_blocked_path("notes.md.tmp"));
        assert!(!is_blocked_path("Inbox/note.md"));
        assert!(!is_blocked_path("assets/images/a.png"));
    }

    #[test]
    fn detects_conflicts_and_honours_resolutions() {
        let local = vec![SyncChange {
            path: "note.md".to_string(),
            kind: "modified".to_string(),
            direction: "local-to-remote".to_string(),
            is_binary: false,
            old_path: None,
        }];
        let remote = vec![SyncChange {
            path: "note.md".to_string(),
            kind: "modified".to_string(),
            direction: "remote-to-local".to_string(),
            is_binary: false,
            old_path: None,
        }];
        assert_eq!(
            detect_conflicts(&local, &remote, &Resolutions::new()).len(),
            1
        );
        let mut resolved = Resolutions::new();
        resolved.insert("note.md".to_string(), Resolution::Local);
        assert_eq!(detect_conflicts(&local, &remote, &resolved).len(), 0);
    }

    #[test]
    fn commit_message_has_no_body() {
        let message = commit_message("HOME-PC");
        assert!(message.starts_with(SYNC_COMMIT_PREFIX));
        assert!(message.contains("HOME-PC"));
        assert!(!message.contains("笔记正文"));
    }

    use std::fs;
    use std::sync::atomic::AtomicBool;

    fn test_git() -> bool {
        runner::run_git(
            &std::env::temp_dir(),
            &["--version"],
            Duration::from_secs(5),
        )
        .map(|output| output.success)
        .unwrap_or(false)
    }

    fn run(repo: &Path, args: &[&str]) -> String {
        let output = runner::run_git(repo, args, Duration::from_secs(60)).expect("执行 Git");
        assert!(output.success, "Git {args:?} 失败：{}", output.stderr);
        output.stdout.trim().to_string()
    }

    fn init_repo(path: &Path) {
        fs::create_dir_all(path).expect("创建仓库目录");
        run(path, &["init", "-b", "main"]);
        run(path, &["config", "user.name", "QuickNote Test"]);
        run(path, &["config", "user.email", "quicknote@test.local"]);
    }

    fn init_bare(path: &Path) {
        let parent = path.parent().expect("bare 父目录");
        let path_text = display_path(path);
        run(
            parent,
            &["init", "--bare", "--initial-branch=main", &path_text],
        );
    }

    fn clone_work(remote: &Path, target: &Path) {
        let parent = target.parent().expect("clone 父目录");
        run(
            parent,
            &["clone", &display_path(remote), &display_path(target)],
        );
        run(target, &["config", "user.name", "Remote Device"]);
        run(target, &["config", "user.email", "remote@test.local"]);
    }

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("创建父目录");
        }
        fs::write(path, content).expect("写入文件");
    }

    fn commit_all(repo: &Path, message: &str) {
        run(repo, &["add", "-A"]);
        run(repo, &["commit", "-m", message, "--no-verify"]);
    }

    fn push_main(repo: &Path) {
        run(repo, &["push", "origin", "main"]);
    }

    fn options(remote: &Path) -> SyncOptions {
        SyncOptions {
            remote_url: display_path(remote),
            branch: "main".to_string(),
            device: "TEST-PC".to_string(),
        }
    }

    fn do_sync(
        root: &Path,
        remote: &Path,
        resolutions: &Resolutions,
    ) -> Result<SyncResult, AppError> {
        let cancel = AtomicBool::new(false);
        execute(root, &options(remote), resolutions, &cancel, None)
    }

    fn do_preview(root: &Path, remote: &Path) -> SyncPreview {
        preview(root, &options(remote), &Resolutions::new(), None, None).expect("生成预览")
    }

    fn bare_file(remote: &Path, path: &str) -> Option<String> {
        let output = runner::run_git(
            remote,
            &[
                "--git-dir",
                &display_path(remote),
                "show",
                &format!("main:{path}"),
            ],
            Duration::from_secs(30),
        )
        .expect("读取 bare 文件");
        output.success.then_some(output.stdout)
    }

    #[test]
    fn sync_initializes_and_pushes_local_notes() {
        if !test_git() {
            eprintln!("Git 不可用，跳过");
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        fs::create_dir_all(&root).expect("本地目录");
        write(&root.join("Inbox/a.md"), "# A\n");
        write(&root.join(".env"), "SECRET=1\n");

        let result = do_sync(&root, &remote, &Resolutions::new()).expect("首次同步");
        assert!(result.success && result.initialized && result.pushed);
        assert_eq!(bare_file(&remote, "Inbox/a.md").as_deref(), Some("# A\n"));
        assert!(bare_file(&remote, ".env").is_none());
        assert!(root.join(".env").exists());

        let second = do_sync(&root, &remote, &Resolutions::new()).expect("重复同步");
        assert!(!second.committed && !second.pushed);
        assert!(second.message.contains("已是最新"));
    }

    #[test]
    fn sync_pulls_remote_and_merges_different_files() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/base.md"), "# base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);

        clone_work(&remote, &root);
        write(&root.join("Inbox/local.md"), "local\n");
        write(&work.join("Inbox/remote.md"), "remote\n");
        commit_all(&work, "remote update");
        push_main(&work);

        let result = do_sync(&root, &remote, &Resolutions::new()).expect("同步");
        assert!(result.success && result.merged);
        assert_eq!(
            bare_file(&remote, "Inbox/local.md").as_deref(),
            Some("local\n")
        );
        assert!(root.join("Inbox/remote.md").exists());
    }

    #[test]
    fn sync_propagates_remote_delete_and_local_delete() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/gone.md"), "# gone\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);

        clone_work(&remote, &root);
        fs::remove_file(root.join("Inbox/gone.md")).expect("本地删除");
        let local_result = do_sync(&root, &remote, &Resolutions::new()).expect("本地删除同步");
        assert!(local_result.success);
        assert!(bare_file(&remote, "Inbox/gone.md").is_none());

        let work2 = temp.path().join("work2");
        clone_work(&remote, &work2);
        write(&work2.join("Inbox/remote-delete.md"), "x\n");
        commit_all(&work2, "add file");
        push_main(&work2);
        let _ = do_sync(&root, &remote, &Resolutions::new()).expect("拉取新增");
        assert!(root.join("Inbox/remote-delete.md").exists());
        fs::remove_file(work2.join("Inbox/remote-delete.md")).expect("远端删除");
        commit_all(&work2, "remote delete");
        push_main(&work2);
        let pull = do_sync(&root, &remote, &Resolutions::new()).expect("拉取删除");
        assert!(pull.success);
        assert!(!root.join("Inbox/remote-delete.md").exists());
    }

    #[test]
    fn same_file_conflict_blocks_and_preserves_local_data() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/conflict.md"), "# base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);

        clone_work(&remote, &root);
        write(&root.join("Inbox/conflict.md"), "# local edit\n");
        write(&work.join("Inbox/conflict.md"), "# remote edit\n");
        commit_all(&work, "remote edit");
        push_main(&work);

        let preview = do_preview(&root, &remote);
        assert_eq!(preview.conflicts.len(), 1);
        assert!(!preview.can_auto_sync);
        let error = do_sync(&root, &remote, &Resolutions::new()).expect_err("必须阻止冲突");
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert_eq!(
            fs::read_to_string(root.join("Inbox/conflict.md")).expect("读取本地"),
            "# local edit\n"
        );
    }

    #[test]
    fn local_win_resolution_merges_and_pushes() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/conflict.md"), "# base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        write(&root.join("Inbox/conflict.md"), "# local wins\n");
        write(&work.join("Inbox/conflict.md"), "# remote edit\n");
        commit_all(&work, "remote edit");
        push_main(&work);

        let mut resolutions = Resolutions::new();
        resolutions.insert("Inbox/conflict.md".to_string(), Resolution::Local);
        let result = do_sync(&root, &remote, &resolutions).expect("按本地版本解决");
        assert!(result.success);
        assert_eq!(
            bare_file(&remote, "Inbox/conflict.md").as_deref(),
            Some("# local wins\n")
        );
    }

    #[test]
    fn binary_conflict_is_flagged() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("assets/a.png"), "base");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        write(&root.join("assets/a.png"), "local-binary");
        write(&work.join("assets/a.png"), "remote-binary");
        commit_all(&work, "remote binary");
        push_main(&work);

        let preview = do_preview(&root, &remote);
        assert_eq!(preview.conflicts.len(), 1);
        assert!(preview.conflicts[0].is_binary);
    }

    #[test]
    fn sensitive_and_untracked_files_are_preserved_but_not_synced() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join("Inbox/note.md"), "# note\n");
        write(&root.join(".env"), "TOKEN=secret\n");
        write(&root.join("app.log"), "log\n");
        write(&root.join("draft.tmp"), "tmp\n");

        let result = do_sync(&root, &remote, &Resolutions::new()).expect("同步");
        assert!(result.success);
        assert!(bare_file(&remote, "Inbox/note.md").is_some());
        assert!(bare_file(&remote, ".env").is_none());
        assert!(bare_file(&remote, "app.log").is_none());
        assert!(bare_file(&remote, "draft.tmp").is_none());
        assert!(root.join(".env").exists());
    }

    #[test]
    fn refuses_merge_in_progress() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        std::fs::create_dir_all(root.join(".git")).expect("git dir");
        write(&root.join(".git/MERGE_HEAD"), "deadbeef\n");
        write(&root.join("Inbox/note.md"), "# note\n");
        let preview = do_preview(&root, &remote);
        assert!(!preview.can_auto_sync);
        assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
        assert!(root.join("Inbox/note.md").exists());
    }

    #[test]
    fn refuses_unrelated_histories() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("remote.md"), "remote\n");
        commit_all(&work, "remote base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        init_repo(&root);
        write(&root.join("local.md"), "local\n");
        commit_all(&root, "local base");

        let preview = do_preview(&root, &remote);
        assert!(!preview.can_auto_sync);
        assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
        assert!(root.join("local.md").exists());
        assert_eq!(bare_file(&remote, "remote.md").as_deref(), Some("remote\n"));
    }

    #[test]
    fn ignores_parent_repository_as_workspace() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let parent = temp.path().join("parent");
        init_repo(&parent);
        let notes = parent.join("notes");
        fs::create_dir_all(&notes).expect("创建笔记目录");
        assert!(is_repository(&parent));
        // 笔记目录位于其他仓库内时，不能把父仓库当作笔记仓库操作。
        assert!(!is_repository(&notes));
    }

    #[test]
    fn preview_blocks_local_repo_without_commits_when_remote_has_content() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/remote.md"), "remote\n");
        commit_all(&work, "remote base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);

        init_repo(&root);
        write(&root.join("Inbox/local.md"), "local\n");
        let preview = do_preview(&root, &remote);
        assert!(!preview.can_auto_sync);
        assert!(preview
            .warnings
            .iter()
            .any(|warning| warning.contains("不能自动合并")));
        assert!(preview
            .remote_changes
            .iter()
            .any(|change| change.path == "Inbox/remote.md"));

        let error = do_sync(&root, &remote, &Resolutions::new()).expect_err("必须阻止同步");
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert!(root.join("Inbox/local.md").exists());
    }

    #[test]
    fn clone_requires_empty_target_and_valid_remote() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/note.md"), "# note\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);

        let target = temp.path().join("clone");
        clone_repository(
            temp.path(),
            &display_path(&remote),
            &target,
            Some("main"),
            None,
        )
        .expect("克隆成功");
        assert!(target.join("Inbox/note.md").exists());

        let non_empty = temp.path().join("non-empty");
        fs::create_dir_all(&non_empty).expect("目录");
        write(&non_empty.join("existing.md"), "keep\n");
        assert!(clone_repository(
            temp.path(),
            &display_path(&remote),
            &non_empty,
            Some("main"),
            None
        )
        .is_err());
        assert!(non_empty.join("existing.md").exists());
    }

    #[test]
    fn remote_info_reports_empty_and_branches() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        init_bare(&remote);
        let empty = remote_info(&display_path(&remote), None).expect("空仓库信息");
        assert!(empty.is_empty);
        assert!(empty.branches.is_empty());

        let work = temp.path().join("work");
        init_repo(&work);
        write(&work.join("note.md"), "# note\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        let info = remote_info(&display_path(&remote), None).expect("仓库信息");
        assert!(!info.is_empty);
        assert_eq!(info.default_branch.as_deref(), Some("main"));
        assert!(info.branches.contains(&"main".to_string()));
    }

    #[test]
    fn cancel_and_network_failure_preserve_local_data() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join("Inbox/note.md"), "# note\n");

        let cancel = AtomicBool::new(true);
        let error = execute(&root, &options(&remote), &Resolutions::new(), &cancel, None)
            .expect_err("取消必须失败");
        assert_eq!(error.code, ErrorCode::OperationCancelled);
        assert!(root.join("Inbox/note.md").exists());

        let missing = temp.path().join("missing.git");
        let error = do_sync(&root, &missing, &Resolutions::new()).expect_err("网络失败");
        assert!(matches!(
            error.code,
            ErrorCode::GitNetworkError | ErrorCode::InternalError
        ));
        assert!(root.join("Inbox/note.md").exists());
    }

    #[test]
    fn remote_delete_blocks_local_modification() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/delete-vs-edit.md"), "# base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        write(&root.join("Inbox/delete-vs-edit.md"), "# local edit\n");
        fs::remove_file(work.join("Inbox/delete-vs-edit.md")).expect("远端删除");
        commit_all(&work, "remote delete");
        push_main(&work);

        let preview = do_preview(&root, &remote);
        assert_eq!(preview.conflicts.len(), 1);
        assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
        assert_eq!(
            fs::read_to_string(root.join("Inbox/delete-vs-edit.md")).expect("本地内容"),
            "# local edit\n"
        );
    }

    #[test]
    fn conflict_detail_returns_local_remote_and_base_versions() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/detail.md"), "# base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        write(&root.join("Inbox/detail.md"), "# local\n");
        write(&work.join("Inbox/detail.md"), "# remote\n");
        commit_all(&work, "remote edit");
        push_main(&work);
        let _ = do_preview(&root, &remote);
        let detail = conflict_detail(root.as_path(), "main", "Inbox/detail.md").expect("冲突详情");
        assert_eq!(detail.local_content.as_deref(), Some("# local\n"));
        assert_eq!(detail.remote_content.as_deref(), Some("# remote\n"));
        assert_eq!(detail.base_content.as_deref(), Some("# base\n"));
        assert!(!detail.is_binary);
    }

    #[test]
    fn preview_lists_files_before_repository_initialization() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        fs::create_dir_all(root.join("Inbox")).expect("目录");
        write(&root.join("Inbox/first.md"), "# first\n");
        write(&root.join(".env"), "SECRET=1\n");
        let preview = do_preview(&root, &remote);
        assert!(preview.requires_init);
        assert!(preview
            .local_changes
            .iter()
            .any(|change| change.path == "Inbox/first.md"));
        assert!(!preview
            .local_changes
            .iter()
            .any(|change| change.path == ".env"));
    }

    #[test]
    fn preview_reports_local_delete() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("Inbox/delete.md"), "# delete\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        fs::remove_file(root.join("Inbox/delete.md")).expect("删除");
        let preview = do_preview(&root, &remote);
        assert!(preview
            .local_changes
            .iter()
            .any(|change| change.kind == "deleted" && change.path == "Inbox/delete.md"));
        let result = do_sync(&root, &remote, &Resolutions::new()).expect("删除同步");
        assert!(result.success);
        assert!(bare_file(&remote, "Inbox/delete.md").is_none());
    }
}

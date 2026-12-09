use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::dto::{ConflictDetail, RemoteInfo, SyncChange, SyncPreview, SyncResult};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, display_path, validate_relative};
use crate::git::auth::GitAuth;
use crate::git::runner::{self, GitOutput};

use super::{payload, review_index, scope, tree_paths};

pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
pub const CLONE_TIMEOUT: Duration = Duration::from_secs(300);
pub const SYNC_COMMIT_PREFIX: &str = "QuickNote sync:";
const MAX_CONFLICT_TEXT: usize = 2 * 1024 * 1024;
const DEFAULT_IGNORE: &str = concat!(
    "# QuickNote 本地数据（不应提交）\n",
    "/.quicknote/*\n",
    "!/.quicknote/workspace.json\n",
    ".quicknote-tmp-*\n",
    "*.tmp\n",
    "*.log\n",
    ".env\n",
    "*.key\n",
    "*.pem\n",
);

#[derive(Debug, Clone)]
pub struct SyncOptions {
    pub remote_url: String,
    pub branch: String,
    pub device: String,
    pub binding_revision: Option<String>,
    pub folders: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Local,
    Remote,
    Both,
    Merged,
    Reviewed { revision: String },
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
        if parsed.port().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
            return Err(AppError::invalid_argument("仓库地址不能包含查询参数或片段"));
        }
        let segments: Vec<_> = parsed
            .path_segments()
            .map(|segments| segments.filter(|segment| !segment.is_empty()).collect())
            .unwrap_or_default();
        if segments.len() != 2 || !repository_segments(&segments) {
            return Err(AppError::invalid_argument(
                "Gitee 仓库地址必须包含 owner/repo",
            ));
        }
        return Ok(());
    }
    // 自动化测试使用本地 bare remote；发布版默认不允许本地路径远端。
    if cfg!(debug_assertions) {
        let path = trimmed.strip_prefix("file://").unwrap_or(trimmed);
        let candidate = Path::new(path);
        if candidate.is_absolute() {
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
    if trimmed.starts_with("https://")
        && !trimmed
            .chars()
            .any(|value| value.is_control() || value.is_whitespace())
    {
        let parsed = url::Url::parse(trimmed).map_err(|error| {
            AppError::invalid_argument("远端仓库地址格式无效").with_details(error.to_string())
        })?;
        if parsed.host_str() == Some("github.com")
            && parsed.port().is_none()
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.query().is_none()
            && parsed.fragment().is_none()
        {
            let segments: Vec<_> = parsed
                .path_segments()
                .map(|segments| segments.filter(|segment| !segment.is_empty()).collect())
                .unwrap_or_default();
            if segments.len() == 2 && repository_segments(&segments) {
                return Ok(());
            }
        }
    }
    if cfg!(debug_assertions) && trimmed.starts_with("http://127.0.0.1:") {
        if let Ok(parsed) = url::Url::parse(trimmed) {
            let segments: Vec<_> = parsed.path_segments().into_iter().flatten().collect();
            if parsed.host_str() == Some("127.0.0.1")
                && parsed.port().is_some()
                && parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.query().is_none()
                && parsed.fragment().is_none()
                && segments.len() == 2
                && repository_segments(&segments)
            {
                return Ok(());
            }
        }
    }
    Err(AppError::invalid_argument(
        "只支持 Gitee/GitHub HTTPS 或调试本地的仓库地址",
    ))
}

fn repository_segments(segments: &[&str]) -> bool {
    segments.iter().all(|segment| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && *segment != "."
            && *segment != ".."
    })
}

pub fn validate_branch(branch: &str) -> Result<(), AppError> {
    let trimmed = branch.trim();
    if trimmed != branch || trimmed.is_empty() || trimmed.len() > 128 {
        return Err(AppError::invalid_argument("分支名称无效"));
    }
    if trimmed.starts_with(['.', '-'])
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
    let details = format!("code={:?} timed_out={}", output.code, output.timed_out);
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
    if !output.success || output.truncated {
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
    let output = runner::run_git_bytes_input(
        root,
        &["show", "--no-textconv", &spec],
        Duration::from_secs(30),
        None,
        None,
        64 * 1024 * 1024,
    )?;
    if !output.success {
        return Ok(None);
    }
    if output.truncated {
        return Err(AppError::invalid_argument("Git 文件超出冲突查看上限"));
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
    format!("refs/quicknote/remote/{branch}")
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
    match OpenOptions::new().create_new(true).write(true).open(path) {
        Ok(mut output) => {
            output.write_all(DEFAULT_IGNORE.as_bytes())?;
            output.sync_all()?;
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    Ok(())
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
    ensure_identity(root)?;
    log::info!("已初始化本地 Git 仓库，分支 {branch}");
    Ok(true)
}

fn remote_heads(
    cwd: &Path,
    url: &str,
    auth: Option<&GitAuth>,
) -> Result<BTreeMap<String, String>, AppError> {
    let output = git(
        cwd,
        &["ls-remote", "--heads", "--", url],
        NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("无法完整读取远端分支", &output));
    }
    let mut heads = BTreeMap::new();
    for line in output.stdout.lines() {
        let (head, branch) = line.split_once('\t').ok_or_else(stale_preview)?;
        let branch = branch
            .strip_prefix("refs/heads/")
            .ok_or_else(stale_preview)?;
        if !matches!(head.len(), 40 | 64) || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(stale_preview());
        }
        heads.insert(branch.to_string(), head.to_string());
    }
    Ok(heads)
}

fn fetch(
    root: &Path,
    options: &SyncOptions,
    auth: Option<&GitAuth>,
    previous: Option<&str>,
) -> Result<Option<String>, AppError> {
    let heads = remote_heads(root, &options.remote_url, auth)?;
    let sync_ref = remote_ref(&options.branch);
    let Some(expected) = heads.get(&options.branch) else {
        if !heads.is_empty() {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "绑定分支在远端不存在，请检查仓库和分支后重新预览",
            ));
        }
        git_ok(
            root,
            &["update-ref", "-d", &sync_ref],
            Duration::from_secs(15),
            None,
        )?;
        return Ok(None);
    };
    let mapping = format!("+refs/heads/{}:{sync_ref}", options.branch);
    let output = git(
        root,
        &[
            "fetch",
            "--atomic",
            "--no-tags",
            "--no-write-fetch-head",
            "--refmap=",
            "--",
            &options.remote_url,
            &mapping,
        ],
        NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success {
        return Err(git_error("获取绑定的远端分支失败", &output));
    }
    let fetched = observed_remote_head(root, &options.branch);
    if fetched.as_ref() != Some(expected) {
        if let Some(unreviewed) = fetched
            .as_deref()
            .filter(|current| Some(*current) != previous)
        {
            revert_rejected_remote_ref(root, &options.branch, unreviewed, previous)?;
        }
        return Err(stale_preview());
    }
    Ok(Some(expected.clone()))
}

fn revert_rejected_remote_ref(
    root: &Path,
    branch: &str,
    rejected: &str,
    previous: Option<&str>,
) -> Result<(), AppError> {
    let tracking_ref = remote_ref(branch);
    let args = if let Some(previous) = previous.filter(|old| *old != rejected) {
        vec!["update-ref", &tracking_ref, previous, rejected]
    } else {
        vec!["update-ref", "-d", &tracking_ref, rejected]
    };
    git_ok(root, &args, Duration::from_secs(15), None)?;
    Ok(())
}

pub fn remote_info(url: &str, auth: Option<&GitAuth>) -> Result<RemoteInfo, AppError> {
    validate_sync_remote_url(url)?;
    let cwd = std::env::temp_dir();
    let branches: Vec<_> = remote_heads(&cwd, url, auth)?.into_keys().collect();
    let head = git(
        &cwd,
        &["ls-remote", "--symref", "--", url, "HEAD"],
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
    validate_sync_remote_url(url)?;
    if let Some(branch) = branch {
        validate_branch(branch)?;
    }
    match std::fs::symlink_metadata(target) {
        Ok(metadata) if !metadata.is_dir() || crate::services::wiki_model::wiki_link(&metadata) => {
            return Err(AppError::invalid_argument("克隆目标必须是普通目录"));
        }
        Ok(_) if std::fs::read_dir(target)?.next().is_some() => {
            return Err(AppError::invalid_argument(
                "目标目录不是空目录，QuickNote 不会覆盖已有文件",
            ));
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    if !parent.is_dir() {
        return Err(AppError::invalid_argument("克隆目标父目录不存在"));
    }
    let target_text = display_path(target);
    payload::validate_repository_config(parent)?;
    let mut args = vec![
        "clone",
        "--origin",
        "origin",
        "--no-checkout",
        "--no-tags",
        "--single-branch",
        "--no-hardlinks",
    ];
    if let Some(branch) = branch {
        args.push("--branch");
        args.push(branch);
    }
    args.push("--");
    args.push(url);
    args.push(&target_text);
    let output = git(parent, &args, CLONE_TIMEOUT, auth)?;
    if !output.success {
        return Err(git_error("克隆远端仓库失败", &output));
    }
    if !target.join(".git").is_dir() {
        return Err(AppError::new(
            ErrorCode::IoError,
            "克隆完成但未找到 Git 仓库",
        ));
    }
    payload::validate_repository_config(target)?;
    if let Some(head) = git_best_effort(target, &["rev-parse", "--verify", "HEAD"]) {
        payload::validate_history(target, &head, None)?;
        tree_paths::require_unaliased_tree(target, &head)?;
        git_ok(
            target,
            &[
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "--",
                ".",
            ],
            CLONE_TIMEOUT,
            None,
        )?;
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
    if !output.success || output.truncated {
        return Err(git_error("读取本地变更失败", &output));
    }
    let mut changes = parse_status_v2(&output.stdout);
    if root.join(payload::IDENTITY_PATH).exists()
        && !changes
            .iter()
            .any(|change| change.path == payload::IDENTITY_PATH)
        && git_best_effort(root, &["ls-files", "--", payload::IDENTITY_PATH]).is_none()
    {
        changes.push(added_file(payload::IDENTITY_PATH.to_string()));
    }
    Ok(changes)
}

fn added_file(path: String) -> SyncChange {
    SyncChange {
        path,
        kind: "added".to_string(),
        direction: "local-to-remote".to_string(),
        is_binary: false,
        old_path: None,
    }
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
    if !output.success || output.truncated {
        return Err(git_error("读取本地提交差异失败", &output));
    }
    Ok(parse_name_status(&output.stdout))
}

fn remote_changes(
    root: &Path,
    base: &str,
    branch: &str,
    selected_folders: bool,
) -> Result<Vec<SyncChange>, AppError> {
    let renames = if selected_folders {
        "--no-renames"
    } else {
        "-M"
    };
    let output = git(
        root,
        &[
            "diff",
            "--name-status",
            "-z",
            renames,
            base,
            &remote_ref(branch),
        ],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("读取远端差异失败", &output));
    }
    let mut changes = parse_name_status(&output.stdout);
    for change in &mut changes {
        change.direction = "remote-to-local".to_string();
    }
    Ok(changes)
}

fn remote_folders(root: &Path, revision: &str) -> Result<Vec<String>, AppError> {
    let output = runner::run_git_bytes(
        root,
        &["ls-tree", "-r", "-d", "--name-only", "-z", revision],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(AppError::invalid_argument("无法完整读取远端文件夹"));
    }
    let paths = std::str::from_utf8(&output.stdout)
        .map_err(|_| AppError::invalid_argument("远端文件夹名称不是有效的 UTF-8"))?;
    Ok(paths
        .split_terminator('\0')
        .filter(|path| scope::selectable_folder(path))
        .map(str::to_string)
        .collect())
}

/// 待推送提交在远端保留完整历史。即使后续提交撤销了范围外改动，也不能上传这些历史版本。
fn outgoing_history_is_in_scope(
    root: &Path,
    local: &str,
    remote: Option<&str>,
    folders: &[String],
) -> Result<bool, AppError> {
    let mut args = vec![
        "log",
        "--format=",
        "--name-only",
        "--no-renames",
        "--diff-merges=combined",
        "-z",
        local,
    ];
    if let Some(remote) = remote {
        args.extend(["--not", remote]);
    }
    args.push("--");
    let output = git(root, &args, Duration::from_secs(30), None)?;
    if !output.success || output.truncated {
        return Err(git_error("无法核对待推送提交的同步目录", &output));
    }
    Ok(output
        .stdout
        .split('\0')
        .filter(|path| !path.is_empty())
        .all(|path| scope::includes(Some(folders), path)))
}

pub(crate) fn verify_pending_scope(root: &Path, folders: &[String]) -> Result<(), AppError> {
    // Use the last fetched tip to protect local history while changing checkout.
    // Preview always refreshes the bound branch before any push.
    if let Some((head, remote)) = local_head(root)
        .zip(current_branch(root).and_then(|branch| observed_remote_head(root, &branch)))
    {
        if !outgoing_history_is_in_scope(root, &head, Some(&remote), folders)? {
            return Err(out_of_scope());
        }
    }
    Ok(())
}

fn remote_all_files(root: &Path, branch: &str) -> Result<Vec<SyncChange>, AppError> {
    let output = git(
        root,
        &["ls-tree", "-r", "--name-only", "-z", &remote_ref(branch)],
        Duration::from_secs(30),
        None,
    )?;
    if !output.success || output.truncated {
        return Err(git_error("无法完整读取远端文件", &output));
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
    for path in std::iter::once(change.path.as_str()).chain(change.old_path.as_deref()) {
        if let Ok(Some(bytes)) = payload::worktree_bytes(root, path, MAX_CONFLICT_TEXT) {
            change.is_binary = looks_binary(&bytes);
            break;
        }
    }
}

/// 不应提交到笔记仓库的文件。
use payload::is_blocked_path;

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
        for entry in std::fs::read_dir(current)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.eq_ignore_ascii_case(".git") || name == "node_modules" {
                continue;
            }
            // 不跟随符号链接，避免预览扫描到工作区外的目标。
            let metadata = std::fs::symlink_metadata(&path)?;
            if crate::services::wiki_model::wiki_link(&metadata) {
                continue;
            }
            let relative = path
                .strip_prefix(base)
                .map(|value| value.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            if relative.is_empty() {
                continue;
            }
            if metadata.is_dir() {
                // Published Wiki paths are checked as individual files; do not skip the namespace.
                if is_blocked_path(&relative)
                    && name != ".quicknote-wiki"
                    && relative != ".quicknote"
                    && !relative.split('/').any(|part| part == ".quicknote-wiki")
                {
                    continue;
                }
                walk(base, &path, output)?;
            } else if metadata.is_file() && !is_blocked_path(&relative) {
                output.push(added_file(relative));
            }
            if output.len() > 5000 {
                return Err(AppError::invalid_argument(
                    "首次同步超过 5000 个文件，无法完整确认；请缩小范围或用受审 Git 提交初始化。",
                ));
            }
        }
        Ok(())
    }

    let mut output = Vec::new();
    walk(root, root, &mut output)?;
    output.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(output)
}

fn initial_pull_target_is_empty(root: &Path, staged: Option<&Path>) -> Result<bool, AppError> {
    let root_metadata = std::fs::symlink_metadata(root)?;
    if !root_metadata.is_dir() || crate::services::wiki_model::wiki_link(&root_metadata) {
        return Ok(false);
    }
    if let Some(staged) = staged {
        if staged.parent() != Some(root)
            || !staged
                .file_name()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|name| name.starts_with(".quicknote-first-pull-"))
        {
            return Ok(false);
        }
        let metadata = std::fs::symlink_metadata(staged)?;
        if !metadata.is_dir() || crate::services::wiki_model::wiki_link(&metadata) {
            return Ok(false);
        }
    }
    let mut entries = std::fs::read_dir(root)?.filter(|entry| {
        !entry
            .as_ref()
            .is_ok_and(|entry| Some(entry.path().as_path()) == staged)
    });
    let Some(entry) = entries.next().transpose()? else {
        return Ok(true);
    };
    if entries.next().transpose()?.is_some() || entry.file_name() != ".quicknote" {
        return Ok(false);
    }
    let metadata = std::fs::symlink_metadata(entry.path())?;
    if !metadata.is_dir() || crate::services::wiki_model::wiki_link(&metadata) {
        return Ok(false);
    }
    let mut metadata_entries = std::fs::read_dir(entry.path())?;
    let Some(marker) = metadata_entries.next().transpose()? else {
        return Ok(false);
    };
    let metadata = std::fs::symlink_metadata(marker.path())?;
    Ok(marker.file_name() == "workspace.json"
        && metadata.is_file()
        && !crate::services::wiki_model::wiki_link(&metadata)
        && metadata_entries.next().transpose()?.is_none())
}

pub(crate) fn validate_initial_pull_target(
    root: &Path,
    staged: Option<&Path>,
    expected_root_identity: &str,
    expected_marker_revision: Option<&str>,
) -> Result<(), AppError> {
    if directory_identity(root)? != expected_root_identity
        || !initial_pull_target_is_empty(root, staged)?
        || payload::worktree_revision(root, payload::IDENTITY_PATH)?.as_deref()
            != expected_marker_revision
    {
        return Err(stale_preview());
    }
    Ok(())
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
        initial_pull: false,
        available_folders: Vec::new(),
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
        revision: None,
    }
}

fn stale_preview() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "同步预览已过期，工作区或绑定的远端分支已变化，请重新预览后确认。",
    )
}

fn append_revision(hash: &mut Sha256, field: &str) {
    hash.update((field.len() as u64).to_le_bytes());
    hash.update(field.as_bytes());
}

fn local_head(root: &Path) -> Option<String> {
    git_best_effort(root, &["rev-parse", "--verify", "HEAD"])
}

fn observed_remote_head(root: &Path, branch: &str) -> Option<String> {
    git_best_effort(root, &["rev-parse", "--verify", &remote_ref(branch)])
}

fn check_remote_lineage(root: &Path, remote: &str, branch: &str) -> Result<(), AppError> {
    let Some(local) = payload::worktree_bytes(root, payload::IDENTITY_PATH, 64 * 1024)? else {
        return Ok(());
    };
    let local_lineage = payload::lineage(&local)?;
    let remote_identity = git_show_bytes(root, remote, payload::IDENTITY_PATH)?;
    let conflict = if let Some(bytes) = remote_identity {
        payload::lineage(&bytes)? != local_lineage
    } else if let Some(base) = merge_base(root, branch) {
        git_show_bytes(root, &base, payload::IDENTITY_PATH)?.is_some()
    } else {
        false
    };
    if conflict {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "远端共享工作区身份已变化或删除，请核对绑定及远端历史；本地身份未改动。",
        ));
    }
    Ok(())
}

struct LocalApproval {
    root_identity: String,
    head: Option<String>,
    remote_head: Option<String>,
    index: Vec<u8>,
    files: review_index::ReviewedFiles,
    initial_checkout: Option<tempfile::TempDir>,
}

fn stageable(change: &SyncChange) -> bool {
    !is_blocked_path(&change.path) && !change.old_path.as_deref().is_some_and(is_blocked_path)
}

pub(crate) fn validate_folder_configuration(
    root: &Path,
    folders: Option<&[String]>,
) -> Result<(), AppError> {
    payload::validate_repository_config_for_scope(root, folders.is_some())?;
    if is_repository(root) {
        scope::validate_managed(root, folders)?;
    }
    Ok(())
}

fn change_is_in_scope(folders: Option<&[String]>, change: &SyncChange) -> bool {
    scope::includes(folders, &change.path)
        && change
            .old_path
            .as_deref()
            .is_none_or(|path| scope::includes(folders, path))
}

fn out_of_scope() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "本地有未同步的范围外文件或提交。请先将相关目录加入同步范围，或切换为全部目录后处理。",
    )
}

fn preview_revision(
    root: &Path,
    options: &SyncOptions,
    worktree: &[SyncChange],
    remote: Option<&str>,
    auth: Option<&GitAuth>,
    resolutions: &Resolutions,
    repo_initialized: bool,
) -> Result<(String, LocalApproval), AppError> {
    let root_identity = directory_identity(root)?;
    let head = repo_initialized.then(|| local_head(root)).flatten();
    let index = if repo_initialized {
        review_index::entries(root, None)?
    } else {
        Vec::new()
    };
    let files = worktree
        .iter()
        .filter(|change| {
            stageable(change) && change_is_in_scope(options.folders.as_deref(), change)
        })
        .flat_map(|change| std::iter::once(change.path.as_str()).chain(change.old_path.as_deref()))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|path| {
            payload::worktree_revision(root, path).map(|version| (path.to_string(), version))
        })
        .collect::<Result<review_index::ReviewedFiles, AppError>>()?;
    let mut hash = Sha256::new();
    append_revision(&mut hash, "quicknote-sync-v2");
    append_revision(&mut hash, &root_identity);
    append_revision(&mut hash, &options.remote_url);
    append_revision(&mut hash, &options.branch);
    append_revision(&mut hash, &options.device);
    append_revision(&mut hash, options.binding_revision.as_deref().unwrap_or(""));
    if let Some(folders) = &options.folders {
        append_revision(&mut hash, "selected-directories");
        for folder in folders {
            append_revision(&mut hash, folder);
        }
    }
    if let Some(auth) = auth {
        append_revision(&mut hash, &auth.username);
    }
    append_revision(&mut hash, remote.unwrap_or(""));
    if repo_initialized {
        append_revision(&mut hash, head.as_deref().unwrap_or(""));
        append_revision(&mut hash, &format!("{:x}", Sha256::digest(&index)));
    }
    for (path, resolution) in resolutions {
        if let Resolution::Reviewed { revision } = resolution {
            append_revision(&mut hash, path);
            append_revision(&mut hash, revision);
        }
    }
    for (path, version) in &files {
        append_revision(&mut hash, path);
        append_revision(&mut hash, version.as_deref().unwrap_or(""));
    }
    Ok((
        format!("{:x}", hash.finalize()),
        LocalApproval {
            root_identity,
            head,
            remote_head: remote.map(str::to_string),
            index,
            files,
            initial_checkout: None,
        },
    ))
}

/// 生成同步预览。会执行 fetch（只读网络操作），不会修改本地文件。
pub fn preview(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    auth: Option<&GitAuth>,
    last_sync_at: Option<String>,
) -> Result<SyncPreview, AppError> {
    prepare_preview(root, options, resolutions, auth, last_sync_at, false).map(|(plan, _)| plan)
}

fn prepare_preview(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    auth: Option<&GitAuth>,
    last_sync_at: Option<String>,
    executing: bool,
) -> Result<(SyncPreview, Option<LocalApproval>), AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    let folders = options.folders.as_deref();
    validate_folder_configuration(root, folders)?;
    let mut preview = empty_preview(options);
    preview.configured = true;
    preview.remote_url = Some(options.remote_url.clone());
    preview.last_sync_at = last_sync_at;

    let repo_initialized = is_repository(root);
    let original_head = if repo_initialized {
        local_head(root)
    } else {
        None
    };
    let original_index = if repo_initialized {
        review_index::entries(root, None)?
    } else {
        Vec::new()
    };
    preview.repo_initialized = repo_initialized;
    if let Some(reason) = merge_operation_in_progress(root) {
        preview
            .warnings
            .push(format!("{reason}，请先完成或中止后再同步"));
        return Ok((preview, None));
    }

    if !repo_initialized {
        preview.requires_init = true;
    } else {
        let branch = current_branch(root);
        if let Some(current) = &branch {
            if current != &options.branch {
                preview.warnings.push(format!(
                    "当前分支为 {current}，与配置分支 {} 不一致，请先切换分支",
                    options.branch
                ));
                return Ok((preview, None));
            }
        } else {
            preview
                .warnings
                .push("当前是分离 HEAD，不能自动合并；请先切换到绑定分支".to_string());
            return Ok((preview, None));
        }
    }

    let worktree = if repo_initialized {
        worktree_changes(root)?
    } else {
        scan_untracked_files(root)?
    };
    if repo_initialized && folders.is_some() {
        scope::validate_index(root, folders)?;
    }
    let mut blocked = Vec::new();
    let mut has_outside_changes = false;
    let mut local_map: BTreeMap<String, SyncChange> = BTreeMap::new();
    for change in &worktree {
        if !stageable(change) {
            blocked.push(change.path.clone());
            continue;
        }
        if !change_is_in_scope(folders, change) {
            has_outside_changes = true;
            continue;
        }
        local_map.insert(change.path.clone(), change.clone());
    }
    blocked.sort();
    blocked.dedup();
    let mut initial_checkout = None;
    let remote_head = if repo_initialized {
        let prior_remote = observed_remote_head(root, &options.branch);
        let remote_head = fetch(root, options, auth, prior_remote.as_deref())?;
        let local = local_head(root);
        if let Some(remote) = remote_head.as_deref() {
            let checked = payload::validate_history(root, remote, local.as_deref())
                .and_then(|()| tree_paths::require_unaliased_tree(root, remote))
                .and_then(|()| check_remote_lineage(root, remote, &options.branch));
            if let Err(error) = checked {
                // A rejected object may have been downloaded, but it must not remain
                // reachable through QuickNote's backup-visible tracking reference.
                revert_rejected_remote_ref(root, &options.branch, remote, prior_remote.as_deref())?;
                return Err(error);
            }
            preview.available_folders = remote_folders(root, remote)?;
        }
        if let Some(local) = local.as_deref() {
            payload::validate_history(root, local, remote_head.as_deref())?;
            if let Some(folders) = folders {
                if !outgoing_history_is_in_scope(root, local, remote_head.as_deref(), folders)? {
                    has_outside_changes = true;
                }
            }
        }
        payload::validate_index(root)?;
        preview.remote_empty = remote_head.is_none();
        let base = merge_base(root, &options.branch);
        if let Some(base) = base.as_deref() {
            for change in committed_changes(root, base)? {
                if change_is_in_scope(folders, &change) {
                    local_map.entry(change.path.clone()).or_insert(change);
                } else {
                    has_outside_changes = true;
                }
            }
            let mut remote = remote_changes(root, base, &options.branch, folders.is_some())?;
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
        remote_head
    } else {
        let heads = remote_heads(&std::env::temp_dir(), &options.remote_url, auth)?;
        preview.remote_empty = heads.is_empty();
        if heads.is_empty() {
            preview.warnings.push(
                "当前笔记目录尚未初始化 Git；确认同步后将创建本地仓库并提交允许同步的文件"
                    .to_string(),
            );
            None
        } else if !heads.contains_key(&options.branch) {
            preview.warnings.push(format!(
                "远端没有配置的分支 {}，请检查同步设置中的分支",
                options.branch
            ));
            return Ok((preview, None));
        } else if initial_pull_target_is_empty(root, None)? {
            let mut builder = tempfile::Builder::new();
            builder.prefix(".quicknote-first-pull-");
            let staging = if executing {
                // Both the checkout and installed files must inherit the workspace ACL.
                builder.tempdir_in(root)?
            } else {
                builder.tempdir()?
            };
            ensure_repository(staging.path(), &options.branch)?;
            payload::validate_repository_config(staging.path())?;
            let remote = fetch(staging.path(), options, auth, None)?.ok_or_else(stale_preview)?;
            if heads.get(&options.branch) != Some(&remote) {
                return Err(stale_preview());
            }
            payload::validate_history(staging.path(), &remote, None)?;
            tree_paths::require_unaliased_tree(staging.path(), &remote)?;
            preview.remote_changes = remote_all_files(staging.path(), &options.branch)?;
            preview.available_folders = remote_folders(staging.path(), &remote)?;
            preview.initial_pull = true;
            local_map.clear();
            initial_checkout = Some(staging);
            Some(remote)
        } else {
            preview.warnings.push(
                "远端仓库已有内容且本地目录中还有文件或子目录，不能自动合并；请用另一个空目录克隆"
                    .to_string(),
            );
            None
        }
    };

    preview.local_changes = local_map.into_values().collect();
    preview
        .remote_changes
        .retain(|change| change_is_in_scope(folders, change));
    for change in &mut preview.local_changes {
        mark_binary(root, change);
    }
    preview.blocked_files = blocked;
    let mut valid_resolutions = active_resolutions(root, &options.branch, resolutions);
    valid_resolutions.retain(|path, _| scope::includes(folders, path));
    preview.conflicts = detect_conflicts(
        &preview.local_changes,
        &preview.remote_changes,
        &valid_resolutions,
    );
    if !valid_resolutions.is_empty() {
        preview
            .warnings
            .push(format!("已记录 {} 个冲突解决方案", valid_resolutions.len()));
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
    if has_outside_changes {
        preview.warnings.insert(0, out_of_scope().message);
    }
    preview.can_auto_sync = !has_outside_changes
        && preview.conflicts.is_empty()
        && !preview
            .warnings
            .iter()
            .any(|warning| warning.contains("不能自动合并") || warning.contains("不一致"));
    if preview.can_auto_sync {
        let (revision, mut approval) = preview_revision(
            root,
            options,
            &worktree,
            remote_head.as_deref(),
            auth,
            &valid_resolutions,
            repo_initialized,
        )?;
        if approval.head != original_head || approval.index != original_index {
            return Err(stale_preview());
        }
        if let Some(staged) = &initial_checkout {
            let marker = approval
                .files
                .get(payload::IDENTITY_PATH)
                .and_then(|revision| revision.as_deref());
            validate_initial_pull_target(
                root,
                executing.then_some(staged.path()),
                &approval.root_identity,
                marker,
            )?;
        }
        approval.initial_checkout = initial_checkout;
        preview.revision = Some(revision);
        return Ok((preview, Some(approval)));
    }
    Ok((preview, None))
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

fn private_git_ok(root: &Path, index: &Path, args: &[&str]) -> Result<String, AppError> {
    let output = runner::run_git_index(root, args, Duration::from_secs(30), index)?;
    if !output.success || output.truncated {
        return Err(git_error("无法构建受审的 Git 暂存区", &output));
    }
    Ok(output.stdout.trim().to_string())
}

fn stage_reviewed_paths(
    root: &Path,
    index: &Path,
    approval: &LocalApproval,
) -> Result<(), AppError> {
    let tracked = review_index::paths(&approval.index)?;
    for (path, expected) in &approval.files {
        if expected.is_none() && !tracked.contains(path.as_str()) {
            continue; // Already staged for deletion.
        }
        let mut args = vec!["add", "-A"];
        if path == payload::IDENTITY_PATH {
            // Legacy .gitignore may still exclude the whole .quicknote directory.
            args.push("--force");
        }
        args.extend(["--", path]);
        private_git_ok(root, index, &args)?;
    }
    Ok(())
}

fn stage_generated_ignore(root: &Path, index: &Path) -> Result<(), AppError> {
    let blob = runner::run_git_bytes_input(
        root,
        &["hash-object", "-w", "--stdin", "--no-filters"],
        Duration::from_secs(30),
        None,
        Some(DEFAULT_IGNORE.as_bytes().to_vec()),
        256,
    )?;
    if !blob.success || blob.truncated {
        return Err(stale_preview());
    }
    let id = std::str::from_utf8(&blob.stdout)
        .map_err(|_| stale_preview())?
        .trim();
    private_git_ok(
        root,
        index,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("100644,{id},.gitignore"),
        ],
    )?;
    Ok(())
}

fn verified_index_tree(
    root: &Path,
    index: &Path,
    approval: &LocalApproval,
    generated_ignore: bool,
) -> Result<String, AppError> {
    let tree = private_git_ok(root, index, &["write-tree"])?;
    tree_paths::require_unaliased_tree(root, &tree)?;
    let actual_tree = review_index::tree_entries(root, &tree)?;
    let staged = review_index::entries(root, Some(index))?;
    if !review_index::same_entries(&actual_tree, &staged)? {
        return Err(stale_preview());
    }
    let mut reviewed = approval.files.clone();
    if generated_ignore {
        reviewed.insert(
            ".gitignore".to_string(),
            Some(format!("{:x}", Sha256::digest(DEFAULT_IGNORE.as_bytes()))),
        );
    }
    review_index::verify_staged(root, &approval.index, &actual_tree, &reviewed)?;
    review_index::verify_worktree(root, &approval.files)?;
    Ok(tree)
}

fn publish_reviewed_index(
    root: &Path,
    options: &SyncOptions,
    approval: &LocalApproval,
    initialized: bool,
    cancel: &AtomicBool,
) -> Result<(Option<String>, bool), AppError> {
    if directory_identity(root)? != approval.root_identity
        || local_head(root) != approval.head
        || current_branch(root).as_deref() != Some(options.branch.as_str())
    {
        return Err(stale_preview());
    }
    let generated_ignore = initialized && !approval.files.contains_key(".gitignore");
    if generated_ignore && payload::worktree_revision(root, ".gitignore")?.is_some() {
        return Err(stale_preview());
    }

    let mut index = review_index::PrivateIndex::reserve(root, &approval.index)?;
    review_index::verify_worktree(root, &approval.files)?;
    check_cancel(cancel)?;
    stage_reviewed_paths(root, &index.path, approval)?;
    if generated_ignore {
        stage_generated_ignore(root, &index.path)?;
    }
    let tree = verified_index_tree(root, &index.path, approval, generated_ignore)?;
    let same_tree = if let Some(head) = approval.head.as_deref() {
        let refspec = format!("{head}^{{tree}}");
        git_ok(
            root,
            &["rev-parse", "--verify", &refspec],
            Duration::from_secs(15),
            None,
        )? == tree
    } else {
        review_index::tree_entries(root, &tree)?.is_empty()
    };
    if same_tree {
        return Ok((approval.head.clone(), false));
    }
    check_cancel(cancel)?;
    index.prepare_install()?;
    if directory_identity(root)? != approval.root_identity
        || current_branch(root).as_deref() != Some(options.branch.as_str())
    {
        return Err(stale_preview());
    }
    // Build the commit from the exact immutable tree checked above. No command reads
    // the real index to choose what goes into this commit after approval.
    let message = commit_message(&options.device);
    let mut args = vec!["commit-tree", &tree, "-m", &message];
    if let Some(head) = approval.head.as_deref() {
        args.extend(["-p", head]);
    }
    let commit = git_ok(root, &args, Duration::from_secs(60), None)?;
    check_cancel(cancel)?;
    let branch = format!("refs/heads/{}", options.branch);
    let old = approval.head.as_deref().unwrap_or("");
    git_ok(
        root,
        &["update-ref", "-m", "QuickNote sync", &branch, &commit, old],
        Duration::from_secs(30),
        None,
    )?;
    if let Err(error) = index.install() {
        // If the original index cannot be replaced, roll back only our own branch
        // update. Never roll back a ref changed by another Git process.
        let rollback = if old.is_empty() {
            vec!["update-ref", "-d", &branch, &commit]
        } else {
            vec!["update-ref", &branch, old, &commit]
        };
        git_ok(root, &rollback, Duration::from_secs(30), None)?;
        return Err(error);
    }
    Ok((Some(commit), generated_ignore))
}

fn push(
    root: &Path,
    options: &SyncOptions,
    head: &str,
    auth: Option<&GitAuth>,
) -> Result<(), AppError> {
    let output = git(
        root,
        &[
            "push",
            "--no-follow-tags",
            "--",
            &options.remote_url,
            &format!("{head}:refs/heads/{}", options.branch),
        ],
        NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success {
        let text = output.stderr.to_lowercase();
        if text.contains("non-fast-forward") || text.contains("rejected") {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "远端在同步期间有新提交，已停止推送，请重新预览",
            ));
        }
        return Err(git_error("推送到绑定的远端失败", &output));
    }
    Ok(())
}

fn merge_reviewed(
    root: &Path,
    before: &str,
    target: &str,
    ahead: bool,
    reviewed: &BTreeSet<String>,
    options: &SyncOptions,
) -> Result<String, AppError> {
    if !ahead {
        tree_paths::require_unaliased_tree(root, target)?;
        if options.folders.is_some() {
            let entries = review_index::tree_entries(root, target)?;
            scope::validate_checkout_paths(root, review_index::paths(&entries)?)?;
        }
        git_ok(
            root,
            &[
                "merge",
                "--ff-only",
                "--no-autostash",
                "--no-overwrite-ignore",
                target,
            ],
            NETWORK_TIMEOUT,
            None,
        )?;
        return if local_head(root).as_deref() == Some(target) {
            Ok(target.to_string())
        } else {
            Err(stale_preview())
        };
    }
    let prospective = git(
        root,
        &["merge-tree", "--write-tree", before, target],
        NETWORK_TIMEOUT,
        None,
    )?;
    if !matches!(prospective.code, Some(0 | 1)) || prospective.timed_out || prospective.truncated {
        return Err(git_error(
            "无法预先核对合并路径，请用 Git 手工审阅合并",
            &prospective,
        ));
    }
    let expected_tree = prospective
        .stdout
        .lines()
        .next()
        .ok_or_else(stale_preview)?;
    tree_paths::require_unaliased_tree(root, expected_tree)?;
    if options.folders.is_some() {
        let entries = review_index::tree_entries(root, expected_tree)?;
        scope::validate_checkout_paths(root, review_index::paths(&entries)?)?;
        let remote_entries = review_index::tree_entries(root, target)?;
        scope::validate_checkout_paths(root, review_index::paths(&remote_entries)?)?;
    }
    if local_head(root).as_deref() != Some(before) {
        return Err(stale_preview());
    }
    let output = git(
        root,
        &[
            "merge",
            "--no-ff",
            "--no-edit",
            "--no-commit",
            "--no-autostash",
            "--no-overwrite-ignore",
            target,
        ],
        NETWORK_TIMEOUT,
        None,
    )?;
    if !root.join(".git/MERGE_HEAD").is_file() {
        return Err(git_error("无法安全开始合并，本地提交保留", &output));
    }
    let result = (|| {
        let unresolved = git(
            root,
            &["diff", "--name-only", "--diff-filter=U", "-z"],
            Duration::from_secs(30),
            None,
        )?;
        if !unresolved.success
            || unresolved.truncated
            || unresolved
                .stdout
                .split_terminator('\0')
                .any(|path| !reviewed.contains(path))
        {
            return Err(AppError::new(
                ErrorCode::GitMergeConflict,
                "合并产生未单独审阅的冲突，已停止；双方提交保留。",
            ));
        }
        let local_tree = review_index::tree_entries(root, before)?;
        let merge_index = review_index::entries(root, None)?;
        let local_paths = review_index::paths(&local_tree)?;
        let indexed_paths = review_index::paths(&merge_index)?;
        let source = format!("--source={before}");
        for path in reviewed {
            if local_paths.contains(path.as_str()) {
                git_ok(
                    root,
                    &["restore", &source, "--staged", "--worktree", "--", path],
                    Duration::from_secs(30),
                    None,
                )?;
            } else if indexed_paths.contains(path.as_str()) {
                // Git may already have applied the deletion through rename detection.
                // An unmerged delete/modify path has no local blob for `restore`.
                let incoming = git_show_bytes(root, target, path)?;
                payload::remove_reviewed_merge_file(root, path, incoming.as_deref())?;
                git_ok(
                    root,
                    &["rm", "--cached", "--force", "--", path],
                    Duration::from_secs(30),
                    None,
                )?;
            } else if payload::worktree_revision(root, path)?.is_some() {
                return Err(stale_preview());
            }
        }
        payload::validate_index(root)?;
        let current_index = review_index::entries(root, None)?;
        let index = review_index::PrivateIndex::reserve(root, &current_index)?;
        let tree = private_git_ok(root, &index.path, &["write-tree"])?;
        tree_paths::require_unaliased_tree(root, &tree)?;
        review_index::verify_merge(
            &review_index::tree_entries(root, expected_tree)?,
            &local_tree,
            &review_index::tree_entries(root, &tree)?,
            reviewed,
        )?;
        if local_head(root).as_deref() != Some(before)
            || current_branch(root).as_deref() != Some(options.branch.as_str())
            || fs_merge_head(root).as_deref() != Some(target)
        {
            return Err(stale_preview());
        }
        let head = git_ok(
            root,
            &[
                "commit-tree",
                &tree,
                "-p",
                before,
                "-p",
                target,
                "-m",
                &commit_message(&options.device),
            ],
            Duration::from_secs(60),
            None,
        )?;
        let branch = format!("refs/heads/{}", options.branch);
        git_ok(
            root,
            &[
                "update-ref",
                "-m",
                "QuickNote sync merge",
                &branch,
                &head,
                before,
            ],
            Duration::from_secs(30),
            None,
        )?;
        drop(index);
        if fs_merge_head(root).as_deref() != Some(target)
            || local_head(root).as_deref() != Some(head.as_str())
        {
            return Err(stale_preview());
        }
        if let Err(error) = git_ok(root, &["merge", "--quit"], Duration::from_secs(30), None) {
            git_ok(
                root,
                &["update-ref", &branch, before, &head],
                Duration::from_secs(30),
                None,
            )?;
            return Err(error);
        }
        Ok(head)
    })();
    result.map_err(|error| {
        if fs_merge_head(root).as_deref() == Some(target) {
            // An external Git command may have staged additional data. Auto-abort
            // could discard it, so leave the recoverable merge for explicit review.
            AppError::new(
                error.code,
                format!("{} 已保留本机合并状态，请在 Git 中检查。", error.message),
            )
        } else {
            error
        }
    })
}

fn fs_merge_head(root: &Path) -> Option<String> {
    std::fs::read_to_string(root.join(".git/MERGE_HEAD"))
        .ok()
        .map(|value| value.trim().to_string())
}

/// 执行同步。调用方必须已获取仓库级互斥锁，并在 UI 层完成所有窗口 flush。
pub fn execute_confirmed(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    cancel: &AtomicBool,
    auth: Option<&GitAuth>,
    expected_revision: Option<&str>,
    install_initial: impl FnOnce(&Path, &str, Option<&str>) -> Result<(), AppError>,
) -> Result<SyncResult, AppError> {
    validate_sync_remote_url(&options.remote_url)?;
    validate_branch(&options.branch)?;
    check_cancel(cancel)?;
    let expected_revision = expected_revision.ok_or_else(stale_preview)?;
    let (plan, approved) = prepare_preview(root, options, resolutions, auth, None, true)?;
    if !plan.can_auto_sync || plan.revision.as_deref() != Some(expected_revision) {
        return Err(stale_preview());
    }
    // Keep refs and review evidence pinned to this preview. A fetch during another
    // workspace operation cannot change which commit is merged or pushed here.
    let approval = approved.ok_or_else(stale_preview)?;
    let folders = options.folders.as_deref();
    if let Some(staged) = approval.initial_checkout {
        let remote = approval.remote_head.as_deref().ok_or_else(stale_preview)?;
        check_cancel(cancel)?;
        if let Some(folders) = folders {
            scope::initialize(staged.path(), folders)?;
        }
        git_ok(
            staged.path(),
            &["merge", "--ff-only", "--", remote],
            CLONE_TIMEOUT,
            None,
        )?;
        if folders.is_some() {
            scope::validate_index(staged.path(), folders)?;
        }
        let current = remote_heads(staged.path(), &options.remote_url, auth)?;
        if current.get(&options.branch).map(String::as_str) != Some(remote) {
            return Err(stale_preview());
        }
        let marker = approval
            .files
            .get(payload::IDENTITY_PATH)
            .and_then(|revision| revision.as_deref());
        check_cancel(cancel)?;
        if let Err(error) = install_initial(staged.path(), &approval.root_identity, marker) {
            if error.code == ErrorCode::ExternalModificationConflict && error.details.is_some() {
                let _recovery_path = staged.keep();
            }
            return Err(error);
        }
        return Ok(SyncResult {
            success: true,
            initialized: true,
            committed: false,
            merged: false,
            pushed: false,
            pulled: plan.remote_changes.len() as u32,
            added: 0,
            modified: 0,
            deleted: 0,
            pushed_files: 0,
            message: "首次拉取完成".to_string(),
            warnings: Vec::new(),
        });
    }
    let remote_before = &approval.remote_head;
    let mut valid_resolutions = active_resolutions(root, &options.branch, resolutions);
    valid_resolutions.retain(|path, _| scope::includes(folders, path));
    let reviewed = detect_conflicts(
        &plan.local_changes,
        &plan.remote_changes,
        &Resolutions::new(),
    )
    .into_iter()
    .filter_map(|change| {
        valid_resolutions
            .contains_key(&change.path)
            .then_some(change.path)
    })
    .collect::<BTreeSet<_>>();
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

    review_index::verify_worktree(root, &approval.files)?;
    validate_folder_configuration(root, folders)?;
    let initialized = ensure_repository(root, &options.branch)?;
    result.initialized = initialized;
    if let Some(folders) = folders {
        if initialized {
            scope::initialize(root, folders)?;
        }
        scope::validate_index(root, Some(folders))?;
    }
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
    let (mut reviewed_head, generated_ignore) =
        publish_reviewed_index(root, options, &approval, initialized, cancel)?;
    result.pushed_files = approval.files.len() as u32 + u32::from(generated_ignore);
    result.committed = reviewed_head != approval.head;
    if generated_ignore && ensure_ignore_file(root).is_err() {
        warnings.push("已提交受审的默认忽略规则，但本机未能创建该文件。".into());
    }
    check_cancel(cancel)?;

    if let Some(remote) = remote_before.as_deref() {
        if plan.behind > 0 {
            let before = reviewed_head.as_deref().ok_or_else(stale_preview)?;
            if local_head(root).as_deref() != Some(before) {
                return Err(stale_preview());
            }
            let ahead = result.committed || plan.ahead > 0;
            reviewed_head = Some(merge_reviewed(
                root, before, remote, ahead, &reviewed, options,
            )?);
            result.merged = true;
            result.pulled = plan.remote_changes.len() as u32;
        }
    }
    check_cancel(cancel)?;

    if let Some(head) = reviewed_head {
        if Some(head.as_str()) != remote_before.as_deref() {
            validate_folder_configuration(root, folders)?;
            if folders.is_some() {
                scope::validate_index(root, folders)?;
            }
            payload::validate_history(root, &head, remote_before.as_deref())?;
            let latest = remote_heads(root, &options.remote_url, auth)?;
            if latest.get(&options.branch) != remote_before.as_ref()
                || remote_before.is_none() && !latest.is_empty()
            {
                return Err(stale_preview());
            }
            check_cancel(cancel)?;
            push(root, options, &head, auth)?;
            result.pushed = true;
            let sync_ref = remote_ref(&options.branch);
            if git_ok(
                root,
                &["update-ref", &sync_ref, &head],
                Duration::from_secs(15),
                None,
            )
            .is_err()
            {
                warnings.push("远端已更新，本机同步记录需要重新预览".to_string());
            }
        }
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
    if looks_binary(&bytes) || bytes.len() > MAX_CONFLICT_TEXT {
        return (None, true);
    }
    match String::from_utf8(bytes) {
        Ok(text) => (Some(text), false),
        Err(_) => (None, true),
    }
}

fn conflict_revision(root: &Path, branch: &str, path: &str) -> Result<String, AppError> {
    validate_branch(branch)?;
    if is_blocked_path(path) {
        return Err(AppError::invalid_argument("不允许对受保护路径进行冲突处理"));
    }
    let remote = observed_remote_head(root, branch).ok_or_else(stale_preview)?;
    let mut hash = Sha256::new();
    append_revision(&mut hash, "quicknote-sync-conflict-v1");
    append_revision(&mut hash, &directory_identity(root)?);
    append_revision(&mut hash, branch);
    append_revision(&mut hash, path);
    append_revision(&mut hash, &remote);
    append_revision(&mut hash, local_head(root).as_deref().unwrap_or(""));
    append_revision(
        &mut hash,
        payload::worktree_revision(root, path)?
            .as_deref()
            .unwrap_or(""),
    );
    Ok(format!("{:x}", hash.finalize()))
}

pub fn require_conflict_revision(
    root: &Path,
    branch: &str,
    path: &str,
    expected: Option<&str>,
    folders: Option<&[String]>,
) -> Result<(), AppError> {
    validate_folder_configuration(root, folders)?;
    if !scope::includes(folders, path) {
        return Err(out_of_scope());
    }
    let current = conflict_revision(root, branch, path)?;
    if Some(current.as_str()) != expected {
        return Err(stale_preview());
    }
    Ok(())
}

pub fn reviewed_resolution(root: &Path, branch: &str, path: &str) -> Result<Resolution, AppError> {
    Ok(Resolution::Reviewed {
        revision: conflict_revision(root, branch, path)?,
    })
}

fn active_resolutions(root: &Path, branch: &str, resolutions: &Resolutions) -> Resolutions {
    resolutions
        .iter()
        .filter_map(|(path, resolution)| {
            let Resolution::Reviewed { revision } = resolution else {
                return None;
            };
            conflict_revision(root, branch, path)
                .ok()
                .filter(|current| current == revision)
                .map(|_| (path.clone(), resolution.clone()))
        })
        .collect()
}

pub fn conflict_detail(
    root: &Path,
    branch: &str,
    path: &str,
    folders: Option<&[String]>,
) -> Result<ConflictDetail, AppError> {
    validate_relative(path)?;
    validate_branch(branch)?;
    if !is_repository(root) {
        return Err(AppError::new(
            ErrorCode::GitNotARepository,
            "当前笔记目录不是 Git 仓库",
        ));
    }
    validate_folder_configuration(root, folders)?;
    if !scope::includes(folders, path) {
        return Err(out_of_scope());
    }
    let revision = conflict_revision(root, branch, path)?;
    let local_bytes = payload::worktree_bytes(root, path, 64 * 1024 * 1024)?;
    let remote_bytes = remote_file_for_resolution(root, branch, path)?;
    let base_bytes =
        merge_base(root, branch).and_then(|base| git_show_bytes(root, &base, path).ok().flatten());
    let (local_content, local_binary) = read_conflict_content(local_bytes);
    let (remote_content, remote_binary) = read_conflict_content(remote_bytes);
    let (base_content, base_binary) = read_conflict_content(base_bytes);
    Ok(ConflictDetail {
        revision: Some(revision),
        path: path.to_string(),
        local_content,
        remote_content,
        base_content,
        is_binary: local_binary || remote_binary || base_binary || is_binary_extension(path),
        local_label: "本地版本".to_string(),
        remote_label: format!("绑定的远端 {branch}"),
    })
}

pub fn remote_file_for_resolution(
    root: &Path,
    branch: &str,
    path: &str,
) -> Result<Option<Vec<u8>>, AppError> {
    validate_branch(branch)?;
    if is_blocked_path(path) {
        return Err(AppError::invalid_argument("不允许读取受保护路径"));
    }
    let head = observed_remote_head(root, branch).ok_or_else(stale_preview)?;
    let path_match = git_ok(
        root,
        &["ls-tree", "-r", "--name-only", "-z", &head, "--", path],
        Duration::from_secs(30),
        None,
    )?;
    if path_match.is_empty() {
        return Ok(None);
    }
    git_show_bytes(root, &head, path)?
        .map(Some)
        .ok_or_else(stale_preview)
}

pub fn default_clone_parent(target: &Path) -> Result<PathBuf, AppError> {
    target
        .parent()
        .map(|parent| parent.to_path_buf())
        .ok_or_else(|| AppError::invalid_argument("目标目录缺少父目录"))
}

#[cfg(test)]
mod scope_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn execute_confirmed(
        root: &Path,
        options: &SyncOptions,
        resolutions: &Resolutions,
        cancel: &AtomicBool,
        auth: Option<&GitAuth>,
        expected_revision: Option<&str>,
    ) -> Result<SyncResult, AppError> {
        super::execute_confirmed(
            root,
            options,
            resolutions,
            cancel,
            auth,
            expected_revision,
            |_, _, _| panic!("unexpected initial pull"),
        )
    }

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
        assert!(validate_sync_remote_url("http://127.0.0.1:18924/owner/notes.git").is_ok());
        assert!(
            validate_sync_remote_url("http://127.0.0.1:18924/owner/notes.git?token=fixture")
                .is_err()
        );
        assert!(validate_sync_remote_url("http://127.0.0.1:18924@10.0.0.8/owner/notes").is_err());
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
            binding_revision: None,
            folders: None,
        }
    }

    fn do_sync(
        root: &Path,
        remote: &Path,
        resolutions: &Resolutions,
    ) -> Result<SyncResult, AppError> {
        let cancel = AtomicBool::new(false);
        let options = options(remote);
        let plan = preview(root, &options, resolutions, None, None)?;
        execute_confirmed(
            root,
            &options,
            resolutions,
            &cancel,
            None,
            plan.revision.as_deref(),
        )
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
    fn first_pull_bootstraps_registered_empty_workspace_and_then_syncs_both_devices() {
        use crate::services::workspace_registry::WorkspaceRegistry;

        assert!(test_git(), "首次拉取回归测试需要 Git");
        let temp = tempfile::tempdir().unwrap();
        let remote = temp.path().join("remote.git");
        init_bare(&remote);
        let source = temp.path().join("first-pc");
        let target = temp.path().join("second-pc");
        let source_app_data = temp.path().join("first-appdata");
        let target_app_data = temp.path().join("second-appdata");
        for path in [&source, &target, &source_app_data, &target_app_data] {
            fs::create_dir(path).unwrap();
        }
        let mut source_registry = WorkspaceRegistry::load(&source_app_data, None).unwrap();
        let source_record = source_registry.add(&source).unwrap();
        let mut target_registry = WorkspaceRegistry::load(&target_app_data, None).unwrap();
        let target_record = target_registry.add(&target).unwrap();
        assert_ne!(source_record.lineage_id, target_record.lineage_id);

        write(&source.join("Inbox/电脑一.md"), "# 第一台\n");
        let original_push = do_sync(&source, &remote, &Resolutions::new()).unwrap();
        assert!(original_push.pushed);
        let mut other_branch = options(&remote);
        other_branch.branch = "missing-branch".into();
        let missing = preview(&target, &other_branch, &Resolutions::new(), None, None).unwrap();
        assert!(!missing.can_auto_sync && !missing.initial_pull);
        assert!(missing
            .warnings
            .iter()
            .any(|warning| warning.contains("missing-branch")));

        let old_marker = fs::read(target.join(payload::IDENTITY_PATH)).unwrap();
        let unrelated_stage = target.join(".quicknote-first-pull-unrelated");
        fs::create_dir(&unrelated_stage).unwrap();
        assert!(!do_preview(&target, &remote).can_auto_sync);
        fs::remove_dir(unrelated_stage).unwrap();
        let plan = do_preview(&target, &remote);
        assert!(plan.initial_pull && plan.can_auto_sync);
        assert!(plan.local_changes.is_empty());
        assert!(plan
            .remote_changes
            .iter()
            .any(|c| c.path == "Inbox/电脑一.md"));
        assert!(!target.join(".git").exists());
        assert_eq!(
            fs::read(target.join(payload::IDENTITY_PATH)).unwrap(),
            old_marker
        );

        // A private or ignored file is still a local file. Never treat it as empty.
        write(&target.join("local.tmp"), "do not remove\n");
        assert!(!do_preview(&target, &remote).can_auto_sync);
        let decline = super::execute_confirmed(
            &target,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            plan.revision.as_deref(),
            |_, _, _| panic!("unreviewed local change"),
        )
        .unwrap_err();
        assert_eq!(decline.code, ErrorCode::GitMergeConflict);
        assert_eq!(
            fs::read_to_string(target.join("local.tmp")).unwrap(),
            "do not remove\n"
        );
        fs::remove_file(target.join("local.tmp")).unwrap();

        use crate::services::note_files;
        let external = temp.path().join("附件 (1)#.pdf");
        let sheet = temp.path().join("数据表.xlsx");
        fs::write(&external, b"%PDF synthetic document").unwrap();
        fs::write(&sheet, b"PK\x03\x04 synthetic workbook").unwrap();
        let scope = crate::filesystem::paths::WorkspaceRoot::new(&source).unwrap();
        let selected = [external, sheet];
        let files = note_files::preview(&scope, "Inbox/电脑一.md", &selected, None).unwrap();
        assert!(!source.join(&files.files[0].relative_path).exists());
        note_files::apply(&scope, "Inbox/电脑一.md", &selected, None, &files).unwrap();
        let text = format!(
            "# 远端更新\n{}\n{}\n",
            files.files[0].markdown, files.files[1].markdown
        );
        write(&source.join("Inbox/电脑一.md"), &text);
        do_sync(&source, &remote, &Resolutions::new()).unwrap();
        assert!(super::execute_confirmed(
            &target,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            plan.revision.as_deref(),
            |_, _, _| panic!("unreviewed remote change"),
        )
        .is_err());
        assert!(!target.join(".git").exists());

        let plan = do_preview(&target, &remote);
        let pinned_head = local_head(&source);
        let result = super::execute_confirmed(
            &target,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            plan.revision.as_deref(),
            |staged, identity, marker| {
                assert_eq!(staged.parent(), Some(target.as_path()));
                target_registry.install_initial_sync(
                    &target_record.id,
                    &target,
                    staged,
                    identity,
                    marker,
                )
            },
        )
        .unwrap();
        assert!(result.success && !result.committed && !result.pushed);
        assert_eq!(
            fs::read_to_string(target.join("Inbox/电脑一.md")).unwrap(),
            text
        );
        assert_eq!(
            fs::read(target.join(&files.files[0].relative_path)).unwrap(),
            b"%PDF synthetic document"
        );
        assert_eq!(
            fs::read(target.join(&files.files[1].relative_path)).unwrap(),
            b"PK\x03\x04 synthetic workbook"
        );
        assert_eq!(local_head(&target), pinned_head);
        assert_eq!(observed_remote_head(&target, "main"), pinned_head);
        assert_eq!(
            pinned_head.as_deref(),
            Some(run(&remote, &["rev-parse", "refs/heads/main"]).as_str())
        );
        assert_eq!(
            fs::read(target.join(payload::IDENTITY_PATH)).unwrap(),
            fs::read(source.join(payload::IDENTITY_PATH)).unwrap()
        );
        let mut reloaded = WorkspaceRegistry::load(&target_app_data, None).unwrap();
        let verified = reloaded.verify_and_upgrade(&target_record.id).unwrap();
        assert_eq!(verified.id, target_record.id);
        assert_eq!(verified.lineage_id, source_record.lineage_id);

        write(&target.join("Inbox/电脑二.md"), "# 第二台\n");
        assert!(
            do_sync(&target, &remote, &Resolutions::new())
                .unwrap()
                .pushed
        );
        assert!(
            do_sync(&source, &remote, &Resolutions::new())
                .unwrap()
                .merged
        );
        assert_eq!(
            fs::read_to_string(source.join("Inbox/电脑二.md")).unwrap(),
            "# 第二台\n"
        );
        write(&source.join("Inbox/电脑一.md"), "# 第一台再次更新\n");
        assert!(
            do_sync(&source, &remote, &Resolutions::new())
                .unwrap()
                .pushed
        );
        assert!(
            do_sync(&target, &remote, &Resolutions::new())
                .unwrap()
                .merged
        );
        assert_eq!(
            fs::read_to_string(target.join("Inbox/电脑一.md")).unwrap(),
            "# 第一台再次更新\n"
        );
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
        write(
            &root.join("node_modules/example/README.md"),
            "local fixture\n",
        );

        let result = do_sync(&root, &remote, &Resolutions::new()).expect("首次同步");
        assert!(result.success && result.initialized && result.pushed);
        assert_eq!(bare_file(&remote, "Inbox/a.md").as_deref(), Some("# A\n"));
        assert!(bare_file(&remote, ".env").is_none());
        assert!(root.join(".env").exists());
        assert!(bare_file(&remote, "node_modules/example/README.md").is_none());
        assert!(root.join("node_modules/example/README.md").exists());

        let second = do_sync(&root, &remote, &Resolutions::new()).expect("重复同步");
        assert!(!second.committed && !second.pushed);
        assert!(second.message.contains("已是最新"));
    }

    #[test]
    fn stale_remote_preview_stops_before_staging_and_requires_fresh_confirmation() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("work");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);
        write(&work.join("base.md"), "base\n");
        commit_all(&work, "base");
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);
        write(&root.join("local.md"), "local\n");
        let before = local_head(&root);
        let reviewed = do_preview(&root, &remote);
        write(&work.join("remote.md"), "remote\n");
        commit_all(&work, "new remote revision");
        push_main(&work);

        let error = execute_confirmed(
            &root,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            reviewed.revision.as_deref(),
        )
        .expect_err("旧预览必须停止");
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert_eq!(local_head(&root), before);
        assert_eq!(run(&root, &["diff", "--cached", "--name-only"]), "");
        assert_eq!(
            fs::read_to_string(root.join("local.md")).unwrap(),
            "local\n"
        );
        assert!(bare_file(&remote, "local.md").is_none());
        let before_edit = do_preview(&root, &remote);
        write(
            &root.join("local.md"),
            "local changed while confirmation was open\n",
        );
        assert!(execute_confirmed(
            &root,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            before_edit.revision.as_deref()
        )
        .is_err());
        assert_eq!(local_head(&root), before);
        assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
        assert!(root.join("remote.md").exists());
    }

    #[test]
    fn staged_same_path_race_is_rejected_even_after_worktree_bytes_return_to_approval() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("notes");
        let remote = temp.path().join("remote.git");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join("note.md"), "first approved base\n");
        commit_all(&root, "base");
        write(
            &root.join("already-staged.md"),
            "preserve previous staging\n",
        );
        run(&root, &["add", "--", "already-staged.md"]);
        write(&root.join("note.md"), "reviewed bytes\n");
        let (_, approved) = prepare_preview(
            &root,
            &options(&remote),
            &Resolutions::new(),
            None,
            None,
            false,
        )
        .unwrap();
        let approved = approved.unwrap();
        let original_index = fs::read(root.join(".git/index")).unwrap();
        let original_head = local_head(&root);
        let index = review_index::PrivateIndex::reserve(&root, &approved.index).unwrap();
        review_index::verify_worktree(&root, &approved.files).unwrap();
        // The external editor saves after the precheck. Git sees only this version
        // while staging. Restore the approved bytes to defeat a worktree-only recheck.
        write(&root.join("note.md"), "unapproved bytes left temporarily\n");
        stage_reviewed_paths(&root, &index.path, &approved).unwrap();
        write(&root.join("note.md"), "reviewed bytes\n");
        let error = verified_index_tree(&root, &index.path, &approved, false).unwrap_err();
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert!(error.message.contains("原始字节"));
        drop(index);
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), original_index);
        assert_eq!(local_head(&root), original_head);
        assert_eq!(
            fs::read_to_string(root.join("note.md")).unwrap(),
            "reviewed bytes\n"
        );
        assert_eq!(
            run(&root, &["diff", "--cached", "--name-only"]),
            "already-staged.md"
        );
        assert!(bare_file(&remote, "note.md").is_none());
    }

    #[test]
    fn git_text_conversion_fails_closed_on_unreviewed_blob_bytes() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("notes");
        let remote = temp.path().join("remote.git");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join(".gitattributes"), "*.md text eol=lf\n");
        write(&root.join("note.md"), "base\n");
        commit_all(&root, "base");
        let raw = b"approved CRLF bytes\r\n";
        fs::write(root.join("note.md"), raw).unwrap();
        let preview = do_preview(&root, &remote);
        let baseline = fs::read(root.join(".git/index")).unwrap();
        let head = local_head(&root);
        let error = execute_confirmed(
            &root,
            &options(&remote),
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            preview.revision.as_deref(),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert!(error.message.contains("原始字节"));
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), baseline);
        assert_eq!(fs::read(root.join("note.md")).unwrap(), raw);
        assert_eq!(local_head(&root), head);
        assert!(bare_file(&remote, "note.md").is_none());
    }

    #[test]
    fn hardlink_to_outside_file_cannot_be_authorized_for_sync() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("notes");
        let remote = temp.path().join("remote.git");
        let outside = temp.path().join("outside.md");
        init_bare(&remote);
        fs::create_dir(&root).unwrap();
        write(&outside, "fixture outside workspace\n");
        fs::hard_link(&outside, root.join("linked.md")).expect("real same-volume hardlink fixture");
        let error = preview(&root, &options(&remote), &Resolutions::new(), None, None).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidPath);
        assert!(!root.join(".git").exists());
        assert!(bare_file(&remote, "linked.md").is_none());
        assert_eq!(
            fs::read_to_string(&outside).unwrap(),
            "fixture outside workspace\n"
        );
    }

    #[test]
    fn explicit_binding_never_uses_or_rewrites_another_origin_or_pushurl() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("bound.git");
        let other = temp.path().join("other.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_bare(&other);
        init_repo(&root);
        let other_url = display_path(&other);
        run(&root, &["remote", "add", "origin", &other_url]);
        run(&root, &["config", "remote.origin.pushurl", &other_url]);
        write(&root.join("note.md"), "only the bound remote\n");

        assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
        assert_eq!(run(&root, &["config", "remote.origin.url"]), other_url);
        assert_eq!(run(&root, &["config", "remote.origin.pushurl"]), other_url);
        assert!(bare_file(&remote, "note.md").is_some());
        assert!(bare_file(&other, "note.md").is_none());
    }

    #[test]
    fn protected_staged_path_and_removed_secret_in_pending_history_fail_closed() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join("note.md"), "safe fixture\n");
        commit_all(&root, "base");
        write(&root.join(".env.fixture"), "synthetic prohibited path\n");
        run(&root, &["add", "--", ".env.fixture"]);
        let before = local_head(&root);
        let result = preview(&root, &options(&remote), &Resolutions::new(), None, None);
        assert_eq!(result.unwrap_err().code, ErrorCode::GitMergeConflict);
        assert_eq!(local_head(&root), before);
        assert_eq!(
            run(&root, &["diff", "--cached", "--name-only"]),
            ".env.fixture"
        );
        run(&root, &["restore", "--staged", "--", ".env.fixture"]);
        fs::remove_file(root.join(".env.fixture")).unwrap();

        const SYNTHETIC: &str = "access_token=QUICKNOTE_SYNTHETIC_CREDENTIAL_SENTINEL";
        write(&root.join("note.md"), SYNTHETIC);
        commit_all(&root, "synthetic secret fixture only");
        write(&root.join("note.md"), "safe again\n");
        commit_all(&root, "remove synthetic marker");
        let error = preview(&root, &options(&remote), &Resolutions::new(), None, None).unwrap_err();
        assert_eq!(error.code, ErrorCode::GitMergeConflict);
        assert!(!format!("{error:?}").contains(SYNTHETIC));
        assert!(bare_file(&remote, "note.md").is_none());
    }

    #[test]
    fn shares_lineage_from_legacy_ignore_without_sharing_nested_private_state() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        write(&root.join(".gitignore"), ".quicknote/\n");
        let identity = r#"{"schemaVersion":1,"workspaceLineageId":"fixture-lineage"}"#;
        write(&root.join(payload::IDENTITY_PATH), identity);
        write(
            &root.join(".quicknote/private.json"),
            "fixture private state",
        );
        write(
            &root.join("project/.quicknote/cache.json"),
            "nested fixture private state",
        );
        write(&root.join("project/.quicknote-wiki/INDEX.md"), "# Wiki\n");
        write(
            &root.join("project/.quicknote-wiki/metadata/local-cache.json"),
            "private wiki fixture",
        );

        assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
        assert_eq!(
            bare_file(&remote, payload::IDENTITY_PATH).as_deref(),
            Some(identity)
        );
        assert!(bare_file(&remote, "project/.quicknote-wiki/INDEX.md").is_some());
        for path in [
            ".quicknote/private.json",
            "project/.quicknote/cache.json",
            "project/.quicknote-wiki/metadata/local-cache.json",
        ] {
            assert!(bare_file(&remote, path).is_none());
            assert!(root.join(path).is_file());
        }
    }

    #[test]
    fn published_wiki_and_revision_metadata_round_trip_between_local_clones() {
        use crate::domain::dto::WorkspaceRecordDto;
        use crate::filesystem::paths::WorkspaceRoot;
        use crate::services::wiki_model::{ReviewDecision, ScopeRules};
        use crate::services::{wiki_publish, wiki_scope, workspace_registry};

        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        let other = temp.path().join("clone");
        let local = temp.path().join("appdata-a");
        init_bare(&remote);
        fs::create_dir(&root).unwrap();
        write(
            &root.join("来源目录/原稿.md"),
            "# 跨机 Wiki 夹具\n\n合成内容。\n",
        );
        let a: WorkspaceRecordDto = workspace_registry::WorkspaceRegistry::load(&local, None)
            .unwrap()
            .add(&root)
            .unwrap();
        let root_capability = WorkspaceRoot::new(&root).unwrap();
        let wiki_local = local.join("local-wiki");
        let config = wiki_scope::configure(
            &root_capability,
            &wiki_local,
            "来源目录",
            ScopeRules::default(),
        )
        .unwrap();
        let scan = wiki_scope::scan(&root_capability, &wiki_local, &config).unwrap();
        let batch = wiki_publish::preview(
            &root_capability,
            &wiki_local,
            &config,
            &scan,
            wiki_scope::generate(&config, &scan),
        )
        .unwrap();
        let decisions = batch
            .entries
            .into_iter()
            .map(|entry| ReviewDecision {
                relative_path: entry.relative_path,
                action: "accept".into(),
                content: None,
            })
            .collect();
        let manifest = wiki_publish::publish(
            &root_capability,
            &wiki_local,
            &config,
            &scan,
            &batch.batch_id,
            &batch.review_revision,
            decisions,
        )
        .unwrap();
        write(
            &root.join(".quicknote/private.json"),
            "fixture private local data",
        );

        assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
        clone_repository(
            temp.path(),
            &display_path(&remote),
            &other,
            Some("main"),
            None,
        )
        .unwrap();
        let b: WorkspaceRecordDto =
            workspace_registry::WorkspaceRegistry::load(&temp.path().join("appdata-b"), None)
                .unwrap()
                .add(&other)
                .unwrap();
        let cloned = WorkspaceRoot::new(&other).unwrap();
        let published = wiki_publish::load_manifest(&cloned, "来源目录")
            .unwrap()
            .unwrap();
        assert_ne!(a.id, b.id);
        assert_eq!(a.lineage_id, b.lineage_id);
        assert_eq!(published.release_revision, manifest.release_revision);
        assert_eq!(wiki_publish::history(&cloned, &config).unwrap().len(), 1);
        assert!(other.join("来源目录/.quicknote-wiki/INDEX.md").is_file());
        assert!(!other.join(".quicknote/private.json").exists());

        run(&other, &["config", "user.name", "Synthetic Device B"]);
        run(&other, &["config", "user.email", "fixture@test.local"]);
        write(
            &other.join(payload::IDENTITY_PATH),
            r#"{"schemaVersion":1,"workspaceLineageId":"different-fixture"}"#,
        );
        commit_all(&other, "remote replaces workspace identity");
        push_main(&other);
        let confirmed_remote = observed_remote_head(&root, "main").expect("首次推送记录远端");
        assert_eq!(
            preview(&root, &options(&remote), &Resolutions::new(), None, None)
                .unwrap_err()
                .code,
            ErrorCode::GitMergeConflict
        );
        assert_eq!(
            observed_remote_head(&root, "main").as_deref(),
            Some(confirmed_remote.as_str())
        );
        assert_eq!(
            payload::lineage(&fs::read(root.join(payload::IDENTITY_PATH)).unwrap()).unwrap(),
            a.lineage_id.unwrap()
        );
    }

    #[test]
    fn refuses_repository_filter_configuration_before_preview() {
        if !test_git() {
            return;
        }
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&root);
        run(
            &root,
            &[
                "config",
                "filter.external.clean",
                "fixture-not-an-executable",
            ],
        );
        assert!(preview(&root, &options(&remote), &Resolutions::new(), None, None).is_err());
        assert!(!has_head(&root));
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
        do_preview(&root, &remote);
        resolutions.insert(
            "Inbox/conflict.md".to_string(),
            reviewed_resolution(&root, "main", "Inbox/conflict.md").expect("已审阅"),
        );
        let result = do_sync(&root, &remote, &resolutions).expect("按本地版本解决");
        assert!(result.success);
        assert_eq!(
            bare_file(&remote, "Inbox/conflict.md").as_deref(),
            Some("# local wins\n")
        );
    }

    #[test]
    fn mixed_save_both_resolutions_merge_and_sync_again() {
        assert_mixed_save_both(true);
    }

    #[test]
    fn mixed_save_both_resolutions_restore_indexed_deletion() {
        assert_mixed_save_both(false);
    }

    fn assert_mixed_save_both(expect_rename: bool) {
        assert!(test_git(), "此回归需要实际 Git");
        let temp = tempfile::tempdir().expect("临时目录");
        let remote = temp.path().join("remote.git");
        let work = temp.path().join("peer");
        let root = temp.path().join("local");
        init_bare(&remote);
        init_repo(&work);

        let text = "Inbox/conflict.md";
        let deleted = "Inbox/delete-modify.md";
        let binary = "Attachments/conflict.bin";
        let base_deleted = "# A synthetic delete-vs-modify fixture\n";
        let variant_deleted = if expect_rename {
            format!("{base_deleted}\nRemote synthetic version.\n")
        } else {
            "# Completely rewritten by the other device\n\nZero shared lines.\n".to_string()
        };
        write(&work.join(text), "# Base text\n");
        write(&work.join(deleted), base_deleted);
        write(&work.join(binary), "\0\x01\x02");
        commit_all(&work, "base");
        let base = run(&work, &["rev-parse", "HEAD"]);
        run(&work, &["remote", "add", "origin", &display_path(&remote)]);
        push_main(&work);
        clone_work(&remote, &root);

        write(&root.join(text), "# Local text edit\n");
        fs::remove_file(root.join(deleted)).expect("删除本地合成笔记");
        write(&root.join(binary), "\0\x56\x15\x03");
        write(&work.join(text), "# Peer text edit\n");
        write(&work.join(deleted), &variant_deleted);
        write(&work.join(binary), "\0\x48\x78");
        commit_all(&work, "peer modifies the three files");
        let peer = run(&work, &["rev-parse", "HEAD"]);
        push_main(&work);

        let initial = do_preview(&root, &remote);
        assert_eq!(
            initial
                .conflicts
                .iter()
                .map(|change| change.path.as_str())
                .collect::<BTreeSet<_>>(),
            BTreeSet::from([text, deleted, binary])
        );
        assert!(initial
            .conflicts
            .iter()
            .any(|change| change.path == binary && change.is_binary));
        assert!(!initial.can_auto_sync);
        let originals = [text, deleted, binary].map(|relative| fs::read(root.join(relative)).ok());
        let mut resolutions = Resolutions::new();
        let mut copies = Vec::new();
        for (relative, copy) in [
            (text, "Inbox/conflict (远端副本).md"),
            (deleted, "Inbox/delete-modify (远端副本).md"),
            (binary, "Attachments/conflict (远端副本).bin"),
        ] {
            let detail = conflict_detail(&root, "main", relative, None).expect("查看冲突详情");
            require_conflict_revision(&root, "main", relative, detail.revision.as_deref(), None)
                .expect("确认当前冲突版本");
            let bytes = remote_file_for_resolution(&root, "main", relative)
                .expect("读取远端内容")
                .expect("远端内容存在");
            fs::write(root.join(copy), &bytes).expect("保留远端副本");
            copies.push((copy, bytes));
            resolutions.insert(
                relative.to_string(),
                reviewed_resolution(&root, "main", relative).expect("记录已审阅的冲突"),
            );
        }

        let results = do_sync(&root, &remote, &resolutions).expect("应可同步三类已审阅冲突");
        assert!(results.success && results.merged && results.pushed);
        let merge = run(&root, &["rev-parse", "HEAD"]);
        let local = run(&root, &["rev-parse", "HEAD^1"]);
        assert_eq!(
            run(&root, &["show", "-s", "--format=%P", "HEAD"]),
            format!("{local} {peer}")
        );
        assert_eq!(run(&root, &["show", "-s", "--format=%P", &local]), base);
        let local_changes = run(
            &root,
            &["diff", "--name-status", "--find-renames", &base, &local],
        );
        assert_eq!(
            local_changes
                .lines()
                .any(|line| line.starts_with('R') && line.contains(deleted)),
            expect_rename,
        );
        assert_eq!(run(&remote, &["rev-parse", "main"]), merge);
        assert!(!root.join(".git/MERGE_HEAD").exists());
        assert_eq!(run(&root, &["status", "--porcelain"]), "");
        for (relative, bytes) in [text, deleted, binary].into_iter().zip(originals) {
            assert_eq!(fs::read(root.join(relative)).ok(), bytes, "{relative}");
            assert_eq!(
                git_show_bytes(&remote, "main", relative).expect("读取远端树"),
                bytes,
                "{relative}"
            );
        }
        for (copy, bytes) in copies {
            assert_eq!(fs::read(root.join(copy)).expect("读取远端副本"), bytes);
            assert_eq!(
                git_show_bytes(&remote, "main", copy).expect("读取远端副本对象"),
                Some(bytes)
            );
        }

        let settled = do_preview(&root, &remote);
        assert!(settled.can_auto_sync && settled.conflicts.is_empty());
        assert_eq!((settled.ahead, settled.behind), (0, 0));
        run(&work, &["pull", "--ff-only", "origin", "main"]);
        write(&work.join("Inbox/next.md"), "# 下一次正常同步\n");
        commit_all(&work, "next peer update");
        push_main(&work);
        let next = do_sync(&root, &remote, &Resolutions::new()).expect("下一次同步");
        assert!(next.success);
        assert_eq!(
            run(&root, &["rev-parse", "HEAD"]),
            run(&remote, &["rev-parse", "main"])
        );
        assert_eq!(
            fs::read_to_string(root.join("Inbox/next.md")).expect("读取下一次同步"),
            "# 下一次正常同步\n"
        );
        assert!(!root.join(".git/MERGE_HEAD").exists());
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
        let error = execute_confirmed(
            &root,
            &options(&remote),
            &Resolutions::new(),
            &cancel,
            None,
            None,
        )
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
        let detail =
            conflict_detail(root.as_path(), "main", "Inbox/detail.md", None).expect("冲突详情");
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

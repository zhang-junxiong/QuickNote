//! Repository access and remote validation.

use super::preview::observed_remote_head;
use super::preview::stale_preview;
use super::SyncOptions;
use super::CLONE_TIMEOUT;
use super::DEFAULT_IGNORE;
use super::NETWORK_TIMEOUT;
use crate::domain::dto::RemoteInfo;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::display_path;
use crate::git::auth::GitAuth;
use crate::git::payload;
use crate::git::runner;
use crate::git::runner::GitOutput;
use crate::git::tree_paths;
use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;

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

pub(super) fn git(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
) -> Result<GitOutput, AppError> {
    runner::run_git_with_auth(cwd, args, timeout, auth)
}

pub(super) fn git_error(message: &str, output: &GitOutput) -> AppError {
    let details = format!("code={:?} timed_out={}", output.code, output.timed_out);
    log::warn!("{message}：{details}");
    AppError::new(runner::classify(&output.stderr, output.timed_out), message).with_details(details)
}

pub(super) fn git_ok(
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

pub(super) fn git_best_effort(cwd: &Path, args: &[&str]) -> Option<String> {
    git(cwd, args, Duration::from_secs(10), None)
        .ok()
        .filter(|output| output.success)
        .map(|output| output.stdout.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub(super) fn git_show_bytes(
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

pub(super) fn remote_ref(branch: &str) -> String {
    format!("refs/quicknote/remote/{branch}")
}

fn remote_empty(root: &Path, branch: &str) -> bool {
    git_best_effort(root, &["rev-parse", "--verify", &remote_ref(branch)]).is_none()
}

pub(super) fn merge_base(root: &Path, branch: &str) -> Option<String> {
    if !has_head(root) || remote_empty(root, branch) {
        return None;
    }
    git_best_effort(root, &["merge-base", "HEAD", &remote_ref(branch)])
}

pub(super) fn ahead_behind(root: &Path, branch: &str) -> (u32, u32) {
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

pub(super) fn ensure_ignore_file(root: &Path) -> Result<(), AppError> {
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

pub(super) fn remote_heads(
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

pub(super) fn fetch(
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

pub(super) fn revert_rejected_remote_ref(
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
pub fn default_clone_parent(target: &Path) -> Result<PathBuf, AppError> {
    target
        .parent()
        .map(|parent| parent.to_path_buf())
        .ok_or_else(|| AppError::invalid_argument("目标目录缺少父目录"))
}

// QuickNote Git CLI 安全调用封装（Spike 用，正式产品需迁移到 src-tauri/src/git）
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

pub const OUTPUT_LIMIT: usize = 64 * 1024;
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitErrorKind {
    NotInstalled,
    AuthenticationFailed,
    PermissionDenied,
    Network,
    MergeConflict,
    RepositoryBusy,
    NotARepository,
    Timeout,
    Other,
}

impl GitErrorKind {
    pub fn as_code(self) -> &'static str {
        match self {
            GitErrorKind::NotInstalled => "GitNotInstalled",
            GitErrorKind::AuthenticationFailed => "GitAuthenticationFailed",
            GitErrorKind::PermissionDenied => "GitPermissionDenied",
            GitErrorKind::Network => "GitNetworkError",
            GitErrorKind::MergeConflict => "GitMergeConflict",
            GitErrorKind::RepositoryBusy => "GitRepositoryBusy",
            GitErrorKind::NotARepository => "GitNotARepository",
            GitErrorKind::Timeout => "GitTimeout",
            GitErrorKind::Other => "GitUnknownError",
        }
    }
}

impl GitOutput {
    /// Git 的部分提示（例如 merge 冲突）只写入 stdout，分类时必须合并两路输出。
    pub fn diagnostics(&self) -> String {
        format!("{}\n{}", self.stdout, self.stderr)
    }
}

/// 把 Git stderr 归类为产品可展示的错误码，而不是原样抛给用户。
pub fn classify(stderr: &str, timed_out: bool) -> GitErrorKind {
    if timed_out {
        return GitErrorKind::Timeout;
    }
    let text = stderr.to_lowercase();
    if text.contains("not a git repository") {
        GitErrorKind::NotARepository
    } else if text.contains("authentication failed")
        || text.contains("terminal prompts disabled")
        || text.contains("could not read username")
        || text.contains("invalid username or password")
    {
        GitErrorKind::AuthenticationFailed
    } else if text.contains("permission denied") || text.contains("access denied") {
        GitErrorKind::PermissionDenied
    } else if text.contains("could not resolve host")
        || text.contains("unable to access")
        || text.contains("connection refused")
        || text.contains("connection timed out")
        || text.contains("early eof")
        || text.contains("does not appear to be a git repository")
    {
        GitErrorKind::Network
    } else if text.contains("conflict") || text.contains("merge conflict") {
        GitErrorKind::MergeConflict
    } else if text.contains("index.lock") || text.contains("another git process") {
        GitErrorKind::RepositoryBusy
    } else {
        GitErrorKind::Other
    }
}

fn read_limited<R: Read>(mut reader: R) -> (String, bool) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buffer.len() < OUTPUT_LIMIT {
                    let remaining = OUTPUT_LIMIT - buffer.len();
                    let take = n.min(remaining);
                    buffer.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (String::from_utf8_lossy(&buffer).to_string(), truncated)
}

/// 通用进程执行器：超时强制终止，stdout/stderr 分别限长。
pub fn run_program(
    program: &str,
    args: &[&str],
    cwd: &Path,
    timeout: Duration,
) -> std::io::Result<GitOutput> {
    let mut command = Command::new(program);
    command
        .current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    spawn_and_wait(command, timeout)
}

fn spawn_and_wait(mut command: Command, timeout: Duration) -> std::io::Result<GitOutput> {
    let mut child = command.spawn()?;

    let stdout_handle = child.stdout.take().map(|s| thread::spawn(move || read_limited(s)));
    let stderr_handle = child.stderr.take().map(|s| thread::spawn(move || read_limited(s)));

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let mut code = None;
    loop {
        match child.try_wait()? {
            Some(status) => {
                code = status.code();
                break;
            }
            None => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        }
    }

    let (stdout, out_truncated) = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_else(|| (String::new(), false));
    let (stderr, err_truncated) = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_else(|| (String::new(), false));

    Ok(GitOutput {
        success: code == Some(0) && !timed_out,
        code,
        stdout,
        stderr,
        timed_out,
        truncated: out_truncated || err_truncated,
    })
}

/// 使用参数数组执行 Git，禁用交互提示与 hooks，并设置超时和输出上限。
pub fn run_git(cwd: &Path, args: &[&str], timeout: Duration) -> std::io::Result<GitOutput> {
    let hook_dir = cwd.join(".git").join("quicknote-no-hooks");
    let mut command = Command::new("git");
    command
        .current_dir(cwd)
        .args([
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.safecrlf=false",
            "-c",
            "credential.helper=",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.quotepath=false",
            "-c",
            &format!("safe.directory={}", cwd.to_string_lossy()),
            "-c",
            &format!("core.hooksPath={}", hook_dir.to_string_lossy()),
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    spawn_and_wait(command, timeout)
}

/// 同一仓库的写操作互斥锁，避免并发执行 Git 写命令。
#[derive(Default)]
pub struct RepoLock {
    inner: Mutex<()>,
}

impl RepoLock {
    pub fn acquire(&self) -> MutexGuard<'_, ()> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Default, Clone)]
pub struct LockRegistry {
    inner: Arc<Mutex<HashMap<PathBuf, Arc<RepoLock>>>>,
}

impl LockRegistry {
    pub fn lock_for(&self, repo: &Path) -> Arc<RepoLock> {
        let key = repo.to_path_buf();
        let mut guard = self.inner.lock().expect("lock registry poisoned");
        guard.entry(key).or_default().clone()
    }
}

/// 检测仓库是否处于未完成的 merge/rebase/cherry-pick 状态。
pub fn repo_operation_in_progress(cwd: &Path) -> Vec<String> {
    let git_dir = cwd.join(".git");
    let mut found = Vec::new();
    for (marker, label) in [
        ("MERGE_HEAD", "merge"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if git_dir.join(marker).exists() {
            found.push(label.to_string());
        }
    }
    found
}

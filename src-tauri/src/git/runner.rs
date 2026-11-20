use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::domain::dto::GitStatus;
use crate::domain::error::{AppError, ErrorCode};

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

/// 把 Git 错误归类为产品错误码，避免把原始 stderr 直接抛给用户。
pub fn classify(stderr: &str, timed_out: bool) -> ErrorCode {
    if timed_out {
        return ErrorCode::GitTimeout;
    }
    let text = stderr.to_lowercase();
    if text.contains("not a git repository") {
        ErrorCode::GitNotARepository
    } else if text.contains("authentication failed")
        || text.contains("terminal prompts disabled")
        || text.contains("could not read username")
        || text.contains("invalid username or password")
    {
        ErrorCode::GitAuthenticationFailed
    } else if text.contains("permission denied") || text.contains("access denied") {
        ErrorCode::GitPermissionDenied
    } else if text.contains("could not resolve host")
        || text.contains("unable to access")
        || text.contains("connection refused")
        || text.contains("connection timed out")
        || text.contains("early eof")
    {
        ErrorCode::GitNetworkError
    } else if text.contains("conflict") || text.contains("merge conflict") {
        ErrorCode::GitMergeConflict
    } else if text.contains("index.lock") || text.contains("another git process") {
        ErrorCode::GitRepositoryBusy
    } else {
        ErrorCode::InternalError
    }
}

fn read_limited<R: Read>(mut reader: R) -> (String, bool) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                if buffer.len() < OUTPUT_LIMIT {
                    let remaining = OUTPUT_LIMIT - buffer.len();
                    let take = count.min(remaining);
                    buffer.extend_from_slice(&chunk[..take]);
                    if take < count {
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

fn spawn_and_wait(mut command: Command, timeout: Duration) -> std::io::Result<GitOutput> {
    let mut child = command.spawn()?;
    let stdout_handle = child
        .stdout
        .take()
        .map(|stdout| thread::spawn(move || read_limited(stdout)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|stderr| thread::spawn(move || read_limited(stderr)));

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

    let (stdout, stdout_truncated) = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_else(|| (String::new(), false));
    let (stderr, stderr_truncated) = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_else(|| (String::new(), false));

    Ok(GitOutput {
        success: code == Some(0) && !timed_out,
        code,
        stdout,
        stderr,
        timed_out,
        truncated: stdout_truncated || stderr_truncated,
    })
}

/// 使用参数数组执行 Git，固定工作目录、禁用交互提示与 hooks、限制输出与超时。
pub fn run_git(cwd: &Path, args: &[&str], timeout: Duration) -> Result<GitOutput, AppError> {
    if !cwd.is_dir() {
        return Err(AppError::new(ErrorCode::InvalidPath, "Git 工作目录不存在"));
    }
    let hook_dir = cwd.join(".git").join("quicknote-no-hooks");
    let safe_directory = format!("safe.directory={}", cwd.to_string_lossy());
    let hooks_path = format!("core.hooksPath={}", hook_dir.to_string_lossy());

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
            &safe_directory,
            "-c",
            &hooks_path,
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    spawn_and_wait(command, timeout).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => AppError::new(
            ErrorCode::GitNotInstalled,
            "未找到 Git，请先安装 Git for Windows",
        ),
        _ => AppError::new(ErrorCode::IoError, "启动 Git 进程失败").with_details(error.to_string()),
    })
}

/// 只读仓库状态。M5 的写操作必须在此基础上增加仓库级互斥与预览。
pub fn status(cwd: &Path) -> Result<GitStatus, AppError> {
    let probe = run_git(
        cwd,
        &["rev-parse", "--is-inside-work-tree"],
        Duration::from_secs(10),
    )?;
    if !probe.success || probe.stdout.trim() != "true" {
        return Ok(GitStatus {
            is_repo: false,
            branch: None,
            dirty_files: 0,
            has_untracked: false,
        });
    }

    let branch_output = run_git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"], DEFAULT_TIMEOUT)?;
    let status_output = run_git(
        cwd,
        &["status", "--porcelain=v2", "--untracked-files=normal"],
        DEFAULT_TIMEOUT,
    )?;
    log::debug!(
        "Git 状态查询退出码 {:?}，输出截断={}",
        status_output.code,
        status_output.truncated
    );
    if !status_output.success {
        return Err(AppError::new(
            classify(&status_output.stderr, status_output.timed_out),
            "读取 Git 仓库状态失败",
        )
        .with_details(status_output.stderr.chars().take(2000).collect::<String>()));
    }

    let lines: Vec<&str> = status_output
        .stdout
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    Ok(GitStatus {
        is_repo: true,
        branch: if branch_output.success {
            Some(branch_output.stdout.trim().to_string())
        } else {
            None
        },
        dirty_files: lines.len() as u32,
        has_untracked: lines.iter().any(|line| line.starts_with("? ")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git_available() -> bool {
        run_git(
            &std::env::temp_dir(),
            &["--version"],
            Duration::from_secs(5),
        )
        .map(|output| output.success)
        .unwrap_or(false)
    }

    #[test]
    fn reports_git_version() {
        if !git_available() {
            eprintln!("Git 不可用，跳过版本测试");
            return;
        }
        let output = run_git(
            &std::env::temp_dir(),
            &["--version"],
            Duration::from_secs(5),
        )
        .expect("执行 git --version");
        assert!(output.stdout.to_lowercase().contains("git version"));
    }

    #[test]
    fn detects_repository_status_in_temp_dir() {
        if !git_available() {
            eprintln!("Git 不可用，跳过仓库状态测试");
            return;
        }
        let dir = tempfile::tempdir().expect("临时目录");
        let init = run_git(dir.path(), &["init"], Duration::from_secs(10)).expect("git init");
        assert!(init.success, "git init 失败：{}", init.stderr);
        std::fs::write(dir.path().join("note.md"), "# note").expect("写入文件");

        let status = status(dir.path()).expect("读取仓库状态");
        assert!(status.is_repo);
        assert!(status.dirty_files >= 1);
        assert!(status.has_untracked);
    }
}

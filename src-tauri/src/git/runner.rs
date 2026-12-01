use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::domain::dto::GitStatus;
use crate::domain::error::{AppError, ErrorCode};
use crate::git::auth::GitAuth;

pub const OUTPUT_LIMIT: usize = 64 * 1024;
pub const BINARY_OUTPUT_LIMIT: usize = 16 * 1024 * 1024;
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
        || text.contains("returned error: 401")
    {
        ErrorCode::GitAuthenticationFailed
    } else if text.contains("permission denied")
        || text.contains("access denied")
        || text.contains("write access to repository not granted")
        || text.contains("returned error: 403")
        || text.contains("returned error: 404")
    {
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

fn read_bytes_limited<R: Read>(mut reader: R, limit: usize) -> (Vec<u8>, bool) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                if buffer.len() < limit {
                    let remaining = limit - buffer.len();
                    let take = count.min(remaining);
                    buffer.extend_from_slice(&chunk[..take]);
                    if take < count {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => {
                truncated = true;
                break;
            }
        }
    }
    (buffer, truncated)
}

fn read_limited<R: Read>(reader: R, limit: usize) -> (String, bool) {
    let (buffer, truncated) = read_bytes_limited(reader, limit);
    (String::from_utf8_lossy(&buffer).to_string(), truncated)
}

fn spawn_and_wait(
    mut command: Command,
    timeout: Duration,
    limit: usize,
) -> std::io::Result<GitOutput> {
    let mut child = command.spawn()?;
    let stdout_handle = child
        .stdout
        .take()
        .map(|stdout| thread::spawn(move || read_limited(stdout, limit)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|stderr| thread::spawn(move || read_limited(stderr, limit)));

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

fn build_command(
    cwd: &Path,
    args: &[&str],
    auth: Option<&GitAuth>,
    index: Option<&Path>,
) -> Result<Command, AppError> {
    if !cwd.is_dir() {
        return Err(AppError::new(ErrorCode::InvalidPath, "Git 工作目录不存在"));
    }
    let safe_directory = format!("safe.directory={}", cwd.to_string_lossy());
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let hooks_path = format!("core.hooksPath={null}");

    let mut command = Command::new("git");
    // Discard inherited repository/index/config overrides, trace destinations and helpers.
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(key);
        }
    }
    command
        .current_dir(cwd)
        .args([
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.safecrlf=false",
            "-c",
            "core.longpaths=true",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "credential.helper=",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.quotepath=false",
            "-c",
            "http.sslVerify=true",
            "-c",
            "http.followRedirects=false",
            "-c",
            "fetch.recurseSubmodules=false",
            "-c",
            "fetch.fsckObjects=true",
            "-c",
            "push.recurseSubmodules=no",
            "-c",
            "push.followTags=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            &safe_directory,
            "-c",
            &hooks_path,
        ])
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env(
            "GIT_ALLOW_PROTOCOL",
            if cfg!(debug_assertions) {
                "https:file:http"
            } else {
                "https:file"
            },
        )
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // 发布版是 Windows GUI 子系统、没有控制台；Git for Windows（MSYS2）在无控制台时
    // 偶发以 0xC000013A（STATUS_CONTROL_C_EXIT）退出。CREATE_NO_WINDOW 让子进程不再
    // 尝试分配控制台，避免该竞态；调试版同样生效，行为一致。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some((auth, remote)) = auth.zip(args.iter().find_map(|arg| authentication_url(arg))) {
        auth.apply(&mut command, &remote);
    }
    if let Some(index) = index {
        // Git for Windows rejects the Win32 verbatim prefix on GIT_INDEX_FILE.
        command.env(
            "GIT_INDEX_FILE",
            crate::filesystem::paths::display_path(index),
        );
    }
    Ok(command)
}

fn authentication_url(value: &str) -> Option<url::Url> {
    let url = url::Url::parse(value).ok()?;
    let approved = matches!(
        (url.scheme(), url.host_str()),
        ("https", Some("gitee.com" | "github.com"))
    ) && url.port().is_none();
    let loopback = cfg!(debug_assertions)
        && matches!(
            (url.scheme(), url.host_str()),
            ("http", Some("127.0.0.1" | "localhost"))
        );
    if (approved || loopback)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.query().is_none()
    {
        Some(url)
    } else {
        None
    }
}

fn map_spawn_error(error: std::io::Error) -> AppError {
    match error.kind() {
        std::io::ErrorKind::NotFound => AppError::new(
            ErrorCode::GitNotInstalled,
            "未找到 Git，请先安装 Git for Windows",
        ),
        _ => AppError::new(ErrorCode::IoError, "启动 Git 进程失败").with_details(error.to_string()),
    }
}

/// 使用参数数组执行 Git，固定工作目录、禁用交互提示与 hooks、限制输出与超时。
pub fn run_git(cwd: &Path, args: &[&str], timeout: Duration) -> Result<GitOutput, AppError> {
    run_git_with_auth(cwd, args, timeout, None)
}

pub fn run_git_with_auth(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
) -> Result<GitOutput, AppError> {
    let command = build_command(cwd, args, auth, None)?;
    spawn_and_wait(command, timeout, OUTPUT_LIMIT).map_err(map_spawn_error)
}

pub(super) fn run_git_index(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    index: &Path,
) -> Result<GitOutput, AppError> {
    let command = build_command(cwd, args, None, Some(index))?;
    spawn_and_wait(command, timeout, OUTPUT_LIMIT).map_err(map_spawn_error)
}

#[derive(Debug, Clone)]
pub struct GitBytesOutput {
    pub success: bool,
    pub stdout: Vec<u8>,
    pub truncated: bool,
}

/// 读取可能为二进制的内容（`git show` 等），上限 16MB。
pub fn run_git_bytes(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
) -> Result<GitBytesOutput, AppError> {
    run_git_bytes_input(cwd, args, timeout, auth, None, BINARY_OUTPUT_LIMIT)
}

pub(super) fn run_git_bytes_input(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
    input: Option<Vec<u8>>,
    output_limit: usize,
) -> Result<GitBytesOutput, AppError> {
    run_git_bytes_index(cwd, args, timeout, auth, input, output_limit, None)
}

pub(super) fn run_git_bytes_index(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    auth: Option<&GitAuth>,
    input: Option<Vec<u8>>,
    output_limit: usize,
    index: Option<&Path>,
) -> Result<GitBytesOutput, AppError> {
    let mut command = build_command(cwd, args, auth, index)?;
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command.spawn().map_err(map_spawn_error)?;
    let input_handle = child
        .stdin
        .take()
        .zip(input)
        .map(|(mut stdin, input)| thread::spawn(move || stdin.write_all(&input)));
    let stdout_handle = child
        .stdout
        .take()
        .map(|stdout| thread::spawn(move || read_bytes_limited(stdout, output_limit)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|stderr| thread::spawn(move || read_limited(stderr, OUTPUT_LIMIT)));

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let mut code = None;
    loop {
        match child.try_wait().map_err(map_spawn_error)? {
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
        .unwrap_or_else(|| (Vec::new(), false));
    let input_complete = input_handle.is_none_or(|handle| matches!(handle.join(), Ok(Ok(()))));
    let _ = stderr_handle.map(|handle| handle.join());
    Ok(GitBytesOutput {
        success: code == Some(0) && !timed_out && input_complete,
        stdout,
        truncated: stdout_truncated,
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
    if !status_output.success || status_output.truncated {
        return Err(AppError::new(
            classify(&status_output.stderr, status_output.timed_out),
            "读取 Git 仓库状态失败",
        )
        .with_details(format!(
            "code={:?} timed_out={}",
            status_output.code, status_output.timed_out
        )));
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
    fn classifies_auth_network_permission_and_busy_errors() {
        assert_eq!(
            classify(
                "fatal: Authentication failed for 'https://gitee.com'",
                false
            ),
            ErrorCode::GitAuthenticationFailed
        );
        assert_eq!(
            classify(
                "fatal: unable to access 'https://gitee.com': Could not resolve host",
                false
            ),
            ErrorCode::GitNetworkError
        );
        assert_eq!(
            classify("remote: Permission denied to user", false),
            ErrorCode::GitPermissionDenied
        );
        assert_eq!(
            classify(
                "fatal: Unable to create '.git/index.lock': File exists",
                false
            ),
            ErrorCode::GitRepositoryBusy
        );
        assert_eq!(
            classify(
                "fatal: Unable to create '.git/index.lock': File exists",
                true
            ),
            ErrorCode::GitTimeout
        );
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

//! Console companion. No filesystem note access and no implicit application launch.
#[path = "../agent_protocol.rs"]
mod agent_protocol;
use agent_protocol::{
    check_peer, endpoint, read_frame, send_frame, Request, MAX_BODY, MAX_REPLY, MAX_REQUEST,
};
use serde_json::{json, Value};
use std::io::{IsTerminal, Read};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::windows::named_pipe::ClientOptions;

const HELP: &str = "QuickNote CLI · 在 QuickNote 工作区管理中先开启命令行授权
quicknote-cli status
quicknote-cli list --session ID [--limit 20]
quicknote-cli search 关键词 --session ID [--limit 20]
quicknote-cli read 相对路径.md --session ID
quicknote-cli capture 新标题 --session ID --stdin
所有操作输出 UTF-8 JSON。只读取已保存的文本，只新建文件。正文从标准输入读取，最大 256 KiB。";

fn parse(args: &[String], mut input: impl Read) -> Result<Request, &'static str> {
    let strings: Vec<_> = args.iter().map(|s| s.as_str()).collect();
    if strings == ["status"] {
        return Ok(Request::Status);
    }
    let mut session = None;
    let mut limit = None;
    let mut stdin = false;
    let mut rest = strings.iter().skip(1);
    let mut value = None;
    while let Some(&arg) = rest.next() {
        match arg {
            "--session" if session.is_none() => session = rest.next().copied(),
            "--limit" if limit.is_none() => {
                let parsed = rest
                    .next()
                    .and_then(|n| n.parse::<u32>().ok())
                    .filter(|n| (1..=100).contains(n));
                limit = Some(parsed.ok_or("limit 需要 1 到 100 之间的整数")?);
            }
            "--stdin" if !stdin => stdin = true,
            other if !other.starts_with("--") && value.is_none() && !other.trim().is_empty() => {
                value = Some(other)
            }
            _ => return Err("参数无效，使用 --help 查看用法"),
        }
    }
    let session = session
        .filter(|s| uuid::Uuid::parse_str(s).is_ok())
        .ok_or("请用 status 核对本次授权，再指定 --session")?
        .to_string();
    match (strings.first().copied(), value, stdin) {
        (Some("list"), None, false) => Ok(Request::List {
            session,
            limit: limit.unwrap_or(20),
        }),
        (Some("search"), Some(query), false) => Ok(Request::Search {
            session,
            query: query.into(),
            limit: limit.unwrap_or(20),
        }),
        (Some("read"), Some(path), false) if limit.is_none() => Ok(Request::Read {
            session,
            path: path.into(),
        }),
        (Some("capture"), Some(title), true) if limit.is_none() => {
            let mut content = String::new();
            input
                .by_ref()
                .take(MAX_BODY as u64 + 1)
                .read_to_string(&mut content)
                .map_err(|_| "需要 UTF-8 正文")?;
            if content.trim().is_empty() || content.len() > MAX_BODY {
                return Err("正文为空或超过 256 KiB");
            }
            Ok(Request::Capture {
                session,
                title: title.into(),
                content,
            })
        }
        _ => Err("命令或参数无效，使用 --help 查看用法"),
    }
}

type Failure = (u8, &'static str, &'static str);
const OFF: Failure = (
    3,
    "NOT_GRANTED",
    "请打开同目录的 QuickNote，在工作区管理中确认本次授权",
);
const UNKNOWN: Failure = (
    5,
    "UNCONFIRMED",
    "未收到完整响应。若刚才新建了笔记，请先在 QuickNote 核对结果，不要自动重试",
);
async fn invoke(request: Request) -> Result<Value, Failure> {
    let payload =
        serde_json::to_vec(&request).map_err(|_| (2, "INVALID_ARGUMENT", "无法编码请求"))?;
    if payload.len() > MAX_REQUEST {
        return Err((2, "INVALID_ARGUMENT", "请求过大"));
    }
    let address = endpoint().map_err(|_| OFF)?;
    let mut pipe =
        ClientOptions::new()
            .open(address)
            .map_err(|error| match error.raw_os_error() {
                Some(231) => (3, "BUSY", "QuickNote 正在处理其他请求，请稍后重试"),
                _ => OFF,
            })?;
    check_peer(&pipe, false).map_err(|_| OFF)?;
    send_frame(&mut pipe, &payload, MAX_REQUEST)
        .await
        .map_err(|_| UNKNOWN)?;
    let reply = read_frame(&mut pipe, MAX_REPLY)
        .await
        .map_err(|_| UNKNOWN)?;
    // Acknowledge after reading the complete message. No retry of a mutation.
    let _ = pipe.write_u8(1).await;
    serde_json::from_slice(&reply).map_err(|_| UNKNOWN)
}

fn run() -> Result<Value, Failure> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.is_empty() || args == ["--help"] || args == ["help"] {
        return Ok(json!({"ok":true,"help":HELP}));
    }
    if args == ["--version"] {
        return Ok(
            json!({"ok":true,"version":option_env!("QUICKNOTE_BUILD_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))}),
        );
    }
    if args.iter().any(|a| a == "--stdin") && std::io::stdin().is_terminal() {
        return Err((2, "INVALID_ARGUMENT", "请用管道或重定向提供 UTF-8 正文"));
    }
    let request =
        parse(&args, std::io::stdin().lock()).map_err(|msg| (2, "INVALID_ARGUMENT", msg))?;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| OFF)?;
    rt.block_on(async {
        tokio::time::timeout(Duration::from_secs(60), invoke(request))
            .await
            .map_err(|_| UNKNOWN)?
    })
}

fn main() -> std::process::ExitCode {
    let (reply, code) = match run() {
        Ok(value) if value["ok"] == true => (value, 0),
        Ok(value) => (value, 4),
        Err((code, kind, message)) => (
            json!({"ok":false,"error":{"code":kind,"message":message}}),
            code,
        ),
    };
    println!("{reply}");
    code.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "3a38336a-681d-446f-9758-f0ba2ab4dfef";
    fn check(args: &[&str], data: &[u8]) -> Result<Request, &'static str> {
        parse(
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            data,
        )
    }
    #[test]
    fn explicit_session_and_nonempty_stdin_required() {
        let args = ["capture", "新建", "--session", ID, "--stdin"];
        assert!(check(&args, b"").is_err());
        assert!(check(&args, &vec![97; MAX_BODY + 1]).is_err());
        assert!(
            matches!(check(&args,"中文".as_bytes()).unwrap(),Request::Capture{content,..} if content=="中文")
        );
        assert!(check(&["read", "a.md"], b"").is_err());
        assert!(check(&["list", "--session", ID, "--limit", "101"], b"").is_err());
        assert!(check(&["capture", "file", "--session", ID, "--overwrite"], b"x").is_err());
        assert!(check(&["delete", "file", "--session", ID], b"").is_err());
        assert!(check(&["search", "测试", "--session", ID], b"").is_ok());
    }
}

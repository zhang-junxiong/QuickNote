// Git credential helper（Spike）：从 Windows 凭据管理器读取假 Token，
// 通过 stdin/stdout 协议交给 Git，避免 Token 出现在命令行参数中。
use std::io::{self, Read, Write};

const SERVICE: &str = "QuickNoteSpike";

fn main() {
    let mut request = String::new();
    if io::stdin().read_to_string(&mut request).is_err() {
        std::process::exit(1);
    }
    let account =
        std::env::var("QN_SPIKE_CRED_ACCOUNT").unwrap_or_else(|_| "gitee-token-test".to_string());
    let username =
        std::env::var("QN_SPIKE_CRED_USERNAME").unwrap_or_else(|_| "spike-user".to_string());

    // 只响应 credential fill/get 请求，不响应 store/erase 以外的未知动作。
    if !request.contains("host=") {
        return;
    }

    let entry = match keyring::Entry::new(SERVICE, &account) {
        Ok(entry) => entry,
        Err(_) => return,
    };
    let secret = match entry.get_password() {
        Ok(secret) => secret,
        Err(keyring::Error::NoEntry) => return,
        Err(_) => return,
    };

    let mut stdout = io::stdout();
    let _ = writeln!(stdout, "username={username}");
    let _ = writeln!(stdout, "password={secret}");
    let _ = stdout.flush();
}

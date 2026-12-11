use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;

use keyring::Entry;
use tempfile::TempDir;

const SERVICE: &str = "QuickNoteSpike";
const ACCOUNT: &str = "gitee-token-test";
const TOKEN: &str = "spike-fake-token-0000";

/// 凭据测试共享同一 Windows 凭据条目，必须串行执行。
static CRED_LOCK: Mutex<()> = Mutex::new(());

fn entry() -> Entry {
    Entry::new(SERVICE, ACCOUNT).expect("创建凭据条目失败")
}

#[test]
fn s7_01_凭据读写更新删除() {
    let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry();
    let _ = entry.delete_credential();

    entry.set_password(TOKEN).expect("写入凭据失败");
    assert_eq!(entry.get_password().unwrap(), TOKEN);

    entry.set_password("spike-fake-token-1111").unwrap();
    assert_eq!(entry.get_password().unwrap(), "spike-fake-token-1111");

    entry.delete_credential().expect("删除凭据失败");
    assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
}

#[test]
fn s7_02_git_credential_helper_协议注入() {
    let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry();
    entry.set_password(TOKEN).expect("写入假凭据失败");
    let temp = TempDir::new().unwrap();
    let helper = env!("CARGO_BIN_EXE_qn-cred-helper").replace('\\', "/");
    let helper_config = format!("credential.helper=!{helper}");

    // Token 不应出现在 argv 中
    let argv_joined = format!("-c credential.helper= -c {helper_config} credential fill");
    assert!(!argv_joined.contains(TOKEN), "Token 出现在命令行参数中");

    let mut child = Command::new("git")
        .current_dir(temp.path())
        .args([
            "-c",
            "credential.helper=",
            "-c",
            &helper_config,
            "credential",
            "fill",
        ])
        .env("QN_SPIKE_CRED_ACCOUNT", ACCOUNT)
        .env("QN_SPIKE_CRED_USERNAME", "spike-user")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("启动 git credential fill 失败");

    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"protocol=https\nhost=gitee.com\n\n")
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert!(
        stdout.contains(&format!("password={TOKEN}")),
        "helper 未返回凭据。stdout={stdout} stderr={stderr}"
    );
    assert!(stdout.contains("username=spike-user"));
    assert!(!stderr.contains(TOKEN), "Token 泄漏到 stderr");

    entry.delete_credential().unwrap();
}

#[test]
fn s7_03_凭据删除后_helper_不返回内容() {
    let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entry = entry();
    let _ = entry.delete_credential();
    let temp = TempDir::new().unwrap();
    let helper = env!("CARGO_BIN_EXE_qn-cred-helper").replace('\\', "/");
    let helper_config = format!("credential.helper=!{helper}");

    let mut child = Command::new("git")
        .current_dir(temp.path())
        .args([
            "-c",
            "credential.helper=",
            "-c",
            &helper_config,
            "credential",
            "fill",
        ])
        .env("QN_SPIKE_CRED_ACCOUNT", ACCOUNT)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"protocol=https\nhost=gitee.com\n\n")
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(!stdout.contains("password="), "无凭据时仍返回了密码");
}

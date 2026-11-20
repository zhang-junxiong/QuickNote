use crate::domain::dto::CredentialStatus;
use crate::domain::error::AppError;
use crate::security::credentials::{CredentialStore, WindowsCredentialStore};

/// 只返回“是否已配置”，绝不向前端返回 Token 明文。
#[tauri::command]
pub fn security_credential_status(account: String) -> Result<CredentialStatus, AppError> {
    let store = WindowsCredentialStore::default();
    let configured = store.get(&account)?.is_some();
    log::info!("凭据状态查询完成（configured={configured}）");
    Ok(CredentialStatus {
        account,
        configured,
    })
}

/// 写入 Windows 凭据管理器。Token 不进入配置文件、日志或命令行。
#[tauri::command]
pub fn security_credential_set(
    account: String,
    secret: String,
) -> Result<CredentialStatus, AppError> {
    let store = WindowsCredentialStore::default();
    store.set(&account, &secret)?;
    log::info!("凭据已写入 Windows 凭据管理器（account={account}）");
    Ok(CredentialStatus {
        account,
        configured: true,
    })
}

#[tauri::command]
pub fn security_credential_delete(account: String) -> Result<CredentialStatus, AppError> {
    let store = WindowsCredentialStore::default();
    store.delete(&account)?;
    log::info!("凭据已删除（account={account}）");
    Ok(CredentialStatus {
        account,
        configured: false,
    })
}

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

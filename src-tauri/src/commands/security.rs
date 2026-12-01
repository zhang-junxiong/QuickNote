use super::sync::SyncMainWindow;
use crate::domain::dto::CredentialStatus;
use crate::domain::error::AppError;
use crate::security::credentials::{CredentialStore, WindowsCredentialStore};
use crate::services::sync::GITEE_TOKEN_ACCOUNT;

fn require_legacy_gitee_account(account: &str) -> Result<(), AppError> {
    if account != GITEE_TOKEN_ACCOUNT {
        return Err(AppError::invalid_argument("此入口仅管理旧版 Gitee PAT"));
    }
    Ok(())
}

/// 只返回“是否已配置”，绝不向前端返回 Token 明文。
#[tauri::command]
pub fn security_credential_status(
    _caller: SyncMainWindow,
    account: String,
) -> Result<CredentialStatus, AppError> {
    require_legacy_gitee_account(&account)?;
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
    _caller: SyncMainWindow,
    account: String,
    secret: String,
) -> Result<CredentialStatus, AppError> {
    require_legacy_gitee_account(&account)?;
    let store = WindowsCredentialStore::default();
    store.set(&account, &secret)?;
    log::info!("旧版 Gitee PAT 已写入 Windows 凭据管理器");
    Ok(CredentialStatus {
        account,
        configured: true,
    })
}

#[tauri::command]
pub fn security_credential_delete(
    _caller: SyncMainWindow,
    account: String,
) -> Result<CredentialStatus, AppError> {
    require_legacy_gitee_account(&account)?;
    let store = WindowsCredentialStore::default();
    store.delete(&account)?;
    log::info!("旧版 Gitee PAT 已从 Windows 凭据管理器删除");
    Ok(CredentialStatus {
        account,
        configured: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_credential_command_only_targets_the_gitee_compatibility_slot() {
        assert!(require_legacy_gitee_account(GITEE_TOKEN_ACCOUNT).is_ok());
        assert!(require_legacy_gitee_account("github:42:access").is_err());
        assert!(require_legacy_gitee_account("openai").is_err());
    }
}

use crate::domain::error::{AppError, ErrorCode};

pub const DEFAULT_SERVICE: &str = "QuickNote.Gitee";

/// 凭据存储接口。正式实现使用 Windows Credential Manager；
/// 单元测试使用内存实现，避免写入真实凭据。
/// `set`/`delete` 将在 M5 的 Gitee 配置流程中使用。
#[allow(dead_code)]
pub trait CredentialStore: Send + Sync {
    fn set(&self, account: &str, secret: &str) -> Result<(), AppError>;
    fn get(&self, account: &str) -> Result<Option<String>, AppError>;
    fn delete(&self, account: &str) -> Result<(), AppError>;
}

pub struct WindowsCredentialStore {
    service: String,
}

impl WindowsCredentialStore {
    pub fn new(service: impl Into<String>) -> Self {
        let service = service.into();
        Self {
            service: if cfg!(feature = "portable") {
                format!("QuickNote.Portable.{service}")
            } else {
                service
            },
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, AppError> {
        validate_account(account)?;
        keyring::Entry::new(&self.service, account).map_err(|error| {
            AppError::new(
                ErrorCode::CredentialStoreUnavailable,
                "无法访问 Windows 凭据管理器",
            )
            .with_details(error.to_string())
        })
    }
}

impl Default for WindowsCredentialStore {
    fn default() -> Self {
        #[cfg(debug_assertions)]
        if let Some(test_id) = std::env::var("QUICKNOTE_TEST_GITEE_VAULT_ID")
            .ok()
            .and_then(|id| uuid::Uuid::parse_str(&id).ok())
        {
            return Self::new(format!("{DEFAULT_SERVICE}.Test.{}", test_id.simple()));
        }
        Self::new(DEFAULT_SERVICE)
    }
}

impl CredentialStore for WindowsCredentialStore {
    fn set(&self, account: &str, secret: &str) -> Result<(), AppError> {
        if secret.is_empty() {
            return Err(AppError::invalid_argument("凭据内容不能为空"));
        }
        self.entry(account)?.set_password(secret).map_err(|error| {
            AppError::new(
                ErrorCode::CredentialStoreUnavailable,
                "写入 Windows 凭据管理器失败",
            )
            .with_details(error.to_string())
        })
    }

    fn get(&self, account: &str) -> Result<Option<String>, AppError> {
        match self.entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(AppError::new(
                ErrorCode::CredentialStoreUnavailable,
                "读取 Windows 凭据管理器失败",
            )
            .with_details(error.to_string())),
        }
    }

    fn delete(&self, account: &str) -> Result<(), AppError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(AppError::new(
                ErrorCode::CredentialStoreUnavailable,
                "删除 Windows 凭据失败",
            )
            .with_details(error.to_string())),
        }
    }
}

pub fn validate_account(account: &str) -> Result<(), AppError> {
    let trimmed = account.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_argument("凭据账号不能为空"));
    }
    if trimmed.len() > 256 {
        return Err(AppError::invalid_argument("凭据账号过长"));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::invalid_argument("凭据账号包含非法字符"));
    }
    Ok(())
}

#[cfg(test)]
pub struct MemoryCredentialStore {
    values: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

#[cfg(test)]
impl MemoryCredentialStore {
    pub fn new() -> Self {
        Self {
            values: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}

#[cfg(test)]
impl Default for MemoryCredentialStore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
impl CredentialStore for MemoryCredentialStore {
    fn set(&self, account: &str, secret: &str) -> Result<(), AppError> {
        validate_account(account)?;
        if secret.is_empty() {
            return Err(AppError::invalid_argument("凭据内容不能为空"));
        }
        self.values
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn get(&self, account: &str) -> Result<Option<String>, AppError> {
        Ok(self
            .values
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(account)
            .cloned())
    }

    fn delete(&self, account: &str) -> Result<(), AppError> {
        self.values
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(account);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_profile_does_not_share_installed_credential_names() {
        for service in ["QuickNote.Cloud", "QuickNote.OpenAI", DEFAULT_SERVICE] {
            let store = WindowsCredentialStore::new(service);
            if cfg!(feature = "portable") {
                assert_eq!(store.service, format!("QuickNote.Portable.{service}"));
            } else {
                assert_eq!(store.service, service);
            }
        }
    }

    #[test]
    fn credential_store_roundtrip() {
        let store = MemoryCredentialStore::new();
        store.set("repo:demo", "fake-token").expect("写入凭据");
        assert_eq!(
            store.get("repo:demo").expect("读取凭据"),
            Some("fake-token".to_string())
        );
        store.delete("repo:demo").expect("删除凭据");
        assert_eq!(store.get("repo:demo").expect("再次读取"), None);
    }

    #[test]
    fn rejects_invalid_account() {
        assert_eq!(
            validate_account("   ").expect_err("空账号应失败").code,
            ErrorCode::InvalidArgument
        );
        assert!(validate_account("repo:demo").is_ok());
    }
}

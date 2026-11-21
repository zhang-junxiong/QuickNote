#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::Mutex;

use crate::domain::error::AppError;
use crate::security::credentials::{CredentialStore, WindowsCredentialStore};

pub const CLOUD_VAULT_SERVICE: &str = "QuickNote.Cloud";

/// 只在 Rust 内部持有的密钥字符串；禁止 Serialize/Debug 明文输出。
#[derive(Clone, PartialEq, Eq)]
pub struct SecretString(String);

impl SecretString {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl std::fmt::Debug for SecretString {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SecretString(<redacted>)")
    }
}

pub trait SecretVault: Send + Sync {
    fn set(&self, account: &str, secret: &SecretString) -> Result<(), AppError>;
    fn get(&self, account: &str) -> Result<Option<SecretString>, AppError>;
    fn delete(&self, account: &str) -> Result<(), AppError>;
}

pub struct WindowsCloudVault {
    store: WindowsCredentialStore,
}

impl Default for WindowsCloudVault {
    fn default() -> Self {
        Self {
            store: WindowsCredentialStore::new(CLOUD_VAULT_SERVICE),
        }
    }
}

impl SecretVault for WindowsCloudVault {
    fn set(&self, account: &str, secret: &SecretString) -> Result<(), AppError> {
        if secret.is_empty() {
            return Err(AppError::invalid_argument("凭据内容不能为空"));
        }
        self.store.set(account, secret.expose())
    }

    fn get(&self, account: &str) -> Result<Option<SecretString>, AppError> {
        Ok(self.store.get(account)?.map(SecretString::new))
    }

    fn delete(&self, account: &str) -> Result<(), AppError> {
        self.store.delete(account)
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct MemoryVault {
    values: Mutex<HashMap<String, String>>,
}

#[cfg(test)]
impl SecretVault for MemoryVault {
    fn set(&self, account: &str, secret: &SecretString) -> Result<(), AppError> {
        if secret.is_empty() {
            return Err(AppError::invalid_argument("凭据内容不能为空"));
        }
        self.values
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(account.to_string(), secret.expose().to_string());
        Ok(())
    }

    fn get(&self, account: &str) -> Result<Option<SecretString>, AppError> {
        Ok(self
            .values
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(account)
            .cloned()
            .map(SecretString::new))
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
    fn secret_debug_is_redacted() {
        let secret = SecretString::new("ghu_secret");
        assert!(!format!("{secret:?}").contains("ghu_secret"));
    }

    #[test]
    fn memory_vault_roundtrip() {
        let vault = MemoryVault::default();
        vault
            .set("account:access", &SecretString::new("token"))
            .expect("写入");
        assert_eq!(
            vault
                .get("account:access")
                .expect("读取")
                .map(|value| value.expose().to_string()),
            Some("token".to_string())
        );
        vault.delete("account:access").expect("删除");
        assert!(vault.get("account:access").expect("再次读取").is_none());
    }
}

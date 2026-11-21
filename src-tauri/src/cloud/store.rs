use std::path::{Path, PathBuf};

use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::filesystem::paths::WorkspaceRoot;
use crate::services::storage;

use super::model::{
    AccountsFile, CloudAccount, CloudCredential, CredentialsFile, WorkspaceRemoteBinding,
    CLOUD_SCHEMA_VERSION,
};

#[derive(Clone)]
pub struct CloudStore {
    root: PathBuf,
}

impl CloudStore {
    pub fn new(data_dir: &Path) -> Result<Self, AppError> {
        let root = data_dir.join("cloud");
        std::fs::create_dir_all(root.join("bindings"))?;
        Ok(Self { root })
    }

    fn accounts_path(&self) -> PathBuf {
        self.root.join("accounts.json")
    }

    fn credentials_path(&self) -> PathBuf {
        self.root.join("credentials.json")
    }

    fn bindings_dir(&self) -> PathBuf {
        self.root.join("bindings")
    }

    fn binding_path(&self, workspace_hash: &str) -> PathBuf {
        self.bindings_dir().join(format!("{workspace_hash}.json"))
    }

    fn backup(&self, source: &Path, suffix: &str) {
        if !source.exists() {
            return;
        }
        let target = source.with_file_name(format!(
            "{}.{suffix}",
            source
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("accounts.json")
        ));
        if let Err(error) = std::fs::copy(source, target) {
            log::warn!("备份云端数据失败：{error}");
        }
    }

    /// 逐条解析账户；单条损坏不会清空整个列表。
    /// `needsreauth` 旧值会在无损坏记录时原子迁移为 `needs_reauth`，并保留原始备份。
    pub fn load_accounts(&self) -> AccountsFile {
        let path = self.accounts_path();
        let Ok(text) = std::fs::read_to_string(&path) else {
            return AccountsFile {
                schema_version: CLOUD_SCHEMA_VERSION,
                accounts: Vec::new(),
            };
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
            log::warn!("云端账号文件不是有效 JSON，已保留原文件");
            return AccountsFile {
                schema_version: CLOUD_SCHEMA_VERSION,
                accounts: Vec::new(),
            };
        };
        let Some(items) = value.get("accounts").and_then(|items| items.as_array()) else {
            log::warn!("云端账号文件缺少 accounts 数组，已保留原文件");
            return AccountsFile {
                schema_version: CLOUD_SCHEMA_VERSION,
                accounts: Vec::new(),
            };
        };
        let mut accounts = Vec::new();
        let mut legacy_status = false;
        let mut skipped = 0usize;
        for (index, item) in items.iter().enumerate() {
            if item
                .get("status")
                .and_then(|status| status.as_str())
                .map(|status| status == "needsreauth")
                .unwrap_or(false)
            {
                legacy_status = true;
            }
            match serde_json::from_value::<CloudAccount>(item.clone()) {
                Ok(account) => accounts.push(account),
                Err(error) => {
                    skipped += 1;
                    log::warn!("跳过无法解析的云端账号记录（index={index}）：{error}");
                }
            }
        }
        if legacy_status && skipped == 0 {
            self.backup(&path, "pre-m5.2-c1.bak");
            if let Err(error) = self.save_accounts(&accounts) {
                log::warn!("迁移云端账号状态失败：{error}");
            } else {
                log::info!("已将云端账号状态迁移为 snake_case");
            }
        } else if skipped > 0 {
            log::warn!("云端账号文件有 {skipped} 条无法解析记录，已保留原文件");
        }
        AccountsFile {
            schema_version: CLOUD_SCHEMA_VERSION,
            accounts,
        }
    }

    pub fn save_accounts(&self, accounts: &[CloudAccount]) -> Result<(), AppError> {
        self.backup(&self.accounts_path(), "bak");
        let text = serde_json::to_string_pretty(&AccountsFile {
            schema_version: CLOUD_SCHEMA_VERSION,
            accounts: accounts.to_vec(),
        })
        .map_err(|error| {
            AppError::internal("账号数据序列化失败").with_details(error.to_string())
        })?;
        atomic::write_atomic(&self.accounts_path(), text.as_bytes())
    }

    pub fn load_credentials(&self) -> CredentialsFile {
        let Ok(text) = std::fs::read_to_string(self.credentials_path()) else {
            return CredentialsFile {
                schema_version: CLOUD_SCHEMA_VERSION,
                credentials: Vec::new(),
            };
        };
        serde_json::from_str::<CredentialsFile>(&text).unwrap_or(CredentialsFile {
            schema_version: CLOUD_SCHEMA_VERSION,
            credentials: Vec::new(),
        })
    }

    pub fn save_credentials(&self, credentials: &[CloudCredential]) -> Result<(), AppError> {
        let text = serde_json::to_string_pretty(&CredentialsFile {
            schema_version: CLOUD_SCHEMA_VERSION,
            credentials: credentials.to_vec(),
        })
        .map_err(|error| {
            AppError::internal("凭据元数据序列化失败").with_details(error.to_string())
        })?;
        atomic::write_atomic(&self.credentials_path(), text.as_bytes())
    }

    pub fn load_binding(&self, root: &WorkspaceRoot) -> Option<WorkspaceRemoteBinding> {
        let path = self.binding_path(&storage::workspace_hash(root));
        let text = std::fs::read_to_string(path).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn save_binding(&self, binding: &WorkspaceRemoteBinding) -> Result<(), AppError> {
        let path = self.binding_path(&binding.workspace_hash);
        let text = serde_json::to_string_pretty(binding).map_err(|error| {
            AppError::internal("远端绑定序列化失败").with_details(error.to_string())
        })?;
        atomic::write_atomic(&path, text.as_bytes())
    }

    pub fn delete_binding(&self, workspace_hash: &str) -> Result<bool, AppError> {
        let path = self.binding_path(workspace_hash);
        match std::fs::remove_file(path) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    pub fn binding_count_for_account(&self, account_id: &str) -> u32 {
        self.all_bindings()
            .iter()
            .filter(|binding| binding.account_id.as_deref() == Some(account_id))
            .count() as u32
    }

    pub fn all_bindings(&self) -> Vec<WorkspaceRemoteBinding> {
        let Ok(entries) = std::fs::read_dir(self.bindings_dir()) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) != Some("json") {
                    return None;
                }
                let text = std::fs::read_to_string(path).ok()?;
                serde_json::from_str(&text).ok()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::model::{AccountStatus, RepositoryInfo, RepositoryPermissions};

    #[test]
    fn saves_and_loads_accounts_and_bindings() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        let account = CloudAccount {
            id: "uuid-1".to_string(),
            provider: "github".to_string(),
            provider_user_id: "42".to_string(),
            login: "octocat".to_string(),
            display_name: None,
            avatar_url: None,
            status: Default::default(),
            created_at: "2026-11-21T00:00:00Z".to_string(),
            last_used_at: None,
            token_expires_at: None,
            refresh_expires_at: None,
            scopes: Vec::new(),
            access_credential_ref: "uuid-1:access".to_string(),
            refresh_credential_ref: "uuid-1:refresh".to_string(),
        };
        store.save_accounts(&[account]).expect("保存账号");
        assert_eq!(store.load_accounts().accounts.len(), 1);

        let workspace = temp.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let binding = WorkspaceRemoteBinding {
            schema_version: CLOUD_SCHEMA_VERSION,
            workspace_hash: storage::workspace_hash(&root),
            mode: "oauth".to_string(),
            provider: "github".to_string(),
            account_id: Some("uuid-1".to_string()),
            repository: Some(RepositoryInfo {
                provider: "github".to_string(),
                provider_repo_id: "100".to_string(),
                owner: "octocat".to_string(),
                name: "notes".to_string(),
                full_name: "octocat/notes".to_string(),
                description: None,
                clone_url_https: "https://github.com/octocat/notes.git".to_string(),
                html_url: "https://github.com/octocat/notes".to_string(),
                private: true,
                visibility: "private".to_string(),
                default_branch: "main".to_string(),
                owner_type: "user".to_string(),
                permissions: Some(RepositoryPermissions {
                    admin: true,
                    push: true,
                    pull: true,
                }),
                is_empty: Some(true),
                updated_at: None,
            }),
            remote_url: "https://github.com/octocat/notes.git".to_string(),
            branch: "main".to_string(),
            last_sync_at: None,
            created_at: "2026-11-21T00:00:00Z".to_string(),
            updated_at: "2026-11-21T00:00:00Z".to_string(),
        };
        store.save_binding(&binding).expect("保存绑定");
        assert_eq!(
            store
                .load_binding(&root)
                .map(|value| value.remote_url)
                .as_deref(),
            Some("https://github.com/octocat/notes.git")
        );
        assert_eq!(store.binding_count_for_account("uuid-1"), 1);
        assert!(store.delete_binding(&binding.workspace_hash).expect("删除"));
        assert_eq!(store.binding_count_for_account("uuid-1"), 0);
    }

    #[test]
    fn migrates_legacy_needsreauth_and_keeps_backup() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        std::fs::write(
            temp.path().join("cloud/accounts.json"),
            serde_json::to_string_pretty(&serde_json::json!({
                "schemaVersion": 1,
                "accounts": [account_value("legacy-account", "needsreauth")]
            }))
            .expect("JSON"),
        )
        .expect("写入旧文件");
        let loaded = store.load_accounts();
        assert_eq!(loaded.accounts.len(), 1);
        assert_eq!(loaded.accounts[0].status, AccountStatus::NeedsReauth);
        assert_eq!(loaded.accounts[0].id, "legacy-account");
        let migrated =
            std::fs::read_to_string(temp.path().join("cloud/accounts.json")).expect("迁移文件");
        assert!(migrated.contains("\"needs_reauth\""));
        assert!(!migrated.contains("\"needsreauth\""));
        assert!(temp
            .path()
            .join("cloud/accounts.json.pre-m5.2-c1.bak")
            .exists());
    }

    #[test]
    fn skips_only_broken_account_record() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        std::fs::write(
            temp.path().join("cloud/accounts.json"),
            serde_json::to_string_pretty(&serde_json::json!({
                "schemaVersion": 1,
                "accounts": [
                    account_value("valid-account", "active"),
                    account_value("broken-account", "mystery_status")
                ]
            }))
            .expect("JSON"),
        )
        .expect("写入文件");
        let loaded = store.load_accounts();
        assert_eq!(loaded.accounts.len(), 1);
        assert_eq!(loaded.accounts[0].id, "valid-account");
        let original =
            std::fs::read_to_string(temp.path().join("cloud/accounts.json")).expect("原文件");
        assert!(original.contains("mystery_status"));
    }

    fn account_value(id: &str, status: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "provider": "github",
            "providerUserId": "42",
            "login": "octocat",
            "displayName": null,
            "avatarUrl": null,
            "status": status,
            "createdAt": "2026-11-21T00:00:00Z",
            "lastUsedAt": null,
            "tokenExpiresAt": null,
            "refreshExpiresAt": null,
            "scopes": [],
            "accessCredentialRef": format!("{id}:access"),
            "refreshCredentialRef": format!("{id}:refresh")
        })
    }
}

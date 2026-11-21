use std::sync::Arc;

use crate::domain::dto::AppConfig;
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::SyncOptions;
use crate::services::sync as gitee_sync;

use super::account_service::AccountService;
use super::provider::{ProviderId, ProviderRegistry};
use super::store::CloudStore;

pub struct CredentialService {
    store: CloudStore,
    accounts: Arc<AccountService>,
    registry: ProviderRegistry,
}

impl CredentialService {
    pub fn new(
        store: CloudStore,
        accounts: Arc<AccountService>,
        registry: ProviderRegistry,
    ) -> Self {
        Self {
            store,
            accounts,
            registry,
        }
    }

    pub async fn resolve_sync_context(
        &self,
        workspace: &WorkspaceRoot,
        config: &AppConfig,
    ) -> Result<(SyncOptions, Option<GitAuth>), AppError> {
        let Some(binding) = self.store.load_binding(workspace) else {
            let options = gitee_sync::options_from_config(config)?;
            let auth = gitee_sync::load_auth(config)?;
            return Ok((options, auth));
        };
        let options = SyncOptions {
            remote_url: binding.remote_url.clone(),
            branch: binding.branch.clone(),
            device: config.device_name.clone(),
        };
        let auth = if binding.mode == "oauth" {
            let account_id = binding.account_id.as_deref().ok_or_else(|| {
                AppError::new(
                    crate::domain::error::ErrorCode::CloudAuthRequired,
                    "绑定缺少云端账号",
                )
            })?;
            let account = self.accounts.find_account(account_id)?;
            let provider = ProviderId::parse(&account.provider).ok_or_else(|| {
                AppError::new(
                    crate::domain::error::ErrorCode::CloudUnsupported,
                    "未知的云端 Provider",
                )
            })?;
            let handle = self.registry.get(provider)?;
            let access = self.accounts.ensure_access_token(account_id).await?;
            let repository = binding.repository.as_ref().ok_or_else(|| {
                AppError::new(
                    crate::domain::error::ErrorCode::CloudAuthRequired,
                    "绑定缺少仓库信息",
                )
            })?;
            let credential = handle.git.credential(&account, repository, &access)?;
            Some(GitAuth::new(
                credential.username,
                credential.secret.expose(),
            )?)
        } else {
            gitee_sync::load_auth(config)?
        };
        Ok((options, auth))
    }
}

use std::sync::Arc;

use crate::domain::dto::AppConfig;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::SyncOptions;
use crate::services::sync as gitee_sync;

use super::account_service::AccountService;
use super::model::RepositoryInfo;
use super::provider::{ProviderId, ProviderRegistry};
use super::repository_service::validate_binding_remote;
use super::store::CloudStore;
use super::vault::SecretString;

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
        _workspace: &WorkspaceRoot,
        partition: &str,
        config: &AppConfig,
    ) -> Result<(SyncOptions, Option<GitAuth>), AppError> {
        let Some(binding) = self.store.load_binding(partition) else {
            let options = gitee_sync::options_from_config(config)?;
            let auth = gitee_sync::load_auth(config)?;
            return Ok((options, auth));
        };
        let options = SyncOptions {
            remote_url: binding.remote_url.clone(),
            branch: binding.branch.clone(),
            device: config.device_name.clone(),
            folders: None,
            binding_revision: Some(
                serde_json::json!([
                    binding.provider,
                    binding.mode,
                    binding.account_id,
                    binding
                        .repository
                        .as_ref()
                        .map(|repo| &repo.provider_repo_id),
                ])
                .to_string(),
            ),
        };
        let provider = ProviderId::parse(&binding.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        if provider == ProviderId::Gitee && binding.mode == "pat" && binding.account_id.is_none() {
            // Preserve the workspace-owned legacy PAT path without granting it to a new binding.
            if !config
                .gitee_remote_url
                .as_deref()
                .is_some_and(|url| gitee_sync::same_remote(url, &binding.remote_url))
            {
                return Err(invalid_binding());
            }
            return Ok((options, gitee_sync::load_auth(config)?));
        }
        if !matches!(
            (provider, binding.mode.as_str()),
            (ProviderId::GitHub, "oauth") | (ProviderId::Gitee, "pat")
        ) {
            return Err(invalid_binding());
        }
        let account_id = binding.account_id.as_deref().ok_or_else(invalid_binding)?;
        let account = self.accounts.find_account(account_id)?;
        let repository = binding.repository.as_ref().ok_or_else(invalid_binding)?;
        if account.provider != binding.provider
            || repository.provider != binding.provider
            || repository.clone_url_https != binding.remote_url
        {
            return Err(invalid_binding());
        }
        validate_binding_remote(provider, &binding.remote_url)?;
        let handle = self.registry.get(provider)?;
        let access = self.accounts.ensure_access_token(account_id).await?;
        let result = handle
            .repository
            .get(&access, &repository.owner, &repository.name)
            .await;
        let live = self
            .accounts
            .observe_provider_result(&account, &access, result)?;
        if live.provider_repo_id != repository.provider_repo_id
            || live.clone_url_https != binding.remote_url
            || live.writable() == Some(false)
            || (provider == ProviderId::Gitee && live.writable().is_none())
        {
            return Err(AppError::new(
                ErrorCode::CloudRepoPermissionDenied,
                "云端绑定仓库或写权限已变化，请重新检查绑定",
            ));
        }
        self.accounts
            .require_current_credential(account_id, &access)?;
        let credential = handle.git.credential(&account, repository, &access)?;
        let auth = Some(GitAuth::new(
            credential.username,
            credential.secret.expose(),
        )?);
        Ok((options, auth))
    }

    /// Resolve only the explicitly selected Gitee account. Team sync never
    /// takes the workspace's legacy PAT or another account's credentials.
    pub(crate) async fn resolve_gitee_team_context(
        &self,
        account_id: &str,
        owner: &str,
        name: &str,
        expected_repository_id: Option<&str>,
    ) -> Result<(String, RepositoryInfo, GitAuth), AppError> {
        let account = self.accounts.find_account(account_id)?;
        if account.provider != ProviderId::Gitee.as_str() {
            return Err(AppError::new(
                ErrorCode::CloudUnsupported,
                "团队同步使用已经授权的 Gitee 账号",
            ));
        }
        self.selected_repository_auth(account_id, owner, name, expected_repository_id)
            .await
    }

    pub(crate) async fn selected_repository_auth(
        &self,
        account_id: &str,
        owner: &str,
        name: &str,
        expected_repository_id: Option<&str>,
    ) -> Result<(String, RepositoryInfo, GitAuth), AppError> {
        let account = self.accounts.find_account(account_id)?;
        let id = ProviderId::parse(&account.provider).ok_or_else(invalid_binding)?;
        let provider = self.registry.get(id)?;
        let access = self.accounts.ensure_access_token(account_id).await?;
        let result = provider.repository.get(&access, owner, name).await;
        let repository = self
            .accounts
            .observe_provider_result(&account, &access, result)?;
        validate_binding_remote(id, &repository.clone_url_https)?;
        if repository.provider != id.as_str()
            || repository.provider_repo_id.is_empty()
            || expected_repository_id.is_some_and(|id| id != repository.provider_repo_id)
            || !repository.owner.eq_ignore_ascii_case(owner)
            || !repository.name.eq_ignore_ascii_case(name)
            || repository.writable() == Some(false)
            || (id == ProviderId::Gitee && repository.writable().is_none())
        {
            return Err(AppError::new(
                ErrorCode::CloudRepoPermissionDenied,
                "无法确认所选仓库的身份或写权限，请重新选择仓库",
            ));
        }
        let credential = provider.git.credential(&account, &repository, &access)?;
        self.accounts
            .require_current_credential(account_id, &access)?;
        let auth = GitAuth::new(credential.username, credential.secret.expose())?;
        Ok((account.login, repository, auth))
    }

    pub(crate) fn require_current_gitee_team_auth(
        &self,
        account_id: &str,
        auth: &GitAuth,
    ) -> Result<(), AppError> {
        let token = SecretString::new(auth.token.clone());
        self.accounts
            .with_active_credential(account_id, Some(&token), |account| {
                if account.provider != ProviderId::Gitee.as_str() || account.login != auth.username
                {
                    return Err(invalid_binding());
                }
                Ok(())
            })
    }
}

fn invalid_binding() -> AppError {
    AppError::new(
        ErrorCode::CloudAuthRequired,
        "云端绑定信息不完整或账号、仓库不匹配，请重新绑定",
    )
}

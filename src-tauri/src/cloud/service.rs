use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use crate::domain::dto::AppConfig;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::{self as git_sync, SyncOptions};
use crate::services::storage;
use crate::services::sync as gitee_sync;

use super::github::{GitHubClient, GitHubConfig, GitHubRepo};
use super::model::{
    add_seconds, expires_soon, now_iso, AccountStatus, CloudAccount, CloudAccountDto,
    CloudBindingDto, CloudBindingResult, CloudCredential, CloudLoginPoll, CloudLoginStart,
    CloudOrganizationDto, CloudProviderInfo, CloudRepositoryDto, CloudRepositoryPage,
    CloudSyncStatus, CreateCloudRepositoryRequest, RepositoryInfo, WorkspaceRemoteBinding,
    CLOUD_SCHEMA_VERSION, PROVIDER_GITHUB,
};
use super::store::CloudStore;
use super::vault::{SecretString, SecretVault, WindowsCloudVault};

const PROVIDER_NAME: &str = "GitHub";
const LOGIN_SESSION_TTL_SECONDS: u64 = 900;

pub struct CloudService {
    store: CloudStore,
    vault: Arc<dyn SecretVault>,
    github: Option<GitHubClient>,
    provider_error: Option<String>,
    accounts: RwLock<Vec<CloudAccount>>,
    credentials: RwLock<Vec<CloudCredential>>,
    sessions: tokio::sync::Mutex<HashMap<String, super::model::DeviceSession>>,
    refresh_locks: tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl CloudService {
    pub fn new(data_dir: &Path) -> Result<Self, AppError> {
        let store = CloudStore::new(data_dir)?;
        let accounts = store.load_accounts();
        let credentials = store.load_credentials();
        let (github, provider_error) = match GitHubConfig::from_env() {
            Ok(config) => match GitHubClient::new(config) {
                Ok(client) => (Some(client), None),
                Err(error) => (None, Some(error.message)),
            },
            Err(error) => {
                log::warn!("GitHub Provider 未启用：{}", error.message);
                (None, Some(error.message))
            }
        };
        Ok(Self {
            store,
            vault: Arc::new(WindowsCloudVault::default()),
            github,
            provider_error,
            accounts: RwLock::new(accounts.accounts),
            credentials: RwLock::new(credentials.credentials),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
            refresh_locks: tokio::sync::Mutex::new(HashMap::new()),
        })
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub fn with_parts(
        data_dir: &Path,
        vault: Arc<dyn SecretVault>,
        github: Option<GitHubClient>,
        provider_error: Option<String>,
    ) -> Result<Self, AppError> {
        let store = CloudStore::new(data_dir)?;
        let accounts = store.load_accounts();
        let credentials = store.load_credentials();
        Ok(Self {
            store,
            vault,
            github,
            provider_error,
            accounts: RwLock::new(accounts.accounts),
            credentials: RwLock::new(credentials.credentials),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
            refresh_locks: tokio::sync::Mutex::new(HashMap::new()),
        })
    }

    fn github(&self) -> Result<&GitHubClient, AppError> {
        self.github.as_ref().ok_or_else(|| {
            AppError::new(
                ErrorCode::CloudProviderNotConfigured,
                self.provider_error
                    .clone()
                    .unwrap_or_else(|| "GitHub Provider 未配置".to_string()),
            )
        })
    }

    fn accounts_snapshot(&self) -> Vec<CloudAccount> {
        self.accounts
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn credentials_snapshot(&self) -> Vec<CloudCredential> {
        self.credentials
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn find_account(&self, account_id: &str) -> Result<CloudAccount, AppError> {
        self.accounts_snapshot()
            .into_iter()
            .find(|account| account.id == account_id)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::CloudAuthRequired,
                    "云端账号不存在，请重新登录 GitHub",
                )
            })
    }

    pub fn provider_info(&self) -> CloudProviderInfo {
        let configured = self.github.is_some();
        let install_url = self
            .github
            .as_ref()
            .map(|client| client.config().install_url());
        CloudProviderInfo {
            id: PROVIDER_GITHUB.to_string(),
            name: PROVIDER_NAME.to_string(),
            configured,
            device_flow: configured,
            create_personal_repo: configured,
            create_org_repo: configured,
            install_url,
            message: if configured {
                None
            } else {
                self.provider_error.clone()
            },
        }
    }

    pub async fn begin_login(&self) -> Result<CloudLoginStart, AppError> {
        let client = self.github()?;
        let code = client.start_device_flow().await?;
        let session_id = uuid::Uuid::new_v4().to_string();
        let interval = code.interval.max(5);
        let session = super::model::DeviceSession {
            device_code: code.device_code,
            expires_at: Instant::now() + Duration::from_secs(code.expires_in),
            interval,
            last_poll: None,
        };
        self.sessions
            .lock()
            .await
            .insert(session_id.clone(), session);
        Ok(CloudLoginStart {
            session_id,
            user_code: code.user_code,
            verification_uri: code.verification_uri,
            expires_in: code.expires_in.min(LOGIN_SESSION_TTL_SECONDS),
            interval,
        })
    }

    pub async fn poll_login(&self, session_id: &str) -> Result<CloudLoginPoll, AppError> {
        let client = self.github()?;
        let (device_code, interval, expired) = {
            let mut sessions = self.sessions.lock().await;
            let Some(session) = sessions.get_mut(session_id) else {
                return Ok(CloudLoginPoll {
                    status: "expired".to_string(),
                    account: None,
                    message: Some("授权会话已结束，请重新开始".to_string()),
                    interval: None,
                });
            };
            if Instant::now() >= session.expires_at {
                sessions.remove(session_id);
                return Ok(CloudLoginPoll {
                    status: "expired".to_string(),
                    account: None,
                    message: Some("授权码已过期，请重新开始".to_string()),
                    interval: None,
                });
            }
            if let Some(last) = session.last_poll {
                if last.elapsed() < Duration::from_secs(session.interval) {
                    return Ok(CloudLoginPoll {
                        status: "pending".to_string(),
                        account: None,
                        message: Some("等待用户在 GitHub 完成授权".to_string()),
                        interval: Some(session.interval),
                    });
                }
            }
            session.last_poll = Some(Instant::now());
            (session.device_code.clone(), session.interval, false)
        };
        if expired {
            return Ok(CloudLoginPoll {
                status: "expired".to_string(),
                account: None,
                message: None,
                interval: None,
            });
        }
        let response = client.poll_device_flow(&device_code).await?;
        if let Some(access_token) = response.access_token {
            let tokens = super::model::TokenSet {
                access_token,
                refresh_token: response.refresh_token,
                expires_at: response.expires_in.map(add_seconds),
                refresh_expires_at: response.refresh_token_expires_in.map(add_seconds),
                scope: response.scope,
            };
            let account = self.finish_login(tokens).await?;
            self.sessions.lock().await.remove(session_id);
            return Ok(CloudLoginPoll {
                status: "success".to_string(),
                account: Some(account),
                message: None,
                interval: None,
            });
        }
        let error = response.error.unwrap_or_default();
        match error.as_str() {
            "authorization_pending" => Ok(CloudLoginPoll {
                status: "pending".to_string(),
                account: None,
                message: Some("等待用户在 GitHub 完成授权".to_string()),
                interval: Some(interval),
            }),
            "slow_down" => {
                let next = response.interval.unwrap_or(interval + 5);
                if let Some(session) = self.sessions.lock().await.get_mut(session_id) {
                    session.interval = next.max(5);
                }
                Ok(CloudLoginPoll {
                    status: "pending".to_string(),
                    account: None,
                    message: Some("GitHub 要求降低轮询频率".to_string()),
                    interval: Some(next.max(5)),
                })
            }
            "expired_token" => {
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "expired".to_string(),
                    account: None,
                    message: Some("授权码已过期，请重新开始".to_string()),
                    interval: None,
                })
            }
            "access_denied" => {
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "denied".to_string(),
                    account: None,
                    message: Some("用户取消了 GitHub 授权".to_string()),
                    interval: None,
                })
            }
            "device_flow_disabled" => {
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "error".to_string(),
                    account: None,
                    message: Some("GitHub App 未启用 Device Flow".to_string()),
                    interval: None,
                })
            }
            "incorrect_client_credentials" | "incorrect_device_code" => {
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "error".to_string(),
                    account: None,
                    message: Some("GitHub App 配置或授权码无效".to_string()),
                    interval: None,
                })
            }
            other => Ok(CloudLoginPoll {
                status: "error".to_string(),
                account: None,
                message: Some(if other.is_empty() {
                    response
                        .error_description
                        .unwrap_or_else(|| "GitHub 授权失败".to_string())
                } else {
                    other.to_string()
                }),
                interval: None,
            }),
        }
    }

    pub async fn cancel_login(&self, session_id: &str) {
        self.sessions.lock().await.remove(session_id);
    }

    async fn finish_login(
        &self,
        tokens: super::model::TokenSet,
    ) -> Result<CloudAccountDto, AppError> {
        let client = self.github()?;
        let user = client.get_user(&tokens.access_token).await?;
        let now = now_iso();
        let mut accounts = self.accounts_snapshot();
        let existing = accounts.iter().position(|account| {
            account.provider == PROVIDER_GITHUB && account.provider_user_id == user.id.to_string()
        });
        let id = existing
            .map(|index| accounts[index].id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let account = CloudAccount {
            id: id.clone(),
            provider: PROVIDER_GITHUB.to_string(),
            provider_user_id: user.id.to_string(),
            login: user.login.clone(),
            display_name: user.name.clone(),
            avatar_url: user.avatar_url.clone(),
            status: AccountStatus::Active,
            created_at: existing
                .map(|index| accounts[index].created_at.clone())
                .unwrap_or_else(|| now.clone()),
            last_used_at: Some(now.clone()),
            token_expires_at: tokens.expires_at.clone(),
            refresh_expires_at: tokens.refresh_expires_at.clone(),
            scopes: tokens
                .scope
                .clone()
                .map(|value| {
                    value
                        .split_whitespace()
                        .map(|item| item.to_string())
                        .collect()
                })
                .unwrap_or_default(),
            access_credential_ref: format!("{id}:access"),
            refresh_credential_ref: format!("{id}:refresh"),
        };
        self.vault.set(
            &account.access_credential_ref,
            &SecretString::new(tokens.access_token.clone()),
        )?;
        if let Some(refresh) = &tokens.refresh_token {
            self.vault.set(
                &account.refresh_credential_ref,
                &SecretString::new(refresh.clone()),
            )?;
        } else {
            let _ = self.vault.delete(&account.refresh_credential_ref);
        }
        if let Some(index) = existing {
            accounts[index] = account.clone();
        } else {
            accounts.push(account.clone());
        }
        if let Err(error) = self.store.save_accounts(&accounts) {
            let _ = self.vault.delete(&account.access_credential_ref);
            let _ = self.vault.delete(&account.refresh_credential_ref);
            return Err(error);
        }
        *self
            .accounts
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        self.upsert_credential_metadata(&account, &tokens)?;
        Ok(self.account_dto(&account))
    }

    fn upsert_credential_metadata(
        &self,
        account: &CloudAccount,
        tokens: &super::model::TokenSet,
    ) -> Result<(), AppError> {
        let mut credentials = self.credentials_snapshot();
        credentials.retain(|credential| credential.account_id != account.id);
        let now = now_iso();
        credentials.push(CloudCredential {
            id: format!("{}:access", account.id),
            account_id: account.id.clone(),
            provider: account.provider.clone(),
            kind: "access".to_string(),
            service: super::vault::CLOUD_VAULT_SERVICE.to_string(),
            account: account.access_credential_ref.clone(),
            expires_at: tokens.expires_at.clone(),
            updated_at: now.clone(),
        });
        credentials.push(CloudCredential {
            id: format!("{}:refresh", account.id),
            account_id: account.id.clone(),
            provider: account.provider.clone(),
            kind: "refresh".to_string(),
            service: super::vault::CLOUD_VAULT_SERVICE.to_string(),
            account: account.refresh_credential_ref.clone(),
            expires_at: tokens.refresh_expires_at.clone(),
            updated_at: now,
        });
        self.store.save_credentials(&credentials)?;
        *self
            .credentials
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = credentials;
        Ok(())
    }

    pub fn list_accounts(&self) -> Vec<CloudAccountDto> {
        self.accounts_snapshot()
            .iter()
            .map(|account| self.account_dto(account))
            .collect()
    }

    fn account_dto(&self, account: &CloudAccount) -> CloudAccountDto {
        CloudAccountDto {
            id: account.id.clone(),
            provider: account.provider.clone(),
            provider_user_id: account.provider_user_id.clone(),
            login: account.login.clone(),
            display_name: account.display_name.clone(),
            avatar_url: account.avatar_url.clone(),
            status: account.status.clone(),
            token_expires_at: account.token_expires_at.clone(),
            refresh_expires_at: account.refresh_expires_at.clone(),
            binding_count: self.store.binding_count_for_account(&account.id),
            last_used_at: account.last_used_at.clone(),
        }
    }

    pub fn logout(&self, account_id: &str) -> Result<(), AppError> {
        let count = self.store.binding_count_for_account(account_id);
        if count > 0 {
            return Err(AppError::new(
                ErrorCode::CloudAccountHasBindings,
                format!("该账号仍绑定 {count} 个笔记库，请先解绑后再退出账号"),
            ));
        }
        let account = self.find_account(account_id)?;
        let _ = self.vault.delete(&account.access_credential_ref);
        let _ = self.vault.delete(&account.refresh_credential_ref);
        let mut accounts = self.accounts_snapshot();
        accounts.retain(|item| item.id != account_id);
        self.store.save_accounts(&accounts)?;
        *self
            .accounts
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        let mut credentials = self.credentials_snapshot();
        credentials.retain(|credential| credential.account_id != account_id);
        self.store.save_credentials(&credentials)?;
        *self
            .credentials
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = credentials;
        Ok(())
    }

    async fn refresh_lock(&self, account_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.refresh_locks.lock().await;
        locks
            .entry(account_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub async fn ensure_access_token(&self, account_id: &str) -> Result<SecretString, AppError> {
        let account = self.find_account(account_id)?;
        if account.status == AccountStatus::NeedsReauth {
            return Err(AppError::new(
                ErrorCode::CloudAuthRequired,
                "GitHub 登录已过期，请重新授权",
            ));
        }
        if let Some(expires_at) = &account.token_expires_at {
            if !expires_soon(expires_at, 5) {
                if let Some(token) = self.vault.get(&account.access_credential_ref)? {
                    return Ok(token);
                }
            }
        } else if let Some(token) = self.vault.get(&account.access_credential_ref)? {
            return Ok(token);
        }
        let lock = self.refresh_lock(account_id).await;
        let _guard = lock.lock().await;
        let account = self.find_account(account_id)?;
        if let Some(expires_at) = &account.token_expires_at {
            if !expires_soon(expires_at, 5) {
                if let Some(token) = self.vault.get(&account.access_credential_ref)? {
                    return Ok(token);
                }
            }
        }
        let refresh = self
            .vault
            .get(&account.refresh_credential_ref)?
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::CloudAuthRequired,
                    "GitHub Refresh Token 不存在，请重新授权",
                )
            })?;
        let client = self.github()?;
        let response = client.refresh(refresh.expose()).await;
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                if matches!(
                    error.code,
                    ErrorCode::CloudNetworkError | ErrorCode::CloudRateLimited
                ) {
                    return Err(error);
                }
                self.mark_needs_reauth(account_id)?;
                return Err(AppError::new(
                    ErrorCode::CloudAuthRequired,
                    "GitHub 登录已失效，请重新授权",
                )
                .with_details(error.details.unwrap_or_default()));
            }
        };
        if let Some(refresh_error) = response.error.as_deref() {
            self.mark_needs_reauth(account_id)?;
            return Err(AppError::new(
                ErrorCode::CloudAuthRequired,
                "GitHub 登录已失效，请重新授权",
            )
            .with_details(format!("Refresh Token 错误：{refresh_error}")));
        }
        let access_token = response.access_token.ok_or_else(|| {
            AppError::new(
                ErrorCode::CloudAuthRequired,
                "GitHub 刷新未返回 Access Token",
            )
        })?;
        let new_refresh = response.refresh_token.clone();
        let expires_at = response.expires_in.map(add_seconds);
        let refresh_expires_at = response
            .refresh_token_expires_in
            .map(add_seconds)
            .or_else(|| account.refresh_expires_at.clone());
        let tokens = super::model::TokenSet {
            access_token: access_token.clone(),
            refresh_token: new_refresh.clone(),
            expires_at: expires_at.clone(),
            refresh_expires_at: refresh_expires_at.clone(),
            scope: response.scope,
        };
        // 先保存新的 Refresh Token，再保存 Access Token，降低轮换后崩溃导致凭据丢失的风险。
        if let Some(refresh_token) = &new_refresh {
            if let Err(error) = self.vault.set(
                &account.refresh_credential_ref,
                &SecretString::new(refresh_token.clone()),
            ) {
                let _ = self.mark_needs_reauth(account_id);
                return Err(error);
            }
        }
        if let Err(error) = self.vault.set(
            &account.access_credential_ref,
            &SecretString::new(access_token.clone()),
        ) {
            let _ = self.mark_needs_reauth(account_id);
            return Err(error);
        }
        let mut accounts = self.accounts_snapshot();
        if let Some(index) = accounts.iter().position(|item| item.id == account_id) {
            accounts[index].token_expires_at = expires_at;
            accounts[index].refresh_expires_at = refresh_expires_at;
            accounts[index].status = AccountStatus::Active;
            accounts[index].last_used_at = Some(now_iso());
        }
        self.store.save_accounts(&accounts)?;
        *self
            .accounts
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        self.upsert_credential_metadata(&account, &tokens)?;
        Ok(SecretString::new(access_token))
    }

    fn mark_needs_reauth(&self, account_id: &str) -> Result<(), AppError> {
        let mut accounts = self.accounts_snapshot();
        if let Some(index) = accounts.iter().position(|item| item.id == account_id) {
            accounts[index].status = AccountStatus::NeedsReauth;
            self.store.save_accounts(&accounts)?;
            *self
                .accounts
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        }
        Ok(())
    }

    pub async fn list_repositories(
        &self,
        account_id: &str,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<CloudRepositoryPage, AppError> {
        let client = self.github()?;
        let token = self.ensure_access_token(account_id).await?;
        let access = token.expose();
        let mut warnings = Vec::new();
        let mut repos: HashMap<String, GitHubRepo> = HashMap::new();
        match client.list_installations(access).await {
            Ok(installations) => {
                if installations.is_empty() {
                    warnings.push(
                        "尚未安装 GitHub App；私有仓库不可见，请先安装并选择仓库".to_string(),
                    );
                }
                for installation in installations {
                    match client
                        .list_installation_repositories(access, installation.id)
                        .await
                    {
                        Ok(items) => {
                            for repo in items {
                                repos.insert(repo.id.to_string(), repo);
                            }
                        }
                        Err(error) => warnings.push(format!(
                            "读取安装 {} 的仓库失败：{}",
                            installation.account.login, error.message
                        )),
                    }
                }
            }
            Err(error) => warnings.push(format!("读取 GitHub App 安装失败：{}", error.message)),
        }
        match client.list_user_repositories(access).await {
            Ok(items) => {
                for repo in items {
                    repos.entry(repo.id.to_string()).or_insert(repo);
                }
            }
            Err(error) => warnings.push(format!("读取用户仓库失败：{}", error.message)),
        }
        let mut items: Vec<RepositoryInfo> = repos
            .into_values()
            .map(super::github::repo_to_info)
            .collect();
        if let Some(query) = search.map(str::trim).filter(|value| !value.is_empty()) {
            let needle = query.to_lowercase();
            items.retain(|repo| {
                repo.full_name.to_lowercase().contains(&needle)
                    || repo
                        .description
                        .as_deref()
                        .map(|value| value.to_lowercase().contains(&needle))
                        .unwrap_or(false)
            });
        }
        items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        let total = items.len() as u32;
        let per_page = per_page.clamp(1, 100);
        let page = page.max(1);
        let start = ((page - 1) * per_page) as usize;
        let end = (start + per_page as usize).min(items.len());
        let page_items = if start >= items.len() {
            Vec::new()
        } else {
            items[start..end].to_vec()
        };
        Ok(CloudRepositoryPage {
            items: page_items.into_iter().map(repository_dto).collect(),
            page,
            per_page,
            total: Some(total),
            has_more: end < items.len(),
            warnings,
        })
    }

    pub async fn list_organizations(
        &self,
        account_id: &str,
    ) -> Result<Vec<CloudOrganizationDto>, AppError> {
        let client = self.github()?;
        let token = self.ensure_access_token(account_id).await?;
        let mut organizations = client.list_user_organizations(token.expose()).await?;
        if let Ok(installations) = client.list_installations(token.expose()).await {
            for installation in installations {
                if installation
                    .account
                    .account_type
                    .as_deref()
                    .map(|value| value.eq_ignore_ascii_case("organization"))
                    .unwrap_or(false)
                    && !organizations
                        .iter()
                        .any(|item| item.login == installation.account.login)
                {
                    organizations.push(CloudOrganizationDto {
                        login: installation.account.login.clone(),
                        name: None,
                        avatar_url: installation.account.avatar_url.clone(),
                    });
                }
            }
        }
        Ok(organizations)
    }

    pub async fn create_repository(
        &self,
        account_id: &str,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<CloudRepositoryDto, AppError> {
        validate_repo_name(&request.name)?;
        let client = self.github()?;
        let token = self.ensure_access_token(account_id).await?;
        let private = request.private.unwrap_or(true);
        if let Some(branch) = request.default_branch.as_deref() {
            git_sync::validate_branch(branch)?;
        }
        let info = if request.owner_type.eq_ignore_ascii_case("organization") {
            let org = request
                .organization
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| AppError::invalid_argument("请选择组织"))?;
            client
                .create_org_repository(
                    token.expose(),
                    org,
                    request.name.trim(),
                    request.description.as_deref(),
                    private,
                )
                .await?
        } else {
            client
                .create_user_repository(
                    token.expose(),
                    request.name.trim(),
                    request.description.as_deref(),
                    private,
                )
                .await?
        };
        let detail = client
            .get_repository(token.expose(), &info.owner, &info.name)
            .await
            .unwrap_or(info);
        Ok(repository_dto(detail))
    }

    pub fn get_binding(&self, workspace: &WorkspaceRoot) -> Option<CloudBindingDto> {
        self.store.load_binding(workspace).map(|binding| {
            let login = binding
                .account_id
                .as_deref()
                .and_then(|id| {
                    self.accounts_snapshot()
                        .into_iter()
                        .find(|item| item.id == id)
                })
                .map(|account| account.login);
            binding_dto(binding, login)
        })
    }

    pub fn binding_summary(&self, workspace: &WorkspaceRoot) -> CloudSyncStatus {
        let Some(binding) = self.store.load_binding(workspace) else {
            return CloudSyncStatus {
                binding_mode: None,
                account_login: None,
                repository_full_name: None,
                provider: None,
                remote_url: None,
                branch: None,
            };
        };
        let login = binding
            .account_id
            .as_deref()
            .and_then(|id| {
                self.accounts_snapshot()
                    .into_iter()
                    .find(|item| item.id == id)
            })
            .map(|account| account.login);
        CloudSyncStatus {
            binding_mode: Some(binding.mode),
            account_login: login,
            repository_full_name: binding
                .repository
                .as_ref()
                .map(|repo| repo.full_name.clone()),
            provider: Some(binding.provider),
            remote_url: Some(binding.remote_url),
            branch: Some(binding.branch),
        }
    }

    pub async fn bind_workspace(
        &self,
        workspace: &WorkspaceRoot,
        account_id: &str,
        owner: &str,
        repo: &str,
        branch: &str,
        overwrite: bool,
    ) -> Result<CloudBindingResult, AppError> {
        git_sync::validate_branch(branch)?;
        let existing = self.store.load_binding(workspace);
        if existing.is_some() && !overwrite {
            return Err(AppError::invalid_argument(
                "当前笔记库已绑定远端仓库；如需更换请先解绑或确认覆盖",
            ));
        }
        let client = self.github()?;
        let token = self.ensure_access_token(account_id).await?;
        let repository = client.get_repository(token.expose(), owner, repo).await?;
        if repository.writable() == Some(false) {
            return Err(AppError::new(
                ErrorCode::CloudRepoPermissionDenied,
                "当前 GitHub 账号没有该仓库的写入权限，不能绑定为双向同步仓库",
            ));
        }
        validate_binding_remote(&repository.clone_url_https)?;
        let account = self.find_account(account_id)?;
        let hash = storage::workspace_hash(workspace);
        let is_repo = git_sync::is_repository(workspace.path());
        let has_head = is_repo && git_sync::has_head(workspace.path());
        let current_branch = if is_repo {
            git_sync::current_branch(workspace.path())
        } else {
            None
        };
        let mut warnings = Vec::new();
        if repository.permissions.is_none() {
            warnings.push(
                "GitHub 未返回该仓库的权限信息；绑定后将通过首次 Fetch/Push 验证写权限".to_string(),
            );
        }
        if is_repo {
            if let Some(current) = &current_branch {
                if current != branch {
                    warnings.push(format!(
                        "本地当前分支为 {current}，与绑定分支 {branch} 不一致；同步前请切换分支"
                    ));
                }
            }
        } else {
            warnings.push("本地笔记目录尚未初始化 Git；首次同步将创建仓库".to_string());
        }
        let auth = if repository.clone_url_https.starts_with("https://") {
            Some(GitAuth::new("x-access-token", token.expose())?)
        } else {
            None
        };
        let remote_empty = match remote_has_heads(&repository.clone_url_https, auth.as_ref()).await
        {
            Ok(empty) => empty,
            Err(error) => {
                warnings.push(format!("无法读取远端分支：{}", error.message));
                true
            }
        };
        if !remote_empty && !has_head {
            warnings.push(
                "远端仓库已有内容，而本地尚无 Git 提交；预览会阻止自动合并，请改用克隆方式"
                    .to_string(),
            );
        }
        let now = now_iso();
        let binding = WorkspaceRemoteBinding {
            schema_version: CLOUD_SCHEMA_VERSION,
            workspace_hash: hash,
            mode: "oauth".to_string(),
            provider: PROVIDER_GITHUB.to_string(),
            account_id: Some(account.id.clone()),
            repository: Some(repository.clone()),
            remote_url: repository.clone_url_https.clone(),
            branch: branch.to_string(),
            last_sync_at: existing.as_ref().and_then(|item| item.last_sync_at.clone()),
            created_at: existing
                .as_ref()
                .map(|item| item.created_at.clone())
                .unwrap_or_else(|| now.clone()),
            updated_at: now,
        };
        self.store.save_binding(&binding)?;
        if is_repo {
            if let Err(error) = git_sync::ensure_remote(workspace.path(), &binding.remote_url, None)
            {
                warnings.push(format!("写入本地 Git remote 失败：{}", error.message));
            }
        }
        log::info!(
            "已绑定工作区到 GitHub 仓库：{}（账号 {}）",
            repository.full_name,
            account.login
        );
        Ok(CloudBindingResult {
            binding: binding_dto(binding, Some(account.login)),
            warnings,
            remote_empty,
            is_repo,
            has_head,
        })
    }

    pub fn unbind_workspace(&self, workspace: &WorkspaceRoot) -> Result<bool, AppError> {
        self.store
            .delete_binding(&storage::workspace_hash(workspace))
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
            let account_id = binding
                .account_id
                .as_deref()
                .ok_or_else(|| AppError::new(ErrorCode::CloudAuthRequired, "绑定缺少云端账号"))?;
            let token = self.ensure_access_token(account_id).await?;
            Some(GitAuth::new("x-access-token", token.expose())?)
        } else {
            gitee_sync::load_auth(config)?
        };
        Ok((options, auth))
    }

    pub fn touch_binding_sync_time(&self, workspace: &WorkspaceRoot, at: &str) {
        if let Some(mut binding) = self.store.load_binding(workspace) {
            binding.last_sync_at = Some(at.to_string());
            binding.updated_at = now_iso();
            if let Err(error) = self.store.save_binding(&binding) {
                log::warn!("更新绑定最近同步时间失败：{error}");
            }
        }
    }
}

fn repository_dto(repo: RepositoryInfo) -> CloudRepositoryDto {
    CloudRepositoryDto {
        provider: repo.provider,
        provider_repo_id: repo.provider_repo_id,
        owner: repo.owner,
        name: repo.name,
        full_name: repo.full_name,
        description: repo.description,
        clone_url_https: repo.clone_url_https,
        html_url: repo.html_url,
        private: repo.private,
        visibility: repo.visibility,
        default_branch: repo.default_branch,
        owner_type: repo.owner_type,
        permissions: repo.permissions,
        is_empty: repo.is_empty,
        updated_at: repo.updated_at,
    }
}

fn binding_dto(binding: WorkspaceRemoteBinding, login: Option<String>) -> CloudBindingDto {
    CloudBindingDto {
        workspace_hash: binding.workspace_hash,
        mode: binding.mode,
        provider: binding.provider,
        account_id: binding.account_id,
        account_login: login,
        repository: binding.repository,
        remote_url: binding.remote_url,
        branch: binding.branch,
        last_sync_at: binding.last_sync_at,
        created_at: binding.created_at,
        updated_at: binding.updated_at,
    }
}

fn validate_repo_name(name: &str) -> Result<(), AppError> {
    let name = name.trim();
    if name.is_empty() || name.len() > 100 {
        return Err(AppError::invalid_argument(
            "仓库名称长度必须为 1–100 个字符",
        ));
    }
    if !name
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "-_.".contains(character))
    {
        return Err(AppError::invalid_argument(
            "仓库名称只能包含字母、数字、-、_ 和 .",
        ));
    }
    Ok(())
}

fn validate_binding_remote(url: &str) -> Result<(), AppError> {
    if url.starts_with("https://github.com/") {
        return Ok(());
    }
    let allow_local = cfg!(debug_assertions)
        || std::env::var("QUICKNOTE_ALLOW_LOCAL_REMOTE")
            .map(|value| value == "1")
            .unwrap_or(false);
    if allow_local {
        if url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:") {
            return Ok(());
        }
        let path = url.strip_prefix("file://").unwrap_or(url);
        if Path::new(path).is_absolute() {
            return Ok(());
        }
    }
    Err(AppError::invalid_argument(
        "GitHub 仓库地址必须是 https://github.com/owner/repo.git",
    ))
}

async fn remote_has_heads(url: &str, auth: Option<&GitAuth>) -> Result<bool, AppError> {
    let output = crate::git::runner::run_git_with_auth(
        &std::env::temp_dir(),
        &["ls-remote", "--heads", url],
        git_sync::NETWORK_TIMEOUT,
        auth,
    )?;
    if !output.success {
        return Err(AppError::new(
            crate::git::runner::classify(&output.stderr, output.timed_out),
            "读取远端分支失败",
        )
        .with_details(output.stderr.chars().take(500).collect::<String>()));
    }
    Ok(output.stdout.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::vault::MemoryVault;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn validates_repository_names() {
        assert!(validate_repo_name("quicknote-notes").is_ok());
        assert!(validate_repo_name("a_b.c").is_ok());
        assert!(validate_repo_name("").is_err());
        assert!(validate_repo_name("bad name").is_err());
        assert!(validate_repo_name("中文").is_err());
    }

    struct MockServer {
        base: String,
    }

    impl MockServer {
        fn start(bodies: Vec<String>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("绑定 Mock 端口");
            let base = format!("http://{}", listener.local_addr().expect("地址"));
            thread::spawn(move || {
                for body in bodies {
                    let Ok((mut stream, _)) = listener.accept() else {
                        return;
                    };
                    let mut buffer = Vec::new();
                    let mut chunk = [0u8; 1024];
                    loop {
                        match stream.read(&mut chunk) {
                            Ok(0) => break,
                            Ok(count) => {
                                buffer.extend_from_slice(&chunk[..count]);
                                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                                    break;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                }
            });
            Self { base }
        }
    }

    fn github_client(base: &str) -> GitHubClient {
        GitHubClient::new(GitHubConfig {
            client_id: "test-client".to_string(),
            app_slug: "quicknote-test".to_string(),
            api_base: base.to_string(),
            web_base: base.to_string(),
        })
        .expect("GitHub Mock 客户端")
    }

    fn repo_json() -> &'static str {
        r#"{
            "id": 100,
            "name": "notes",
            "full_name": "octocat/notes",
            "description": null,
            "private": true,
            "visibility": "private",
            "default_branch": "main",
            "clone_url": "https://github.com/octocat/notes.git",
            "html_url": "https://github.com/octocat/notes",
            "owner": { "login": "octocat", "type": "User" },
            "permissions": { "admin": true, "push": true, "pull": true },
            "size": 0,
            "updated_at": "2026-11-21T00:00:00Z"
        }"#
    }

    #[test]
    fn device_flow_login_stores_tokens_in_vault_not_json() {
        let temp = tempfile::tempdir().expect("临时目录");
        let repos_body = format!("{{\"repositories\":[{}]}}", repo_json());
        let user_repos_body = format!("[{}]", repo_json());
        let server = MockServer::start(vec![
            r#"{"device_code":"device-1","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#.to_string(),
            r#"{"access_token":"ghu_test_access","refresh_token":"ghr_test_refresh","expires_in":28800,"refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}"#.to_string(),
            r#"{"id":42,"login":"octocat","name":"Octo Cat","avatar_url":null}"#.to_string(),
            r#"{"installations":[{"id":1,"account":{"login":"octocat","id":42,"type":"User","avatar_url":null}}]}"#.to_string(),
            repos_body,
            user_repos_body,
        ]);
        let vault = Arc::new(MemoryVault::default());
        let service = CloudService::with_parts(
            temp.path(),
            vault.clone(),
            Some(github_client(&server.base)),
            None,
        )
        .expect("服务");
        let session = tauri::async_runtime::block_on(service.begin_login()).expect("开始登录");
        assert_eq!(session.user_code, "ABCD-EFGH");
        let polled = tauri::async_runtime::block_on(service.poll_login(&session.session_id))
            .expect("轮询登录");
        assert_eq!(polled.status, "success");
        let account = polled.account.expect("账号");
        assert_eq!(account.login, "octocat");
        assert_eq!(service.list_accounts().len(), 1);
        assert_eq!(
            vault
                .get(&format!("{}:access", account.id))
                .expect("读取 Access")
                .map(|value| value.expose().to_string()),
            Some("ghu_test_access".to_string())
        );
        let accounts_text =
            std::fs::read_to_string(temp.path().join("cloud/accounts.json")).expect("账号文件");
        assert!(!accounts_text.contains("ghu_test_access"));
        assert!(!accounts_text.contains("ghr_test_refresh"));
        let repositories =
            tauri::async_runtime::block_on(service.list_repositories(&account.id, 1, 50, None))
                .expect("仓库列表");
        assert_eq!(repositories.items.len(), 1);
        assert_eq!(repositories.items[0].full_name, "octocat/notes");
        assert!(repositories.items[0].private);
    }

    #[test]
    fn refresh_rotates_tokens_and_updates_metadata() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        let account = CloudAccount {
            id: "uuid-refresh".to_string(),
            provider: PROVIDER_GITHUB.to_string(),
            provider_user_id: "42".to_string(),
            login: "octocat".to_string(),
            display_name: None,
            avatar_url: None,
            status: AccountStatus::Active,
            created_at: now_iso(),
            last_used_at: None,
            token_expires_at: Some("2020-01-01T00:00:00Z".to_string()),
            refresh_expires_at: None,
            scopes: Vec::new(),
            access_credential_ref: "uuid-refresh:access".to_string(),
            refresh_credential_ref: "uuid-refresh:refresh".to_string(),
        };
        store.save_accounts(&[account]).expect("保存账号");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set(
                "uuid-refresh:refresh",
                &SecretString::new("ghr_old_refresh"),
            )
            .expect("Refresh");
        vault
            .set("uuid-refresh:access", &SecretString::new("ghu_old_access"))
            .expect("Access");
        let server = MockServer::start(vec![
            r#"{"access_token":"ghu_new_access","refresh_token":"ghr_new_refresh","expires_in":28800,"refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}"#.to_string(),
        ]);
        let service = CloudService::with_parts(
            temp.path(),
            vault.clone(),
            Some(github_client(&server.base)),
            None,
        )
        .expect("服务");
        let token = tauri::async_runtime::block_on(service.ensure_access_token("uuid-refresh"))
            .expect("刷新");
        assert_eq!(token.expose(), "ghu_new_access");
        assert_eq!(
            vault
                .get("uuid-refresh:refresh")
                .expect("读取 Refresh")
                .map(|value| value.expose().to_string()),
            Some("ghr_new_refresh".to_string())
        );
        let accounts_text =
            std::fs::read_to_string(temp.path().join("cloud/accounts.json")).expect("账号文件");
        assert!(!accounts_text.contains("ghu_new_access"));
        assert!(!accounts_text.contains("ghr_new_refresh"));
    }

    fn oauth_binding(root: &WorkspaceRoot, account_id: &str) -> WorkspaceRemoteBinding {
        WorkspaceRemoteBinding {
            schema_version: CLOUD_SCHEMA_VERSION,
            workspace_hash: storage::workspace_hash(root),
            mode: "oauth".to_string(),
            provider: PROVIDER_GITHUB.to_string(),
            account_id: Some(account_id.to_string()),
            repository: Some(RepositoryInfo {
                provider: PROVIDER_GITHUB.to_string(),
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
                permissions: None,
                is_empty: Some(true),
                updated_at: None,
            }),
            remote_url: "https://github.com/octocat/notes.git".to_string(),
            branch: "main".to_string(),
            last_sync_at: None,
            created_at: now_iso(),
            updated_at: now_iso(),
        }
    }

    fn active_account(id: &str) -> CloudAccount {
        CloudAccount {
            id: id.to_string(),
            provider: PROVIDER_GITHUB.to_string(),
            provider_user_id: "42".to_string(),
            login: "octocat".to_string(),
            display_name: None,
            avatar_url: None,
            status: AccountStatus::Active,
            created_at: now_iso(),
            last_used_at: None,
            token_expires_at: Some(add_seconds(3600)),
            refresh_expires_at: None,
            scopes: Vec::new(),
            access_credential_ref: format!("{id}:access"),
            refresh_credential_ref: format!("{id}:refresh"),
        }
    }

    #[test]
    fn multiple_github_accounts_are_isolated_and_duplicate_login_updates() {
        let temp = tempfile::tempdir().expect("临时目录");
        let token = |suffix: &str| {
            format!(
                r#"{{"access_token":"ghu_{suffix}","refresh_token":"ghr_{suffix}","expires_in":28800,"refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}}"#
            )
        };
        let device = r#"{"device_code":"device","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#.to_string();
        let user42 = r#"{"id":42,"login":"octocat","name":"Octo","avatar_url":null}"#.to_string();
        let user43 = r#"{"id":43,"login":"hubot","name":"Hubot","avatar_url":null}"#.to_string();
        let server = MockServer::start(vec![
            device.clone(),
            token("one"),
            user42.clone(),
            device.clone(),
            token("two"),
            user43,
            device,
            token("three"),
            user42,
        ]);
        let vault = Arc::new(MemoryVault::default());
        let service = CloudService::with_parts(
            temp.path(),
            vault.clone(),
            Some(github_client(&server.base)),
            None,
        )
        .expect("服务");
        let login = |service: &CloudService| {
            let session = tauri::async_runtime::block_on(service.begin_login()).expect("开始登录");
            tauri::async_runtime::block_on(service.poll_login(&session.session_id))
                .expect("轮询")
                .account
                .expect("账号")
        };
        let first = login(&service);
        let second = login(&service);
        let duplicate = login(&service);
        assert_eq!(service.list_accounts().len(), 2);
        assert_ne!(first.id, second.id);
        assert_eq!(first.id, duplicate.id);
        assert!(vault
            .get(&format!("{}:access", first.id))
            .expect("读取")
            .is_some());
        assert!(vault
            .get(&format!("{}:access", second.id))
            .expect("读取")
            .is_some());
    }

    fn expired_account(id: &str) -> CloudAccount {
        let mut account = active_account(id);
        account.token_expires_at = Some("2020-01-01T00:00:00Z".to_string());
        account
    }

    struct FailingVault {
        refresh: String,
    }

    impl SecretVault for FailingVault {
        fn set(&self, _account: &str, _secret: &SecretString) -> Result<(), AppError> {
            Err(AppError::internal("模拟 Vault 写入失败"))
        }

        fn get(&self, account: &str) -> Result<Option<SecretString>, AppError> {
            if account.ends_with(":refresh") {
                Ok(Some(SecretString::new(self.refresh.clone())))
            } else {
                Ok(None)
            }
        }

        fn delete(&self, _account: &str) -> Result<(), AppError> {
            Ok(())
        }
    }

    fn saved_account_status(temp: &tempfile::TempDir) -> String {
        let text =
            std::fs::read_to_string(temp.path().join("cloud/accounts.json")).expect("账号文件");
        let value: serde_json::Value = serde_json::from_str(&text).expect("JSON");
        value["accounts"][0]["status"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }

    #[test]
    fn account_status_uses_snake_case() {
        assert_eq!(
            serde_json::to_string(&AccountStatus::NeedsReauth).expect("序列化"),
            "\"needs_reauth\""
        );
    }

    #[test]
    fn refresh_network_error_preserves_old_credentials() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[expired_account("uuid-network")])
            .expect("账号");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set("uuid-network:refresh", &SecretString::new("ghr_keep_me"))
            .expect("Refresh");
        let client = GitHubClient::new(GitHubConfig {
            client_id: "test".to_string(),
            app_slug: "quicknote-test".to_string(),
            api_base: "http://127.0.0.1:1".to_string(),
            web_base: "http://127.0.0.1:1".to_string(),
        })
        .expect("客户端");
        let service =
            CloudService::with_parts(temp.path(), vault.clone(), Some(client), None).expect("服务");
        let error = tauri::async_runtime::block_on(service.ensure_access_token("uuid-network"))
            .expect_err("网络失败必须返回错误");
        assert_eq!(error.code, ErrorCode::CloudNetworkError);
        assert_eq!(saved_account_status(&temp), "active");
        assert_eq!(
            vault
                .get("uuid-network:refresh")
                .expect("读取")
                .map(|value| value.expose().to_string()),
            Some("ghr_keep_me".to_string())
        );
    }

    #[test]
    fn refresh_invalid_grant_marks_needs_reauth() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[expired_account("uuid-invalid")])
            .expect("账号");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set("uuid-invalid:refresh", &SecretString::new("ghr_invalid"))
            .expect("Refresh");
        let server = MockServer::start(vec![r#"{"error":"invalid_grant"}"#.to_string()]);
        let service =
            CloudService::with_parts(temp.path(), vault, Some(github_client(&server.base)), None)
                .expect("服务");
        let error = tauri::async_runtime::block_on(service.ensure_access_token("uuid-invalid"))
            .expect_err("invalid_grant 必须失败");
        assert_eq!(error.code, ErrorCode::CloudAuthRequired);
        assert_eq!(saved_account_status(&temp), "needs_reauth");
    }

    #[test]
    fn vault_write_failure_marks_needs_reauth() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[expired_account("uuid-vault")])
            .expect("账号");
        let vault = Arc::new(FailingVault {
            refresh: "ghr_old".to_string(),
        });
        let server = MockServer::start(vec![
            r#"{"access_token":"ghu_new","refresh_token":"ghr_new","expires_in":28800,"refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}"#.to_string(),
        ]);
        let service =
            CloudService::with_parts(temp.path(), vault, Some(github_client(&server.base)), None)
                .expect("服务");
        let error = tauri::async_runtime::block_on(service.ensure_access_token("uuid-vault"))
            .expect_err("Vault 写入失败必须报错");
        assert_eq!(error.code, ErrorCode::InternalError);
        assert_eq!(saved_account_status(&temp), "needs_reauth");
    }

    #[test]
    fn concurrent_refresh_is_single_flight() {
        let temp = tempfile::tempdir().expect("临时目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[expired_account("uuid-concurrent")])
            .expect("账号");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set("uuid-concurrent:refresh", &SecretString::new("ghr_old"))
            .expect("Refresh");
        let server = MockServer::start(vec![
            r#"{"access_token":"ghu_single","refresh_token":"ghr_single","expires_in":28800,"refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}"#.to_string(),
        ]);
        let service = Arc::new(
            CloudService::with_parts(temp.path(), vault, Some(github_client(&server.base)), None)
                .expect("服务"),
        );
        let (first, second) = std::thread::scope(|scope| {
            let service_a = service.clone();
            let service_b = service.clone();
            let first = scope.spawn(move || {
                tauri::async_runtime::block_on(service_a.ensure_access_token("uuid-concurrent"))
            });
            let second = scope.spawn(move || {
                tauri::async_runtime::block_on(service_b.ensure_access_token("uuid-concurrent"))
            });
            (
                first.join().expect("线程 A"),
                second.join().expect("线程 B"),
            )
        });
        assert_eq!(first.expect("A").expose(), "ghu_single");
        assert_eq!(second.expect("B").expose(), "ghu_single");
    }

    #[test]
    fn logout_is_blocked_while_account_has_binding() {
        let temp = tempfile::tempdir().expect("临时目录");
        let workspace = temp.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[active_account("uuid-bound")])
            .expect("账号");
        store
            .save_binding(&oauth_binding(&root, "uuid-bound"))
            .expect("绑定");
        let service = CloudService::with_parts(
            temp.path(),
            Arc::new(MemoryVault::default()),
            None,
            Some("测试".to_string()),
        )
        .expect("服务");
        let error = service.logout("uuid-bound").expect_err("有绑定时必须拒绝");
        assert_eq!(error.code, ErrorCode::CloudAccountHasBindings);
    }

    #[test]
    fn resolves_github_git_auth_from_binding() {
        let temp = tempfile::tempdir().expect("临时目录");
        let workspace = temp.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[active_account("uuid-auth")])
            .expect("账号");
        store
            .save_binding(&oauth_binding(&root, "uuid-auth"))
            .expect("绑定");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set("uuid-auth:access", &SecretString::new("ghu_git_token"))
            .expect("Token");
        let service = CloudService::with_parts(temp.path(), vault, None, Some("测试".to_string()))
            .expect("服务");
        let (options, auth) = tauri::async_runtime::block_on(
            service.resolve_sync_context(&root, &AppConfig::default()),
        )
        .expect("解析同步上下文");
        assert_eq!(options.remote_url, "https://github.com/octocat/notes.git");
        assert_eq!(options.branch, "main");
        let auth = auth.expect("GitAuth");
        assert_eq!(auth.username, "x-access-token");
        assert_eq!(auth.token, "ghu_git_token");
    }
}

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::domain::error::{AppError, ErrorCode};

use super::model::{
    expires_soon, now_iso, AccountStatus, CloudAccount, CloudAccountDto, CloudCredential,
    CloudLoginPoll, CloudLoginStart, DeviceSession, TokenSet,
};
use super::provider::{
    AuthChallenge, CloudError, LoginOutcome, ProviderId, ProviderProfile, ProviderRegistry,
};
use super::store::CloudStore;
use super::vault::{SecretString, SecretVault};

const LOGIN_SESSION_TTL_SECONDS: u64 = 900;

pub struct AccountService {
    store: CloudStore,
    vault: Arc<dyn SecretVault>,
    registry: ProviderRegistry,
    accounts: RwLock<Vec<CloudAccount>>,
    account_changes: Mutex<()>,
    sessions: tokio::sync::Mutex<HashMap<String, DeviceSession>>,
    refresh_locks: tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl AccountService {
    pub fn new(
        store: CloudStore,
        vault: Arc<dyn SecretVault>,
        registry: ProviderRegistry,
    ) -> Result<Self, AppError> {
        let accounts = store.load_accounts();
        Ok(Self {
            store,
            vault,
            registry,
            accounts: RwLock::new(accounts.accounts),
            account_changes: Mutex::new(()),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
            refresh_locks: tokio::sync::Mutex::new(HashMap::new()),
        })
    }

    pub fn accounts_snapshot(&self) -> Vec<CloudAccount> {
        self.accounts
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn find_account(&self, account_id: &str) -> Result<CloudAccount, AppError> {
        let accounts = self
            .accounts
            .read()
            .unwrap_or_else(|error| error.into_inner());
        let account = accounts
            .iter()
            .find(|account| account.id == account_id)
            .ok_or_else(auth_required)?;
        let (access_ref, refresh_ref) = credential_refs(account_id, &account.provider);
        if account.access_credential_ref != access_ref
            || account.refresh_credential_ref != refresh_ref
        {
            return Err(auth_required());
        }
        Ok(account.clone())
    }

    pub async fn begin_login(&self, provider: ProviderId) -> Result<CloudLoginStart, AppError> {
        let handle = self.registry.get(provider)?;
        let challenge = handle.account.begin_login().await?;
        let AuthChallenge::DeviceCode {
            device_code,
            user_code,
            verification_uri,
            expires_in,
            interval,
        } = challenge
        else {
            return Err(AppError::new(
                ErrorCode::CloudUnsupported,
                "当前 Provider 的授权方式尚未实现",
            ));
        };
        let session_id = uuid::Uuid::new_v4().to_string();
        let interval = interval.max(5);
        let session = DeviceSession {
            provider: provider.as_str().to_string(),
            device_code,
            expires_at: Instant::now() + Duration::from_secs(expires_in),
            interval,
            last_poll: None,
        };
        self.sessions
            .lock()
            .await
            .insert(session_id.clone(), session);
        Ok(CloudLoginStart {
            session_id,
            user_code,
            verification_uri,
            expires_in: expires_in.min(LOGIN_SESSION_TTL_SECONDS),
            interval,
        })
    }

    pub async fn poll_login(&self, session_id: &str) -> Result<CloudLoginPoll, AppError> {
        let (provider, device_code, interval) = {
            let mut sessions = self.sessions.lock().await;
            let Some(session) = sessions.get_mut(session_id) else {
                return Ok(expired_poll("授权会话已结束，请重新开始"));
            };
            if Instant::now() >= session.expires_at {
                sessions.remove(session_id);
                return Ok(expired_poll("授权码已过期，请重新开始"));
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
            (
                ProviderId::parse(&session.provider).ok_or_else(|| {
                    AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider")
                })?,
                session.device_code.clone(),
                session.interval,
            )
        };
        let handle = self.registry.get(provider)?;
        let outcome = handle.account.poll_login(&device_code, interval).await?;
        match outcome {
            LoginOutcome::Pending {
                interval: next_interval,
                message,
            } => {
                if let Some(next) = next_interval {
                    self.update_session_interval(session_id, next).await;
                }
                Ok(CloudLoginPoll {
                    status: "pending".to_string(),
                    account: None,
                    message: message.or_else(|| Some("等待用户在 GitHub 完成授权".to_string())),
                    interval: next_interval.or(Some(interval)),
                })
            }
            LoginOutcome::SlowDown { interval } => {
                self.update_session_interval(session_id, interval).await;
                Ok(CloudLoginPoll {
                    status: "pending".to_string(),
                    account: None,
                    message: Some("GitHub 要求降低轮询频率".to_string()),
                    interval: Some(interval),
                })
            }
            LoginOutcome::Expired => {
                self.sessions.lock().await.remove(session_id);
                Ok(expired_poll("授权码已过期，请重新开始"))
            }
            LoginOutcome::Denied => {
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "denied".to_string(),
                    account: None,
                    message: Some("用户取消了 GitHub 授权".to_string()),
                    interval: None,
                })
            }
            LoginOutcome::Authorized { tokens } => {
                let access = SecretString::new(tokens.access_token.clone());
                let profile = handle.account.profile(&access).await?;
                let account = self.finish_login(provider, profile, tokens)?;
                self.sessions.lock().await.remove(session_id);
                Ok(CloudLoginPoll {
                    status: "success".to_string(),
                    account: Some(account),
                    message: None,
                    interval: None,
                })
            }
        }
    }

    async fn update_session_interval(&self, session_id: &str, interval: u64) {
        if let Some(session) = self.sessions.lock().await.get_mut(session_id) {
            session.interval = interval.max(5);
        }
    }

    pub async fn cancel_login(&self, session_id: &str) {
        self.sessions.lock().await.remove(session_id);
    }

    pub async fn add_gitee_account(
        &self,
        access: SecretString,
    ) -> Result<CloudAccountDto, AppError> {
        let provider = ProviderId::Gitee;
        let handle = self.registry.get(provider)?;
        let profile = handle.account.profile(&access).await?;
        self.finish_login(
            provider,
            profile,
            TokenSet {
                access_token: access.expose().to_string(),
                refresh_token: None,
                expires_at: None,
                refresh_expires_at: None,
                scope: None,
            },
        )
    }

    fn finish_login(
        &self,
        provider: ProviderId,
        profile: ProviderProfile,
        tokens: TokenSet,
    ) -> Result<CloudAccountDto, AppError> {
        let _change = self
            .account_changes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let now = now_iso();
        let mut accounts = self.accounts_snapshot();
        let existing = accounts.iter().position(|account| {
            account.provider == provider.as_str()
                && account.provider_user_id == profile.provider_user_id
        });
        let id = existing
            .map(|index| accounts[index].id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let (access_credential_ref, refresh_credential_ref) =
            credential_refs(&id, provider.as_str());
        let account = CloudAccount {
            id: id.clone(),
            provider: provider.as_str().to_string(),
            provider_user_id: profile.provider_user_id,
            login: profile.login,
            display_name: profile.display_name,
            avatar_url: profile.avatar_url,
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
                .unwrap_or(profile.scopes),
            access_credential_ref,
            refresh_credential_ref,
        };
        let previous_access = self.vault.get(&account.access_credential_ref)?;
        let previous_refresh = self.vault.get(&account.refresh_credential_ref)?;
        let previous_metadata = self.credentials_snapshot();
        if let Some(index) = existing {
            accounts[index] = account.clone();
        } else {
            accounts.push(account.clone());
        }
        let persist = || -> Result<(), AppError> {
            self.replace_vault_secret(
                &account.access_credential_ref,
                Some(&SecretString::new(&tokens.access_token)),
            )?;
            self.replace_vault_secret(
                &account.refresh_credential_ref,
                tokens
                    .refresh_token
                    .as_ref()
                    .map(SecretString::new)
                    .as_ref(),
            )?;
            self.upsert_credential_metadata(&account, &tokens)?;
            self.store.save_accounts(&accounts)
        };
        if let Err(error) = persist() {
            let _ =
                self.replace_vault_secret(&account.access_credential_ref, previous_access.as_ref());
            let _ = self
                .replace_vault_secret(&account.refresh_credential_ref, previous_refresh.as_ref());
            let _ = self.store.save_credentials(&previous_metadata);
            return Err(error);
        }
        *self
            .accounts
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        Ok(self.account_dto(&account))
    }

    fn replace_vault_secret(
        &self,
        key: &str,
        secret: Option<&SecretString>,
    ) -> Result<(), AppError> {
        match secret {
            Some(value) => self.vault.set(key, value),
            None => self.vault.delete(key),
        }
    }

    fn upsert_credential_metadata(
        &self,
        account: &CloudAccount,
        tokens: &TokenSet,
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
        if tokens.refresh_token.is_some() || tokens.refresh_expires_at.is_some() {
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
        }
        self.store.save_credentials(&credentials)?;
        Ok(())
    }

    fn credentials_snapshot(&self) -> Vec<CloudCredential> {
        self.store.load_credentials().credentials
    }

    pub fn list_accounts(&self) -> Vec<CloudAccountDto> {
        self.accounts_snapshot()
            .iter()
            .map(|account| self.account_dto(account))
            .collect()
    }

    pub fn account_dto(&self, account: &CloudAccount) -> CloudAccountDto {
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
        let _change = self
            .account_changes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let account = self.find_account(account_id)?;
        let mut accounts = self.accounts_snapshot();
        if let Some(item) = accounts.iter_mut().find(|item| item.id == account_id) {
            item.status = AccountStatus::Revoked;
            item.token_expires_at = None;
            item.refresh_expires_at = None;
        }
        self.store.save_accounts(&accounts)?;
        *self
            .accounts
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        let access_deleted = self.vault.delete(&account.access_credential_ref);
        let refresh_deleted = self.vault.delete(&account.refresh_credential_ref);
        access_deleted.and(refresh_deleted)?;
        let mut credentials = self.credentials_snapshot();
        credentials.retain(|credential| credential.account_id != account_id);
        self.store.save_credentials(&credentials)?;
        if self.store.binding_count_for_account(account_id) == 0 {
            let mut accounts = self.accounts_snapshot();
            accounts.retain(|item| item.id != account_id);
            self.store.save_accounts(&accounts)?;
            *self
                .accounts
                .write()
                .unwrap_or_else(|error| error.into_inner()) = accounts;
        }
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
        require_active(&account)?;
        if account.provider == ProviderId::Gitee.as_str() {
            let _change = self
                .account_changes
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let account = self.find_account(account_id)?;
            require_active(&account)?;
            if let Some(token) = self.vault.get(&account.access_credential_ref)? {
                return Ok(token);
            }
            self.set_status(account_id, AccountStatus::NeedsReauth)?;
            return Err(auth_required());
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
        require_active(&account)?;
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
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let response = match handle.account.refresh(&refresh).await {
            Ok(response) => response,
            Err(error) => {
                if matches!(
                    error.code,
                    ErrorCode::CloudNetworkError | ErrorCode::CloudRateLimited
                ) {
                    return Err(error.into());
                }
                self.mark_needs_reauth(account_id)?;
                return Err(AppError::new(
                    ErrorCode::CloudAuthRequired,
                    "GitHub 登录已失效，请重新授权",
                )
                .with_details(error.details.unwrap_or_default()));
            }
        };
        let access_token = response.access_token;
        let new_refresh = response.refresh_token.clone();
        let expires_at = response.expires_at.clone();
        let refresh_expires_at = response
            .refresh_expires_at
            .clone()
            .or_else(|| account.refresh_expires_at.clone());
        let tokens = TokenSet {
            access_token: access_token.clone(),
            refresh_token: new_refresh.clone(),
            expires_at: expires_at.clone(),
            refresh_expires_at: refresh_expires_at.clone(),
            scope: response.scope,
        };
        let _change = self
            .account_changes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let current = self.find_account(account_id)?;
        require_active(&current)?;
        if self.vault.get(&current.refresh_credential_ref)?.as_ref() != Some(&refresh) {
            return Err(auth_required());
        }
        // 先保存新的 Refresh Token，再保存 Access Token，降低轮换后崩溃导致凭据丢失的风险。
        if let Some(refresh_token) = &new_refresh {
            if let Err(error) = self.vault.set(
                &account.refresh_credential_ref,
                &SecretString::new(refresh_token.clone()),
            ) {
                let _ = self.set_status(account_id, AccountStatus::NeedsReauth);
                return Err(error);
            }
        }
        if let Err(error) = self.vault.set(
            &account.access_credential_ref,
            &SecretString::new(access_token.clone()),
        ) {
            let _ = self.set_status(account_id, AccountStatus::NeedsReauth);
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

    pub fn mark_needs_reauth(&self, account_id: &str) -> Result<(), AppError> {
        let _change = self
            .account_changes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        self.set_status(account_id, AccountStatus::NeedsReauth)
    }

    fn set_status(&self, account_id: &str, status: AccountStatus) -> Result<(), AppError> {
        let mut accounts = self.accounts_snapshot();
        if let Some(index) = accounts.iter().position(|item| item.id == account_id) {
            if accounts[index].status == AccountStatus::Revoked {
                return Ok(());
            }
            accounts[index].status = status;
            self.store.save_accounts(&accounts)?;
            *self
                .accounts
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = accounts;
        }
        Ok(())
    }

    pub fn require_current_credential(
        &self,
        account_id: &str,
        token: &SecretString,
    ) -> Result<(), AppError> {
        self.with_active_credential(account_id, Some(token), |_| Ok(()))
    }

    pub fn with_active_credential<T>(
        &self,
        account_id: &str,
        token: Option<&SecretString>,
        operation: impl FnOnce(&CloudAccount) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let _change = self
            .account_changes
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let account = self.find_account(account_id)?;
        require_active(&account)?;
        let current = self
            .vault
            .get(&account.access_credential_ref)?
            .ok_or_else(auth_required)?;
        if token.is_some_and(|token| token != &current) {
            return Err(auth_required());
        }
        operation(&account)
    }

    pub fn observe_provider_result<T>(
        &self,
        account: &CloudAccount,
        token: &SecretString,
        result: Result<T, CloudError>,
    ) -> Result<T, AppError> {
        if account.provider == ProviderId::Gitee.as_str()
            && result
                .as_ref()
                .is_err_and(|error| error.code == ErrorCode::CloudAuthRequired)
        {
            let _change = self
                .account_changes
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if self.vault.get(&account.access_credential_ref)?.as_ref() == Some(token) {
                self.set_status(&account.id, AccountStatus::NeedsReauth)?;
            }
        }
        result.map_err(Into::into)
    }
}

fn require_active(account: &CloudAccount) -> Result<(), AppError> {
    if account.status != AccountStatus::Active {
        return Err(auth_required());
    }
    Ok(())
}

fn auth_required() -> AppError {
    AppError::new(
        ErrorCode::CloudAuthRequired,
        "云端账号尚未授权或授权已失效，请重新授权",
    )
}

fn credential_refs(account_id: &str, provider: &str) -> (String, String) {
    // Installed GitHub accounts keep their historic references. New Gitee references include
    // the provider so a copied account entry can't redirect a Gitee request to an OAuth secret.
    let prefix = if provider == ProviderId::Gitee.as_str() {
        format!("gitee:{account_id}")
    } else {
        account_id.to_string()
    };
    (format!("{prefix}:access"), format!("{prefix}:refresh"))
}

fn expired_poll(message: &str) -> CloudLoginPoll {
    CloudLoginPoll {
        status: "expired".to_string(),
        account: None,
        message: Some(message.to_string()),
        interval: None,
    }
}

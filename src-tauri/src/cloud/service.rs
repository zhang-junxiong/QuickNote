use std::sync::Arc;

use crate::domain::dto::AppConfig;
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::SyncOptions;

use super::account_service::AccountService;
use super::credential_service::CredentialService;
use super::gitee_provider::GiteeProvider;
use super::github::{GitHubClient, GitHubConfig};
use super::github_provider::{GitHubGitCredentialProvider, GitHubProvider};
use super::model::{
    CloudAccountDto, CloudBindingDto, CloudBindingResult, CloudLoginPoll, CloudLoginStart,
    CloudOrganizationDto, CloudProviderInfo, CloudRepositoryDto, CloudRepositoryPage,
    CloudSyncStatus, CreateCloudRepositoryRequest, PROVIDER_GITHUB,
};
use super::provider::{AccountProvider, ProviderHandle, ProviderId, ProviderRegistry};
use super::repository_service::RepositoryService;
use super::store::CloudStore;
use super::vault::{SecretString, SecretVault, WindowsCloudVault};

#[cfg(test)]
use super::model::{
    add_seconds, now_iso, AccountStatus, CloudAccount, RepositoryInfo, WorkspaceRemoteBinding,
    CLOUD_SCHEMA_VERSION,
};
#[cfg(test)]
use crate::domain::error::ErrorCode;
#[cfg(test)]
use crate::services::storage;

/// 兼容 Facade：保留既有命令调用与 DTO，内部委托给 AccountService /
/// CredentialService / RepositoryService 与 ProviderRegistry。
pub struct CloudService {
    registry: ProviderRegistry,
    accounts: Arc<AccountService>,
    credentials: Arc<CredentialService>,
    repositories: Arc<RepositoryService>,
    provider_error: Option<String>,
    install_url: Option<String>,
}

impl CloudService {
    pub fn new(data_dir: &std::path::Path) -> Result<Self, AppError> {
        let store = CloudStore::new(data_dir)?;
        let (client, provider_error) = match GitHubConfig::from_env() {
            Ok(config) => match GitHubClient::new(config) {
                Ok(client) => (Some(client), None),
                Err(error) => (None, Some(error.message)),
            },
            Err(error) => {
                log::warn!("GitHub Provider 未启用：{}", error.message);
                (None, Some(error.message))
            }
        };
        Self::from_store(
            store,
            Arc::new(WindowsCloudVault::default()),
            client,
            provider_error,
        )
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub fn with_parts(
        data_dir: &std::path::Path,
        vault: Arc<dyn SecretVault>,
        github: Option<GitHubClient>,
        provider_error: Option<String>,
    ) -> Result<Self, AppError> {
        let store = CloudStore::new(data_dir)?;
        Self::from_store(store, vault, github, provider_error)
    }

    fn from_store(
        store: CloudStore,
        vault: Arc<dyn SecretVault>,
        github: Option<GitHubClient>,
        provider_error: Option<String>,
    ) -> Result<Self, AppError> {
        let mut registry = ProviderRegistry::default();
        let mut install_url = None;
        if let Some(client) = github {
            install_url = Some(client.config().install_url());
            let provider = Arc::new(GitHubProvider::new(Arc::new(client)));
            let capabilities = provider.capabilities();
            registry.register(
                ProviderId::GitHub,
                ProviderHandle {
                    account: provider.clone(),
                    repository: provider.clone(),
                    git: Arc::new(GitHubGitCredentialProvider),
                    capabilities,
                },
            );
        }
        if let Ok(provider) = GiteeProvider::from_env() {
            let provider = Arc::new(provider);
            registry.register(
                ProviderId::Gitee,
                ProviderHandle {
                    account: provider.clone(),
                    repository: provider.clone(),
                    git: provider.clone(),
                    capabilities: provider.capabilities(),
                },
            );
        }
        let accounts = Arc::new(AccountService::new(store.clone(), vault, registry.clone())?);
        let credentials = Arc::new(CredentialService::new(
            store.clone(),
            accounts.clone(),
            registry.clone(),
        ));
        let repositories = Arc::new(RepositoryService::new(
            store.clone(),
            accounts.clone(),
            registry.clone(),
        ));
        Ok(Self {
            registry,
            accounts,
            credentials,
            repositories,
            provider_error,
            install_url,
        })
    }

    pub fn provider_info(&self) -> CloudProviderInfo {
        let handle = self.registry.get(ProviderId::GitHub).ok();
        let configured = handle.is_some();
        let capabilities = handle.as_ref().map(|handle| &handle.capabilities);
        CloudProviderInfo {
            id: PROVIDER_GITHUB.to_string(),
            name: "GitHub".to_string(),
            configured,
            device_flow: capabilities.map(|value| value.device_flow).unwrap_or(false),
            create_personal_repo: capabilities
                .map(|value| value.create_personal_repo)
                .unwrap_or(false),
            create_org_repo: capabilities
                .map(|value| value.create_org_repo)
                .unwrap_or(false),
            install_url: self.install_url.clone(),
            message: if configured {
                None
            } else {
                self.provider_error.clone()
            },
        }
    }

    pub fn list_providers(&self) -> Vec<CloudProviderInfo> {
        let gitee = self.registry.get(ProviderId::Gitee).ok();
        vec![
            self.provider_info(),
            CloudProviderInfo {
                id: ProviderId::Gitee.as_str().to_string(),
                name: "Gitee".to_string(),
                configured: gitee.is_some(),
                device_flow: false,
                create_personal_repo: gitee
                    .is_some_and(|provider| provider.capabilities.create_personal_repo),
                create_org_repo: false,
                install_url: None,
                message: (!self.registry.contains(ProviderId::Gitee))
                    .then(|| "无法初始化 Gitee 客户端".to_string()),
            },
        ]
    }

    pub async fn add_gitee_account(&self, token: String) -> Result<CloudAccountDto, AppError> {
        self.accounts
            .add_gitee_account(SecretString::new(token))
            .await
    }

    pub async fn begin_login(&self) -> Result<CloudLoginStart, AppError> {
        self.accounts.begin_login(ProviderId::GitHub).await
    }

    pub async fn poll_login(&self, session_id: &str) -> Result<CloudLoginPoll, AppError> {
        self.accounts.poll_login(session_id).await
    }

    pub async fn cancel_login(&self, session_id: &str) {
        self.accounts.cancel_login(session_id).await;
    }

    pub fn list_accounts(&self) -> Vec<CloudAccountDto> {
        self.accounts.list_accounts()
    }

    pub fn logout(&self, account_id: &str) -> Result<(), AppError> {
        self.accounts.logout(account_id)
    }

    #[allow(dead_code)]
    pub async fn ensure_access_token(&self, account_id: &str) -> Result<SecretString, AppError> {
        self.accounts.ensure_access_token(account_id).await
    }

    pub async fn list_repositories(
        &self,
        account_id: &str,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<CloudRepositoryPage, AppError> {
        self.repositories
            .list_repositories(account_id, page, per_page, search)
            .await
    }

    pub async fn list_organizations(
        &self,
        account_id: &str,
    ) -> Result<Vec<CloudOrganizationDto>, AppError> {
        self.repositories.list_organizations(account_id).await
    }

    pub async fn create_repository(
        &self,
        account_id: &str,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<CloudRepositoryDto, AppError> {
        self.repositories
            .create_repository(account_id, request)
            .await
    }

    pub fn get_binding(&self, partition: &str) -> Option<CloudBindingDto> {
        self.repositories.get_binding(partition)
    }

    pub fn binding_summary(&self, partition: &str) -> CloudSyncStatus {
        self.repositories.binding_summary(partition)
    }

    /// 绑定参数由命令层逐项映射，保持扁平以便与 IPC 字段一一对应。
    #[allow(clippy::too_many_arguments)]
    pub async fn bind_workspace(
        &self,
        workspace: &WorkspaceRoot,
        partition: &str,
        account_id: &str,
        owner: &str,
        repo: &str,
        branch: &str,
        overwrite: bool,
        expected_repository_id: Option<&str>,
    ) -> Result<CloudBindingResult, AppError> {
        self.repositories
            .bind_workspace(
                workspace,
                partition,
                account_id,
                owner,
                repo,
                branch,
                overwrite,
                expected_repository_id,
            )
            .await
    }

    pub fn unbind_workspace(&self, partition: &str) -> Result<bool, AppError> {
        self.repositories.unbind_workspace(partition)
    }

    pub fn copy_clone_binding(
        &self,
        source_partition: &str,
        expected_account_id: &str,
        expected_remote_url: &str,
        expected_branch: &str,
        target_partition: &str,
    ) -> Result<CloudBindingDto, AppError> {
        self.repositories.copy_clone_binding(
            source_partition,
            expected_account_id,
            expected_remote_url,
            expected_branch,
            target_partition,
        )
    }

    pub async fn resolve_sync_context(
        &self,
        workspace: &WorkspaceRoot,
        partition: &str,
        config: &AppConfig,
    ) -> Result<(SyncOptions, Option<GitAuth>), AppError> {
        self.credentials
            .resolve_sync_context(workspace, partition, config)
            .await
    }

    pub(crate) async fn resolve_gitee_team_context(
        &self,
        account_id: &str,
        owner: &str,
        name: &str,
        expected_repository_id: Option<&str>,
    ) -> Result<(String, super::model::RepositoryInfo, GitAuth), AppError> {
        self.credentials
            .resolve_gitee_team_context(account_id, owner, name, expected_repository_id)
            .await
    }

    pub(crate) async fn selected_repository_auth(
        &self,
        account_id: &str,
        owner: &str,
        name: &str,
        expected_id: &str,
    ) -> Result<(String, super::model::RepositoryInfo, GitAuth), AppError> {
        self.credentials
            .selected_repository_auth(account_id, owner, name, Some(expected_id))
            .await
    }

    pub(crate) fn require_current_gitee_team_auth(
        &self,
        account_id: &str,
        auth: &GitAuth,
    ) -> Result<(), AppError> {
        self.credentials
            .require_current_gitee_team_auth(account_id, auth)
    }

    pub fn touch_binding_sync_time(&self, partition: &str, at: &str) {
        self.repositories.touch_binding_sync_time(partition, at);
    }
}

#[cfg(test)]
fn validate_repo_name(name: &str) -> Result<(), AppError> {
    super::github_provider::validate_repo_name(name).map_err(AppError::invalid_argument)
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

    fn oauth_binding(partition: &str, account_id: &str) -> WorkspaceRemoteBinding {
        WorkspaceRemoteBinding {
            schema_version: CLOUD_SCHEMA_VERSION,
            workspace_hash: partition.to_string(),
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
    fn logout_revokes_only_selected_bound_account_and_keeps_binding() {
        let temp = tempfile::tempdir().expect("临时目录");
        let workspace = temp.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        let _root = WorkspaceRoot::new(&workspace).expect("根目录");
        let store = CloudStore::new(temp.path()).expect("存储");
        store
            .save_accounts(&[active_account("uuid-bound"), active_account("uuid-other")])
            .expect("账号");
        store
            .save_binding(&oauth_binding(
                &storage::workspace_partition("workspace-a"),
                "uuid-bound",
            ))
            .expect("绑定");
        let vault = Arc::new(MemoryVault::default());
        for subject in ["uuid-bound", "uuid-other"] {
            vault
                .set(
                    &format!("{subject}:access"),
                    &SecretString::new("test-vault-token"),
                )
                .unwrap();
        }
        let service =
            CloudService::with_parts(temp.path(), vault.clone(), None, Some("测试".to_string()))
                .expect("服务");
        service.logout("uuid-bound").expect("退出保留对象绑定");
        let binding = service
            .get_binding(&storage::workspace_partition("workspace-a"))
            .unwrap();
        assert_eq!(binding.account_id.as_deref(), Some("uuid-bound"));
        let accounts = service.list_accounts();
        assert_eq!(
            accounts
                .iter()
                .find(|account| account.id == "uuid-bound")
                .unwrap()
                .status,
            AccountStatus::Revoked
        );
        assert_eq!(
            accounts
                .iter()
                .find(|account| account.id == "uuid-other")
                .unwrap()
                .status,
            AccountStatus::Active
        );
        assert!(vault.get("uuid-bound:access").unwrap().is_none());
        assert!(vault.get("uuid-other:access").unwrap().is_some());
        let error =
            tauri::async_runtime::block_on(service.ensure_access_token("uuid-bound")).unwrap_err();
        assert_eq!(error.code, ErrorCode::CloudAuthRequired);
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
        let partition = storage::workspace_partition("workspace-a");
        store
            .save_binding(&oauth_binding(&partition, "uuid-auth"))
            .expect("绑定");
        let vault = Arc::new(MemoryVault::default());
        vault
            .set("uuid-auth:access", &SecretString::new("ghu_git_token"))
            .expect("Token");
        let server = MockServer::start(vec![
            repo_json().to_string(),
            repo_json().replace("\"id\": 100", "\"id\": 101"),
            repo_json().replace("\"push\": true", "\"push\": false"),
        ]);
        let service =
            CloudService::with_parts(temp.path(), vault, Some(github_client(&server.base)), None)
                .expect("服务");
        let (options, auth) = tauri::async_runtime::block_on(service.resolve_sync_context(
            &root,
            &partition,
            &AppConfig::default(),
        ))
        .expect("解析同步上下文");
        assert_eq!(options.remote_url, "https://github.com/octocat/notes.git");
        assert_eq!(options.branch, "main");
        let auth = auth.expect("GitAuth");
        assert_eq!(auth.username, "x-access-token");
        assert_eq!(auth.token, "ghu_git_token");

        // 同名远端被替换或变为只读时，保留原绑定并停止签发 Git 凭据。
        for _ in 0..2 {
            let error = tauri::async_runtime::block_on(service.resolve_sync_context(
                &root,
                &partition,
                &AppConfig::default(),
            ))
            .expect_err("远端仓库身份或写权限已变化");
            assert_eq!(error.code, ErrorCode::CloudRepoPermissionDenied);
        }

        // 同一路径的另一个工作区身份不能读取该绑定。
        let other = storage::workspace_partition("workspace-b");
        assert!(service.get_binding(&other).is_none());
        let error = tauri::async_runtime::block_on(service.resolve_sync_context(
            &root,
            &other,
            &AppConfig::default(),
        ))
        .expect_err("其他工作区不得使用该绑定");
        assert_eq!(error.code, ErrorCode::SyncNotConfigured);
    }
}

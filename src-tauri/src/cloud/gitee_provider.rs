use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use url::Url;

use crate::domain::error::ErrorCode;

use super::model::{
    CloudAccount, CloudOrganizationDto, CreateCloudRepositoryRequest, RepositoryInfo,
    RepositoryPermissions, TokenSet,
};
use super::provider::{
    AccountProvider, AuthChallenge, CloudError, GitCredential, GitCredentialProvider, LoginOutcome,
    ProviderCapabilities, ProviderId, ProviderProfile, RepositoryPage, RepositoryProvider,
};
use super::vault::SecretString;

const API_BASE: &str = "https://gitee.com/api/v5/";
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

pub struct GiteeProvider {
    client: reqwest::Client,
    api_base: Url,
}

#[derive(Deserialize)]
struct GiteeUser {
    id: u64,
    login: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct GiteeRepository {
    id: u64,
    full_name: String,
    description: Option<String>,
    private: bool,
    #[serde(default)]
    internal: bool,
    default_branch: Option<String>,
    #[serde(alias = "permissions")]
    permission: Option<RepositoryPermissions>,
    #[serde(alias = "is_empty")]
    empty: Option<bool>,
    namespace: Option<GiteeNamespace>,
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct GiteeNamespace {
    #[serde(rename = "type")]
    kind: String,
}

impl GiteeProvider {
    pub fn from_env() -> Result<Self, CloudError> {
        #[cfg(debug_assertions)]
        if let Some(base) = std::env::var_os("QUICKNOTE_GITEE_API_BASE") {
            return Self::with_base(base.to_str().ok_or_else(bad_base)?);
        }
        Self::with_base(API_BASE)
    }

    fn with_base(value: &str) -> Result<Self, CloudError> {
        let mut api_base = Url::parse(value).map_err(|_| bad_base())?;
        let mock = cfg!(debug_assertions)
            && api_base.scheme() == "http"
            && api_base.host_str() == Some("127.0.0.1")
            && api_base.port().is_some();
        if value != API_BASE
            && (!mock
                || !api_base.username().is_empty()
                || api_base.password().is_some()
                || api_base.query().is_some()
                || api_base.fragment().is_some()
                || !matches!(api_base.path(), "/api/v5" | "/api/v5/"))
        {
            return Err(bad_base());
        }
        api_base.set_path("/api/v5/");
        let mut builder = reqwest::Client::builder()
            .user_agent("QuickNote/0.1 (Windows)")
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none());
        if mock {
            builder = builder.no_proxy();
        }
        let client = builder.build().map_err(|_| {
            CloudError::new(
                ErrorCode::CloudNetworkError,
                "无法初始化 Gitee HTTPS 客户端",
            )
        })?;
        Ok(Self { client, api_base })
    }

    fn request(
        &self,
        method: Method,
        route: &str,
        token: &SecretString,
    ) -> Result<reqwest::RequestBuilder, CloudError> {
        let url = self
            .api_base
            .join(route)
            .map_err(|_| invalid_repository())?;
        self.authorized_request(method, url, token)
    }

    fn authorized_request(
        &self,
        method: Method,
        url: Url,
        token: &SecretString,
    ) -> Result<reqwest::RequestBuilder, CloudError> {
        self.validate_token(token)?;
        Ok(self.client.request(method, url).bearer_auth(token.expose()))
    }

    fn validate_token(&self, token: &SecretString) -> Result<(), CloudError> {
        let value = token.expose();
        let test_token = value.starts_with("qn-test-");
        if test_token != (self.api_base.scheme() == "http")
            || !(8..=512).contains(&value.len())
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        {
            return Err(CloudError::new(
                ErrorCode::InvalidArgument,
                "Gitee 个人访问令牌格式无效",
            ));
        }
        Ok(())
    }

    async fn decode<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
        create: bool,
    ) -> Result<T, CloudError> {
        let mut response = request.send().await.map_err(|_| network_error())?;
        let status = response.status();
        if !status.is_success() {
            return Err(api_status_error(status, create));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| network_error())? {
            if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err(invalid_response());
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| invalid_response())
    }

    fn urls(&self, full_name: &str) -> Result<(String, String), CloudError> {
        let (owner, repo) = full_name.split_once('/').ok_or_else(invalid_repository)?;
        validate_segment(owner)?;
        validate_segment(repo)?;
        let html = self
            .api_base
            .join(&format!("/{full_name}"))
            .map_err(|_| invalid_repository())?
            .to_string();
        Ok((format!("{html}.git"), html))
    }

    fn repository_info(
        &self,
        repository: GiteeRepository,
        token: &SecretString,
    ) -> Result<RepositoryInfo, CloudError> {
        if repository.id == 0 || repository.full_name.contains(token.expose()) {
            return Err(invalid_response());
        }
        let (clone_url_https, html_url) = self.urls(&repository.full_name)?;
        let (owner, name) = repository
            .full_name
            .split_once('/')
            .ok_or_else(invalid_repository)?;
        let visibility = if repository.private {
            "private"
        } else if repository.internal {
            "internal"
        } else {
            "public"
        };
        let default_branch = repository
            .default_branch
            .filter(|branch| {
                crate::git::sync::validate_branch(branch).is_ok()
                    && !branch.contains(token.expose())
            })
            .unwrap_or_default();
        Ok(RepositoryInfo {
            provider: ProviderId::Gitee.as_str().to_string(),
            provider_repo_id: repository.id.to_string(),
            owner: owner.to_string(),
            name: name.to_string(),
            full_name: repository.full_name,
            description: public_text(repository.description, token, 1_024),
            clone_url_https,
            html_url,
            private: repository.private,
            visibility: visibility.to_string(),
            default_branch,
            owner_type: if repository.namespace.is_some_and(|namespace| {
                namespace.kind.eq_ignore_ascii_case("group")
                    || namespace.kind.eq_ignore_ascii_case("organization")
            }) {
                "Organization".to_string()
            } else {
                "User".to_string()
            },
            permissions: repository.permission,
            is_empty: repository.empty,
            updated_at: public_text(repository.updated_at, token, 80),
        })
    }
}

#[async_trait]
impl AccountProvider for GiteeProvider {
    fn id(&self) -> ProviderId {
        ProviderId::Gitee
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            device_flow: false,
            oauth_broker: false,
            refresh_token: false,
            create_personal_repo: true,
            create_org_repo: false,
            git_https_token: true,
        }
    }

    async fn begin_login(&self) -> Result<AuthChallenge, CloudError> {
        Err(CloudError::unsupported("Gitee 账号使用个人访问令牌"))
    }

    async fn poll_login(&self, _: &SecretString, _: u64) -> Result<LoginOutcome, CloudError> {
        Err(CloudError::unsupported("Gitee 账号使用个人访问令牌"))
    }

    async fn refresh(&self, _: &SecretString) -> Result<TokenSet, CloudError> {
        Err(CloudError::unsupported("请在 Gitee 重新生成个人访问令牌"))
    }

    async fn profile(&self, token: &SecretString) -> Result<ProviderProfile, CloudError> {
        let profile: GiteeUser = self
            .decode(self.request(Method::GET, "user", token)?, false)
            .await?;
        if profile.id == 0 || profile.login.contains(token.expose()) {
            return Err(invalid_response());
        }
        validate_segment(&profile.login).map_err(|_| invalid_response())?;
        Ok(ProviderProfile {
            provider_user_id: profile.id.to_string(),
            login: profile.login,
            display_name: public_text(profile.name, token, 200),
            avatar_url: None,
            scopes: Vec::new(),
        })
    }
}

#[async_trait]
impl RepositoryProvider for GiteeProvider {
    async fn list(
        &self,
        token: &SecretString,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<RepositoryPage, CloudError> {
        let per_page = per_page.clamp(1, 100);
        let mut url = self
            .api_base
            .join("user/repos")
            .map_err(|_| invalid_repository())?;
        url.query_pairs_mut()
            .append_pair("page", &page.max(1).to_string())
            .append_pair("per_page", &per_page.to_string())
            .append_pair("sort", "updated");
        if let Some(query) = search.map(str::trim).filter(|value| !value.is_empty()) {
            if query.len() > 200 || query.contains(token.expose()) {
                return Err(CloudError::new(
                    ErrorCode::InvalidArgument,
                    "Gitee 仓库搜索内容无效",
                ));
            }
            url.query_pairs_mut().append_pair("q", query);
        }
        let request = self.authorized_request(Method::GET, url, token)?;
        let repositories: Vec<GiteeRepository> = self.decode(request, false).await?;
        let has_more = repositories.len() == per_page as usize;
        let items = repositories
            .into_iter()
            .map(|repo| self.repository_info(repo, token))
            .collect::<Result<_, _>>()?;
        Ok(RepositoryPage {
            items,
            has_more,
            warnings: Vec::new(),
            total: None,
        })
    }

    async fn organizations(
        &self,
        _: &SecretString,
    ) -> Result<Vec<CloudOrganizationDto>, CloudError> {
        Ok(Vec::new())
    }

    async fn get(
        &self,
        token: &SecretString,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, CloudError> {
        validate_segment(owner)?;
        validate_segment(repo)?;
        let path = format!("{owner}/{repo}");
        if path.contains(token.expose()) {
            return Err(invalid_repository());
        }
        let request = self.request(Method::GET, &format!("repos/{path}"), token)?;
        let result = self.repository_info(self.decode(request, false).await?, token)?;
        if !result.full_name.eq_ignore_ascii_case(&path) {
            return Err(invalid_repository());
        }
        Ok(result)
    }

    async fn create(
        &self,
        token: &SecretString,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError> {
        if !matches!(request.owner_type.as_str(), "user" | "personal")
            || request.organization.is_some()
        {
            return Err(CloudError::unsupported("QuickNote 支持创建 Gitee 个人仓库"));
        }
        super::github_provider::validate_repo_name(&request.name)
            .map_err(|_| invalid_repository())?;
        if request.name.contains(token.expose())
            || request
                .description
                .as_deref()
                .is_some_and(|value| value.contains(token.expose()))
        {
            return Err(invalid_repository());
        }
        let private = request.private.unwrap_or(true);
        let body = json!({
            "name": request.name,
            "description": request.description,
            "private": private,
            "has_issues": false,
            "has_wiki": false,
            "auto_init": false
        });
        let request = self.request(Method::POST, "user/repos", token)?.json(&body);
        let info = self.repository_info(self.decode(request, true).await?, token)?;
        if info.private != private {
            return Err(CloudError::new(
                ErrorCode::CloudRepoCreateFailed,
                "Gitee 返回的仓库可见性与请求不符，请先在 Gitee 核对仓库设置",
            ));
        }
        Ok(info)
    }
}

impl GitCredentialProvider for GiteeProvider {
    fn credential(
        &self,
        account: &CloudAccount,
        repository: &RepositoryInfo,
        token: &SecretString,
    ) -> Result<GitCredential, CloudError> {
        self.validate_token(token)?;
        validate_segment(&account.login)?;
        if account.provider != ProviderId::Gitee.as_str()
            || repository.provider != ProviderId::Gitee.as_str()
            || repository.clone_url_https != self.urls(&repository.full_name)?.0
        {
            return Err(invalid_repository());
        }
        Ok(GitCredential {
            username: account.login.clone(),
            secret: token.clone(),
            expires_at: None,
        })
    }
}

fn validate_segment(value: &str) -> Result<(), CloudError> {
    if value.is_empty()
        || value.len() > 100
        || matches!(value, "." | "..")
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
    {
        return Err(invalid_repository());
    }
    Ok(())
}

fn public_text(value: Option<String>, token: &SecretString, max: usize) -> Option<String> {
    value.filter(|text| text.len() <= max && !text.contains(token.expose()))
}

fn api_status_error(status: StatusCode, create: bool) -> CloudError {
    let (code, message) = match status {
        StatusCode::UNAUTHORIZED => (
            ErrorCode::CloudAuthRequired,
            "Gitee 令牌无效、过期或已撤销，请重新添加令牌",
        ),
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => (
            ErrorCode::CloudRepoPermissionDenied,
            "Gitee 无法访问此账号或仓库，请检查访问权限",
        ),
        StatusCode::TOO_MANY_REQUESTS => {
            (ErrorCode::CloudRateLimited, "Gitee 请求已限流，请稍后重试")
        }
        _ if status.is_server_error() || status.is_redirection() => (
            ErrorCode::CloudNetworkError,
            "Gitee 服务暂时不可用或返回了重定向",
        ),
        _ if create => (
            ErrorCode::CloudRepoCreateFailed,
            "Gitee 创建仓库失败，请核对仓库名、权限和可见性",
        ),
        _ => (ErrorCode::CloudNetworkError, "Gitee 请求失败"),
    };
    CloudError::new(code, message).with_details(format!("HTTP {}", status.as_u16()))
}

fn bad_base() -> CloudError {
    CloudError::new(
        ErrorCode::CloudProviderNotConfigured,
        "Gitee API 地址无法使用",
    )
}

fn invalid_repository() -> CloudError {
    CloudError::new(ErrorCode::InvalidArgument, "Gitee 仓库标识无效或与请求不符")
}

fn invalid_response() -> CloudError {
    CloudError::new(ErrorCode::CloudNetworkError, "Gitee 返回的数据不符合预期")
}

fn network_error() -> CloudError {
    CloudError::new(
        ErrorCode::CloudNetworkError,
        "无法连接 Gitee，请检查网络后重试",
    )
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::thread;

    use crate::cloud::account_service::AccountService;
    use crate::cloud::credential_service::CredentialService;
    use crate::cloud::model::{AccountStatus, CloudAccount};
    use crate::cloud::provider::{ProviderHandle, ProviderRegistry};
    use crate::cloud::store::CloudStore;
    use crate::cloud::vault::{MemoryVault, SecretVault};

    use super::*;

    const TEST_TOKEN: &str = "qn-test-gitee-authorization";

    fn serve_once(
        status: &str,
        body: serde_json::Value,
    ) -> (GiteeProvider, thread::JoinHandle<(String, String)>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/api/v5/", listener.local_addr().unwrap());
        let status = status.to_string();
        let peer = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut request = String::new();
            loop {
                let mut line = String::new();
                assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
                request.push_str(&line);
            }
            let length = request
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().unwrap())
                })
                .unwrap_or(0);
            let mut data = vec![0; length];
            reader.read_exact(&mut data).unwrap();
            let body = body.to_string();
            write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            (request, String::from_utf8(data).unwrap())
        });
        (GiteeProvider::with_base(&base).unwrap(), peer)
    }

    #[test]
    fn gitee_pat_auth_uses_bearer_and_excludes_secrets_from_returned_metadata() {
        let (provider, server) = serve_once(
            "200 OK",
            json!({ "id": 15, "login": "alpha", "name": TEST_TOKEN }),
        );
        let token = SecretString::new(TEST_TOKEN);
        let profile = tauri::async_runtime::block_on(provider.profile(&token)).unwrap();
        assert_eq!(profile.provider_user_id, "15");
        assert_eq!(profile.login, "alpha");
        assert_eq!(profile.display_name, None);
        let (request, _) = server.join().unwrap();
        assert!(request.starts_with("GET /api/v5/user HTTP/1.1"));
        assert!(request
            .lines()
            .any(|line| line == format!("authorization: Bearer {TEST_TOKEN}")));
        assert!(!request.lines().next().unwrap().contains(TEST_TOKEN));
    }

    #[test]
    fn gitee_create_defaults_to_private_and_keeps_git_url_on_provider_origin() {
        let (provider, server) = serve_once(
            "201 Created",
            json!({
                "id": 27, "full_name": "alpha/notes", "private": true,
                "clone_url": "https://untrusted.invalid/notes.git",
                "default_branch": "main", "permission": {"admin": true, "push": true, "pull": true}
            }),
        );
        let token = SecretString::new(TEST_TOKEN);
        let request = CreateCloudRepositoryRequest {
            owner_type: "user".to_string(),
            organization: None,
            name: "notes".to_string(),
            description: None,
            private: None,
            default_branch: None,
        };
        let info = tauri::async_runtime::block_on(provider.create(&token, &request)).unwrap();
        assert_eq!(info.provider_repo_id, "27");
        assert_eq!(info.writable(), Some(true));
        let clone_url = Url::parse(&info.clone_url_https).unwrap();
        assert_eq!(clone_url.origin(), provider.api_base.origin());
        assert_eq!(clone_url.path(), "/alpha/notes.git");
        let (request, body) = server.join().unwrap();
        assert!(request.starts_with("POST /api/v5/user/repos HTTP/1.1"));
        let payload: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(payload["private"], true);
        assert_eq!(payload["auto_init"], false);
        assert!(!body.contains(TEST_TOKEN));
    }

    #[test]
    fn gitee_classifies_expired_pat_without_including_api_error_body() {
        let (provider, server) = serve_once("401 Unauthorized", json!({ "message": TEST_TOKEN }));
        let error =
            tauri::async_runtime::block_on(provider.profile(&SecretString::new(TEST_TOKEN)))
                .unwrap_err();
        assert_eq!(error.code, ErrorCode::CloudAuthRequired);
        assert!(!format!("{error:?}").contains(TEST_TOKEN));
        server.join().unwrap();
    }

    #[test]
    fn gitee_separates_production_and_mock_credentials_and_rejects_ambiguous_paths() {
        assert!(
            GiteeProvider::with_base("http://127.0.0.1:8090@somehost.invalid/api/v5/").is_err()
        );
        assert!(GiteeProvider::with_base("http://127.0.0.1:8090/api/v5/?a=1").is_err());
        let mock = GiteeProvider::with_base("http://127.0.0.1:8090/api/v5/").unwrap();
        assert!(mock
            .validate_token(&SecretString::new("unprefixed-token"))
            .is_err());
        let production = GiteeProvider::with_base(API_BASE).unwrap();
        assert!(production
            .validate_token(&SecretString::new(TEST_TOKEN))
            .is_err());
        assert!(production.urls("alpha/../other").is_err());
        assert!(production.urls("alpha/test?param=value").is_err());
    }

    #[test]
    fn gitee_renews_only_the_matching_pat_identity_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let store = CloudStore::new(directory.path()).unwrap();
        let vault = Arc::new(MemoryVault::default());
        let add = |id, login, pat| {
            let (provider, server) = serve_once("200 OK", json!({ "id": id, "login": login }));
            let provider = Arc::new(provider);
            let mut registry = ProviderRegistry::default();
            registry.register(
                ProviderId::Gitee,
                ProviderHandle {
                    account: provider.clone(),
                    repository: provider.clone(),
                    git: provider.clone(),
                    capabilities: provider.capabilities(),
                },
            );
            let service = AccountService::new(store.clone(), vault.clone(), registry).unwrap();
            let account =
                tauri::async_runtime::block_on(service.add_gitee_account(SecretString::new(pat)))
                    .unwrap();
            server.join().unwrap();
            (service, account)
        };
        let (_, alpha) = add(12, "alpha", TEST_TOKEN);
        let (_, beta) = add(73, "beta", "qn-test-gitee-beta-001");
        let (service, renewed) = add(12, "alpha-renamed", "qn-test-gitee-rotated-001");
        assert_eq!(alpha.id, renewed.id);
        assert_ne!(alpha.id, beta.id);
        let stale = service.find_account(&alpha.id).unwrap();
        let failure = service.observe_provider_result::<()>(
            &stale,
            &SecretString::new(TEST_TOKEN),
            Err(api_status_error(StatusCode::UNAUTHORIZED, false)),
        );
        assert_eq!(failure.unwrap_err().code, ErrorCode::CloudAuthRequired);
        assert_eq!(
            service.find_account(&alpha.id).unwrap().status,
            AccountStatus::Active
        );
        assert_eq!(
            vault
                .get(&format!("gitee:{}:access", alpha.id))
                .unwrap()
                .unwrap()
                .expose(),
            "qn-test-gitee-rotated-001"
        );
        let failure = service.observe_provider_result::<()>(
            &stale,
            &SecretString::new("qn-test-gitee-rotated-001"),
            Err(api_status_error(StatusCode::UNAUTHORIZED, false)),
        );
        assert_eq!(failure.unwrap_err().code, ErrorCode::CloudAuthRequired);
        assert_eq!(
            service.find_account(&alpha.id).unwrap().status,
            AccountStatus::NeedsReauth
        );
        assert_eq!(
            service.find_account(&beta.id).unwrap().status,
            AccountStatus::Active
        );
        let accounts =
            std::fs::read_to_string(directory.path().join("cloud/accounts.json")).unwrap();
        assert!(!accounts.contains("qn-test-gitee-"));
    }

    #[test]
    fn team_context_pins_repository_permissions_and_the_selected_credential() {
        for (reported_id, writable, allowed) in
            [(27, true, true), (28, true, false), (27, false, false)]
        {
            let directory = tempfile::tempdir().unwrap();
            let store = CloudStore::new(directory.path()).unwrap();
            let reference = "gitee:team-account:access";
            store
                .save_accounts(&[CloudAccount {
                    id: "team-account".into(),
                    provider: "gitee".into(),
                    provider_user_id: "15".into(),
                    login: "alpha".into(),
                    display_name: None,
                    avatar_url: None,
                    status: AccountStatus::Active,
                    created_at: String::new(),
                    last_used_at: None,
                    token_expires_at: None,
                    refresh_expires_at: None,
                    scopes: Vec::new(),
                    access_credential_ref: reference.into(),
                    refresh_credential_ref: "gitee:team-account:refresh".into(),
                }])
                .unwrap();
            let vault = Arc::new(MemoryVault::default());
            vault
                .set(reference, &SecretString::new(TEST_TOKEN))
                .unwrap();
            let (provider, server) = serve_once(
                "200 OK",
                json!({
                    "id": reported_id, "full_name": "alpha/notes", "private": true,
                    "default_branch": "main", "permission": {"admin": false, "push": writable, "pull": true}
                }),
            );
            let provider = Arc::new(provider);
            let mut registry = ProviderRegistry::default();
            registry.register(
                ProviderId::Gitee,
                ProviderHandle {
                    account: provider.clone(),
                    repository: provider.clone(),
                    git: provider.clone(),
                    capabilities: provider.capabilities(),
                },
            );
            let accounts = Arc::new(
                AccountService::new(store.clone(), vault.clone(), registry.clone()).unwrap(),
            );
            let credentials = CredentialService::new(store, accounts, registry);
            let result = tauri::async_runtime::block_on(credentials.resolve_gitee_team_context(
                "team-account",
                "alpha",
                "notes",
                Some("27"),
            ));
            let (request, _) = server.join().unwrap();
            assert!(request.starts_with("GET /api/v5/repos/alpha/notes HTTP/1.1"));
            assert!(request
                .lines()
                .any(|line| line == format!("authorization: Bearer {TEST_TOKEN}")));
            if allowed {
                let (login, repository, auth) = result.unwrap();
                assert_eq!(login, "alpha");
                assert_eq!(repository.provider_repo_id, "27");
                assert_eq!(auth.username, "alpha");
                credentials
                    .require_current_gitee_team_auth("team-account", &auth)
                    .unwrap();
                vault
                    .set(reference, &SecretString::new("qn-test-gitee-new-pat"))
                    .unwrap();
                assert_eq!(
                    credentials
                        .require_current_gitee_team_auth("team-account", &auth)
                        .unwrap_err()
                        .code,
                    ErrorCode::CloudAuthRequired
                );
            } else {
                assert_eq!(
                    result.unwrap_err().code,
                    ErrorCode::CloudRepoPermissionDenied
                );
            }
        }
    }
}

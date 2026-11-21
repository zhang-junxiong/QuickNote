use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;

use crate::domain::error::ErrorCode;

use super::github::{GitHubClient, GitHubRepo};
use super::model::{
    CloudAccount, CloudOrganizationDto, CreateCloudRepositoryRequest, RepositoryInfo, TokenSet,
};
use super::provider::{
    AccountProvider, AuthChallenge, CloudError, GitCredential, GitCredentialProvider, LoginOutcome,
    ProviderCapabilities, ProviderId, ProviderProfile, RepositoryPage, RepositoryProvider,
};
use super::vault::SecretString;

pub struct GitHubProvider {
    client: Arc<GitHubClient>,
}

impl GitHubProvider {
    pub fn new(client: Arc<GitHubClient>) -> Self {
        Self { client }
    }

    fn client(&self) -> &GitHubClient {
        &self.client
    }

    pub fn capabilities() -> ProviderCapabilities {
        ProviderCapabilities {
            device_flow: true,
            oauth_broker: false,
            refresh_token: true,
            create_personal_repo: true,
            create_org_repo: true,
            git_https_token: true,
        }
    }
}

#[async_trait]
impl AccountProvider for GitHubProvider {
    fn id(&self) -> ProviderId {
        ProviderId::GitHub
    }

    fn capabilities(&self) -> ProviderCapabilities {
        Self::capabilities()
    }

    async fn begin_login(&self) -> Result<AuthChallenge, CloudError> {
        let response = self.client().start_device_flow().await?;
        Ok(AuthChallenge::DeviceCode {
            device_code: SecretString::new(response.device_code),
            user_code: response.user_code,
            verification_uri: response.verification_uri,
            expires_in: response.expires_in,
            interval: response.interval,
        })
    }

    async fn poll_login(
        &self,
        device_code: &SecretString,
        interval: u64,
    ) -> Result<LoginOutcome, CloudError> {
        let response = self.client().poll_device_flow(device_code.expose()).await?;
        if let Some(access_token) = response.access_token {
            return Ok(LoginOutcome::Authorized {
                tokens: TokenSet {
                    access_token,
                    refresh_token: response.refresh_token,
                    expires_at: response.expires_in.map(super::model::add_seconds),
                    refresh_expires_at: response
                        .refresh_token_expires_in
                        .map(super::model::add_seconds),
                    scope: response.scope,
                },
            });
        }
        match response.error.as_deref().unwrap_or_default() {
            "authorization_pending" => Ok(LoginOutcome::Pending {
                interval: Some(interval),
                message: Some("等待用户在 GitHub 完成授权".to_string()),
            }),
            "slow_down" => Ok(LoginOutcome::SlowDown {
                interval: response.interval.unwrap_or(interval + 5).max(5),
            }),
            "expired_token" => Ok(LoginOutcome::Expired),
            "access_denied" => Ok(LoginOutcome::Denied),
            "device_flow_disabled" => Err(CloudError::new(
                ErrorCode::CloudUnsupported,
                "GitHub App 未启用 Device Flow",
            )),
            "incorrect_client_credentials" | "incorrect_device_code" => Err(CloudError::new(
                ErrorCode::CloudProviderNotConfigured,
                "GitHub App 配置或授权码无效",
            )),
            other => Err(CloudError::new(
                ErrorCode::CloudAuthRequired,
                if other.is_empty() {
                    response
                        .error_description
                        .unwrap_or_else(|| "GitHub 授权失败".to_string())
                } else {
                    other.to_string()
                },
            )),
        }
    }

    async fn refresh(&self, refresh_token: &SecretString) -> Result<TokenSet, CloudError> {
        let response = self.client().refresh(refresh_token.expose()).await?;
        if let Some(error) = response.error {
            return Err(CloudError::new(
                ErrorCode::CloudAuthRequired,
                "GitHub 登录已失效，请重新授权",
            )
            .with_details(format!("Refresh Token 错误：{error}")));
        }
        let access_token = response.access_token.ok_or_else(|| {
            CloudError::new(
                ErrorCode::CloudAuthRequired,
                "GitHub 刷新未返回 Access Token",
            )
        })?;
        Ok(TokenSet {
            access_token,
            refresh_token: response.refresh_token,
            expires_at: response.expires_in.map(super::model::add_seconds),
            refresh_expires_at: response
                .refresh_token_expires_in
                .map(super::model::add_seconds),
            scope: response.scope,
        })
    }

    async fn profile(&self, access_token: &SecretString) -> Result<ProviderProfile, CloudError> {
        let user = self.client().get_user(access_token.expose()).await?;
        Ok(ProviderProfile {
            provider_user_id: user.id.to_string(),
            login: user.login,
            display_name: user.name,
            avatar_url: user.avatar_url,
            scopes: Vec::new(),
        })
    }
}

#[async_trait]
impl RepositoryProvider for GitHubProvider {
    async fn list(
        &self,
        access_token: &SecretString,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<RepositoryPage, CloudError> {
        let client = self.client();
        let mut warnings = Vec::new();
        let mut repos: HashMap<String, GitHubRepo> = HashMap::new();
        match client.list_installations(access_token.expose()).await {
            Ok(installations) => {
                if installations.is_empty() {
                    warnings.push(
                        "尚未安装 GitHub App；私有仓库不可见，请先安装并选择仓库".to_string(),
                    );
                }
                for installation in installations {
                    match client
                        .list_installation_repositories(access_token.expose(), installation.id)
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
        match client.list_user_repositories(access_token.expose()).await {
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
        Ok(RepositoryPage {
            items: page_items,
            total: Some(total),
            has_more: end < items.len(),
            warnings,
        })
    }

    async fn organizations(
        &self,
        access_token: &SecretString,
    ) -> Result<Vec<CloudOrganizationDto>, CloudError> {
        let client = self.client();
        let mut organizations = client
            .list_user_organizations(access_token.expose())
            .await?;
        if let Ok(installations) = client.list_installations(access_token.expose()).await {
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

    async fn get(
        &self,
        access_token: &SecretString,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, CloudError> {
        let info = self
            .client()
            .get_repository(access_token.expose(), owner, repo)
            .await?;
        Ok(info)
    }

    async fn create(
        &self,
        access_token: &SecretString,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError> {
        validate_repo_name(&request.name).map_err(|error| {
            CloudError::from(crate::domain::error::AppError::invalid_argument(error))
        })?;
        let private = request.private.unwrap_or(true);
        if let Some(branch) = request.default_branch.as_deref() {
            crate::git::sync::validate_branch(branch)?;
        }
        let info = if request.owner_type.eq_ignore_ascii_case("organization") {
            let org = request
                .organization
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| CloudError::new(ErrorCode::InvalidArgument, "请选择组织"))?;
            self.client()
                .create_org_repository(
                    access_token.expose(),
                    org,
                    request.name.trim(),
                    request.description.as_deref(),
                    private,
                )
                .await?
        } else {
            self.client()
                .create_user_repository(
                    access_token.expose(),
                    request.name.trim(),
                    request.description.as_deref(),
                    private,
                )
                .await?
        };
        let detail = self
            .client()
            .get_repository(access_token.expose(), &info.owner, &info.name)
            .await
            .unwrap_or(info);
        Ok(detail)
    }
}

pub struct GitHubGitCredentialProvider;

impl GitCredentialProvider for GitHubGitCredentialProvider {
    fn credential(
        &self,
        _account: &CloudAccount,
        _repository: &RepositoryInfo,
        access_token: &SecretString,
    ) -> Result<GitCredential, CloudError> {
        Ok(GitCredential {
            username: "x-access-token".to_string(),
            secret: access_token.clone(),
            expires_at: None,
        })
    }
}

pub(crate) fn validate_repo_name(name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 100 {
        return Err("仓库名称长度必须为 1–100 个字符".to_string());
    }
    if !name
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "-_.".contains(character))
    {
        return Err("仓库名称只能包含字母、数字、-、_ 和 .".to_string());
    }
    Ok(())
}

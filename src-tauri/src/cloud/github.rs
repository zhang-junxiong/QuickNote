use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::domain::error::{AppError, ErrorCode};
use crate::security::redact::redact;

use super::model::{RepositoryInfo, RepositoryPermissions};

pub const GITHUB_API_VERSION: &str = "2026-03-10";
pub const GITHUB_USER_AGENT: &str = "QuickNote/0.1 (Windows)";
const DEFAULT_APP_SLUG: &str = "quicknote-test";

#[derive(Debug, Clone)]
pub struct GitHubConfig {
    pub client_id: String,
    pub app_slug: String,
    pub api_base: String,
    pub web_base: String,
}

impl GitHubConfig {
    pub fn from_env() -> Result<Self, AppError> {
        let client_id = std::env::var("GITHUB_APP_CLIENT_ID")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| option_env!("GITHUB_APP_CLIENT_ID").map(|value| value.to_string()))
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::CloudProviderNotConfigured,
                    "未配置 GitHub App Client ID；请设置环境变量 GITHUB_APP_CLIENT_ID 后重启 QuickNote",
                )
            })?;
        let app_slug = std::env::var("GITHUB_APP_SLUG")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| option_env!("GITHUB_APP_SLUG").map(|value| value.to_string()))
            .unwrap_or_else(|| DEFAULT_APP_SLUG.to_string());
        let (api_base, web_base) = if cfg!(debug_assertions) {
            match (
                std::env::var_os("QUICKNOTE_GITHUB_API_BASE"),
                std::env::var_os("QUICKNOTE_GITHUB_WEB_BASE"),
            ) {
                (None, None) => (
                    "https://api.github.com".to_string(),
                    "https://github.com".to_string(),
                ),
                (Some(api), Some(web)) => {
                    let api = api
                        .to_str()
                        .and_then(normalized_test_base)
                        .ok_or_else(invalid_mock_base)?;
                    let web = web
                        .to_str()
                        .and_then(normalized_test_base)
                        .ok_or_else(invalid_mock_base)?;
                    (api, web)
                }
                _ => return Err(invalid_mock_base()),
            }
        } else {
            (
                "https://api.github.com".to_string(),
                "https://github.com".to_string(),
            )
        };
        Ok(Self {
            client_id,
            app_slug,
            api_base,
            web_base,
        })
    }

    pub fn install_url(&self) -> String {
        format!(
            "https://github.com/apps/{}/installations/new",
            self.app_slug
        )
    }
}

fn normalized_test_base(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    let loopback = match url.host()? {
        url::Host::Ipv4(ip) => ip.is_loopback(),
        url::Host::Ipv6(ip) => ip.is_loopback(),
        url::Host::Domain(host) => host == "localhost",
    };
    (loopback
        && url.scheme() == "http"
        && url.port().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| url.as_str().trim_end_matches('/').to_string())
}

fn invalid_mock_base() -> AppError {
    AppError::new(
        ErrorCode::CloudProviderNotConfigured,
        "GitHub API 和授权测试地址必须同时配置为带端口的本机 HTTP 地址",
    )
}

#[derive(Debug, Deserialize)]
pub struct DeviceCodeResponse {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Deserialize, Default)]
pub struct DevicePollResponse {
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    pub refresh_token_expires_in: Option<u64>,
    pub scope: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
    pub interval: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubUser {
    pub id: u64,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubInstallation {
    pub id: u64,
    pub account: GitHubInstallationAccount,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubInstallationAccount {
    pub login: String,
    #[serde(rename = "type")]
    pub account_type: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct InstallationsResponse {
    #[serde(default)]
    installations: Vec<GitHubInstallation>,
}

#[derive(Debug, Deserialize)]
struct InstallationReposResponse {
    #[serde(default)]
    repositories: Vec<GitHubRepo>,
}

#[derive(Debug, Deserialize)]
struct UserOrgsResponseItem {
    login: String,
    description: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubRepo {
    pub id: u64,
    pub name: String,
    pub full_name: String,
    pub description: Option<String>,
    pub private: bool,
    pub visibility: Option<String>,
    pub default_branch: String,
    pub clone_url: String,
    pub html_url: String,
    pub owner: GitHubRepoOwner,
    pub permissions: Option<GitHubRepoPermissions>,
    #[serde(default)]
    pub size: u64,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubRepoOwner {
    pub login: String,
    #[serde(rename = "type")]
    pub owner_type: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubRepoPermissions {
    #[serde(default)]
    pub admin: bool,
    #[serde(default)]
    pub push: bool,
    #[serde(default)]
    pub pull: bool,
}

#[derive(Debug, Deserialize)]
struct GitHubErrorBody {
    message: Option<String>,
}

pub struct GitHubClient {
    http: reqwest::Client,
    config: GitHubConfig,
}

impl GitHubClient {
    pub fn new(config: GitHubConfig) -> Result<Self, AppError> {
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(GITHUB_USER_AGENT);
        if normalized_test_base(&config.api_base).is_some()
            && normalized_test_base(&config.web_base).is_some()
        {
            builder = builder
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none());
        }
        let http = builder.build().map_err(|error| {
            AppError::internal("初始化 GitHub HTTP 客户端失败").with_details(error.to_string())
        })?;
        Ok(Self { http, config })
    }

    pub fn config(&self) -> &GitHubConfig {
        &self.config
    }

    pub async fn start_device_flow(&self) -> Result<DeviceCodeResponse, AppError> {
        let response = self
            .http
            .post(format!("{}/login/device/code", self.config.web_base))
            .header("Accept", "application/json")
            .form(&[
                ("client_id", self.config.client_id.as_str()),
                ("scope", "offline_access"),
            ])
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let text = response.text().await.map_err(network_error)?;
        if !status.is_success() {
            return Err(http_error("GitHub Device Flow 启动失败", status, &text));
        }
        serde_json::from_str::<DeviceCodeResponse>(&text).map_err(|error| {
            AppError::internal("GitHub Device Flow 响应无效").with_details(error.to_string())
        })
    }

    pub async fn poll_device_flow(
        &self,
        device_code: &str,
    ) -> Result<DevicePollResponse, AppError> {
        let response = self
            .http
            .post(format!("{}/login/oauth/access_token", self.config.web_base))
            .header("Accept", "application/json")
            .form(&[
                ("client_id", self.config.client_id.as_str()),
                ("device_code", device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ])
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let text = response.text().await.map_err(network_error)?;
        if !status.is_success() {
            return Err(http_error("GitHub Device Flow 轮询失败", status, &text));
        }
        serde_json::from_str::<DevicePollResponse>(&text).map_err(|error| {
            AppError::internal("GitHub Device Flow 轮询响应无效").with_details(error.to_string())
        })
    }

    pub async fn refresh(&self, refresh_token: &str) -> Result<DevicePollResponse, AppError> {
        let response = self
            .http
            .post(format!("{}/login/oauth/access_token", self.config.web_base))
            .header("Accept", "application/json")
            .form(&[
                ("client_id", self.config.client_id.as_str()),
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token),
            ])
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let text = response.text().await.map_err(network_error)?;
        if !status.is_success() {
            return Err(http_error("GitHub Token 刷新失败", status, &text));
        }
        serde_json::from_str::<DevicePollResponse>(&text).map_err(|error| {
            AppError::internal("GitHub Token 刷新响应无效").with_details(error.to_string())
        })
    }

    pub async fn get_user(&self, access_token: &str) -> Result<GitHubUser, AppError> {
        self.get_json("/user", access_token).await
    }

    pub async fn list_installations(
        &self,
        access_token: &str,
    ) -> Result<Vec<GitHubInstallation>, AppError> {
        let mut installations = Vec::new();
        for page in 1..=10 {
            let path = format!("/user/installations?per_page=100&page={page}");
            let response: InstallationsResponse = self.get_json(&path, access_token).await?;
            let count = response.installations.len();
            installations.extend(response.installations);
            if count < 100 {
                break;
            }
        }
        Ok(installations)
    }

    pub async fn list_installation_repositories(
        &self,
        access_token: &str,
        installation_id: u64,
    ) -> Result<Vec<GitHubRepo>, AppError> {
        let mut repositories = Vec::new();
        for page in 1..=10 {
            let path = format!(
                "/user/installations/{installation_id}/repositories?per_page=100&page={page}"
            );
            let response: InstallationReposResponse = self.get_json(&path, access_token).await?;
            let count = response.repositories.len();
            repositories.extend(response.repositories);
            if count < 100 {
                break;
            }
        }
        Ok(repositories)
    }

    pub async fn list_user_repositories(
        &self,
        access_token: &str,
    ) -> Result<Vec<GitHubRepo>, AppError> {
        let mut repositories = Vec::new();
        for page in 1..=10 {
            let path = format!(
                "/user/repos?per_page=100&page={page}&affiliation=owner,collaborator,organization_member&sort=updated"
            );
            let response: Vec<GitHubRepo> = self.get_json(&path, access_token).await?;
            let count = response.len();
            repositories.extend(response);
            if count < 100 {
                break;
            }
        }
        Ok(repositories)
    }

    pub async fn list_user_organizations(
        &self,
        access_token: &str,
    ) -> Result<Vec<super::model::CloudOrganizationDto>, AppError> {
        let mut organizations = Vec::new();
        for page in 1..=10 {
            let path = format!("/user/orgs?per_page=100&page={page}");
            let response: Vec<UserOrgsResponseItem> = self.get_json(&path, access_token).await?;
            let count = response.len();
            organizations.extend(response.into_iter().map(|item| {
                super::model::CloudOrganizationDto {
                    login: item.login,
                    name: item.description,
                    avatar_url: item.avatar_url,
                }
            }));
            if count < 100 {
                break;
            }
        }
        Ok(organizations)
    }

    pub async fn get_repository(
        &self,
        access_token: &str,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, AppError> {
        let path = format!("/repos/{owner}/{repo}");
        let response: GitHubRepo = self.get_json(&path, access_token).await?;
        Ok(repo_to_info(response))
    }

    pub async fn create_user_repository(
        &self,
        access_token: &str,
        name: &str,
        description: Option<&str>,
        private: bool,
    ) -> Result<RepositoryInfo, AppError> {
        let body = json!({
            "name": name,
            "description": description,
            "private": private,
            "auto_init": false,
        });
        let response: GitHubRepo = self
            .post_json(
                "/user/repos",
                access_token,
                &body,
                "创建 GitHub 私有仓库失败",
            )
            .await?;
        Ok(repo_to_info(response))
    }

    pub async fn create_org_repository(
        &self,
        access_token: &str,
        org: &str,
        name: &str,
        description: Option<&str>,
        private: bool,
    ) -> Result<RepositoryInfo, AppError> {
        let body = json!({
            "name": name,
            "description": description,
            "private": private,
            "auto_init": false,
        });
        let path = format!("/orgs/{org}/repos");
        let response: GitHubRepo = self
            .post_json(&path, access_token, &body, "创建组织私有仓库失败")
            .await?;
        Ok(repo_to_info(response))
    }

    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        access_token: &str,
    ) -> Result<T, AppError> {
        let response = self
            .http
            .get(format!("{}{}", self.config.api_base, path))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", GITHUB_API_VERSION)
            .bearer_auth(access_token)
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let text = response.text().await.map_err(network_error)?;
        if !status.is_success() {
            return Err(http_error("GitHub API 请求失败", status, &text));
        }
        serde_json::from_str::<T>(&text).map_err(|error| {
            AppError::internal("GitHub API 响应解析失败").with_details(error.to_string())
        })
    }

    async fn post_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        access_token: &str,
        body: &serde_json::Value,
        message: &str,
    ) -> Result<T, AppError> {
        let response = self
            .http
            .post(format!("{}{}", self.config.api_base, path))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", GITHUB_API_VERSION)
            .bearer_auth(access_token)
            .json(body)
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let text = response.text().await.map_err(network_error)?;
        if !status.is_success() {
            return Err(http_error(message, status, &text));
        }
        serde_json::from_str::<T>(&text).map_err(|error| {
            AppError::internal("GitHub API 响应解析失败").with_details(error.to_string())
        })
    }
}

pub fn repo_to_info(repo: GitHubRepo) -> RepositoryInfo {
    let owner_type = repo
        .owner
        .owner_type
        .unwrap_or_else(|| "User".to_string())
        .to_lowercase();
    let visibility = repo
        .visibility
        .unwrap_or_else(|| if repo.private { "private" } else { "public" }.to_string());
    RepositoryInfo {
        provider: "github".to_string(),
        provider_repo_id: repo.id.to_string(),
        owner: repo.owner.login.clone(),
        name: repo.name.clone(),
        full_name: repo.full_name,
        description: repo.description,
        clone_url_https: repo.clone_url,
        html_url: repo.html_url,
        private: repo.private,
        visibility,
        default_branch: repo.default_branch,
        owner_type,
        permissions: repo.permissions.map(|permissions| RepositoryPermissions {
            admin: permissions.admin,
            push: permissions.push,
            pull: permissions.pull,
        }),
        is_empty: Some(repo.size == 0),
        updated_at: repo.updated_at,
    }
}

fn network_error(error: reqwest::Error) -> AppError {
    AppError::new(ErrorCode::CloudNetworkError, "连接 GitHub 失败")
        .with_details(redact(&error.to_string()))
}

fn http_error(message: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    let parsed = serde_json::from_str::<GitHubErrorBody>(body).ok();
    let detail = parsed
        .and_then(|value| value.message)
        .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
    let code = match status.as_u16() {
        401 => ErrorCode::CloudAuthRequired,
        403 => {
            if detail.to_lowercase().contains("rate limit") {
                ErrorCode::CloudRateLimited
            } else {
                ErrorCode::CloudRepoPermissionDenied
            }
        }
        404 => ErrorCode::CloudRepoPermissionDenied,
        422 => ErrorCode::CloudRepoCreateFailed,
        429 => ErrorCode::CloudRateLimited,
        _ => ErrorCode::CloudNetworkError,
    };
    AppError::new(code, message).with_details(redact(&format!(
        "HTTP {}：{}",
        status.as_u16(),
        detail
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_endpoint_requires_an_actual_loopback_origin() {
        assert_eq!(
            normalized_test_base("http://127.0.0.1:18921/").as_deref(),
            Some("http://127.0.0.1:18921")
        );
        for invalid in [
            "http://127.0.0.1:18921@outside.invalid/",
            "http://user@127.0.0.1:18921/",
            "http://127.0.0.1:18921/api",
            "http://127.0.0.1:18921/?query=value",
            "http://127.0.0.1:18921/#fragment",
            "http://127.0.0.1/",
            "https://127.0.0.1:18921/",
        ] {
            assert!(
                normalized_test_base(invalid).is_none(),
                "accepted {invalid}"
            );
        }
    }

    #[test]
    fn maps_repo_permissions_and_visibility() {
        let repo = GitHubRepo {
            id: 1,
            name: "notes".to_string(),
            full_name: "octocat/notes".to_string(),
            description: None,
            private: true,
            visibility: None,
            default_branch: "main".to_string(),
            clone_url: "https://github.com/octocat/notes.git".to_string(),
            html_url: "https://github.com/octocat/notes".to_string(),
            owner: GitHubRepoOwner {
                login: "octocat".to_string(),
                owner_type: Some("User".to_string()),
            },
            permissions: Some(GitHubRepoPermissions {
                admin: false,
                push: true,
                pull: true,
            }),
            size: 0,
            updated_at: None,
        };
        let info = repo_to_info(repo);
        assert_eq!(info.provider, "github");
        assert_eq!(info.full_name, "octocat/notes");
        assert!(info.private);
        assert_eq!(info.visibility, "private");
        assert_eq!(info.owner_type, "user");
        assert_eq!(info.is_empty, Some(true));
        assert!(info.permissions.expect("权限").push);
    }

    #[test]
    fn maps_error_status_to_product_codes() {
        assert_eq!(
            http_error("x", reqwest::StatusCode::UNAUTHORIZED, "{}").code,
            ErrorCode::CloudAuthRequired
        );
        assert_eq!(
            http_error("x", reqwest::StatusCode::UNPROCESSABLE_ENTITY, "{}").code,
            ErrorCode::CloudRepoCreateFailed
        );
        assert_eq!(
            http_error("x", reqwest::StatusCode::TOO_MANY_REQUESTS, "{}").code,
            ErrorCode::CloudRateLimited
        );
    }

    #[test]
    fn install_url_uses_app_slug() {
        let config = GitHubConfig {
            client_id: "client".to_string(),
            app_slug: "quicknote-test".to_string(),
            api_base: "https://api.github.com".to_string(),
            web_base: "https://github.com".to_string(),
        };
        assert_eq!(
            config.install_url(),
            "https://github.com/apps/quicknote-test/installations/new"
        );
    }
}

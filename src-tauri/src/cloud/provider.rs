use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;
use serde::Serialize;

use crate::domain::error::{AppError, ErrorCode};

use super::model::{
    CloudAccount, CloudOrganizationDto, CreateCloudRepositoryRequest, RepositoryInfo, TokenSet,
};
use super::vault::SecretString;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProviderId {
    GitHub,
    Gitee,
}

impl ProviderId {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProviderId::GitHub => "github",
            ProviderId::Gitee => "gitee",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "github" => Some(ProviderId::GitHub),
            "gitee" => Some(ProviderId::Gitee),
            _ => None,
        }
    }
}

impl std::fmt::Display for ProviderId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub device_flow: bool,
    pub oauth_broker: bool,
    pub refresh_token: bool,
    pub create_personal_repo: bool,
    pub create_org_repo: bool,
    pub git_https_token: bool,
}

#[derive(Debug, Clone)]
pub struct CloudError {
    pub code: ErrorCode,
    pub message: String,
    pub details: Option<String>,
}

impl CloudError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::CloudUnsupported, message)
    }

    pub fn with_details(mut self, details: impl Into<String>) -> Self {
        self.details = Some(details.into());
        self
    }
}

impl From<AppError> for CloudError {
    fn from(error: AppError) -> Self {
        Self {
            code: error.code,
            message: error.message,
            details: error.details,
        }
    }
}

impl From<CloudError> for AppError {
    fn from(error: CloudError) -> Self {
        let mut result = AppError::new(error.code, error.message);
        if let Some(details) = error.details {
            result = result.with_details(details);
        }
        result
    }
}

#[derive(Debug, Clone)]
pub struct ProviderProfile {
    pub provider_user_id: String,
    pub login: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub scopes: Vec<String>,
}

#[allow(dead_code)]
pub enum AuthChallenge {
    DeviceCode {
        device_code: SecretString,
        user_code: String,
        verification_uri: String,
        expires_in: u64,
        interval: u64,
    },
    Redirect {
        url: String,
        state: String,
    },
    BrokerTicket {
        url: String,
        state: String,
    },
}

pub enum LoginOutcome {
    Pending {
        interval: Option<u64>,
        message: Option<String>,
    },
    SlowDown {
        interval: u64,
    },
    Authorized {
        tokens: TokenSet,
    },
    Expired,
    Denied,
}

#[derive(Debug, Clone)]
pub struct RepositoryPage {
    pub items: Vec<RepositoryInfo>,
    pub total: Option<u32>,
    pub has_more: bool,
    pub warnings: Vec<String>,
}

pub struct GitCredential {
    pub username: String,
    pub secret: SecretString,
    #[allow(dead_code)]
    pub expires_at: Option<String>,
}

#[async_trait]
pub trait AccountProvider: Send + Sync {
    fn id(&self) -> ProviderId;
    fn capabilities(&self) -> ProviderCapabilities;
    async fn begin_login(&self) -> Result<AuthChallenge, CloudError>;
    async fn poll_login(
        &self,
        device_code: &SecretString,
        interval: u64,
    ) -> Result<LoginOutcome, CloudError>;
    async fn refresh(&self, refresh_token: &SecretString) -> Result<TokenSet, CloudError>;
    async fn profile(&self, access_token: &SecretString) -> Result<ProviderProfile, CloudError>;
}

#[async_trait]
pub trait RepositoryProvider: Send + Sync {
    async fn list(
        &self,
        access_token: &SecretString,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<RepositoryPage, CloudError>;

    async fn organizations(
        &self,
        access_token: &SecretString,
    ) -> Result<Vec<CloudOrganizationDto>, CloudError>;

    async fn get(
        &self,
        access_token: &SecretString,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, CloudError>;

    async fn create(
        &self,
        access_token: &SecretString,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError>;
}

pub trait GitCredentialProvider: Send + Sync {
    fn credential(
        &self,
        account: &CloudAccount,
        repository: &RepositoryInfo,
        access_token: &SecretString,
    ) -> Result<GitCredential, CloudError>;
}

#[derive(Clone)]
pub struct ProviderHandle {
    pub account: Arc<dyn AccountProvider>,
    pub repository: Arc<dyn RepositoryProvider>,
    pub git: Arc<dyn GitCredentialProvider>,
    pub capabilities: ProviderCapabilities,
}

#[derive(Default, Clone)]
pub struct ProviderRegistry {
    providers: HashMap<ProviderId, ProviderHandle>,
}

impl ProviderRegistry {
    pub fn register(&mut self, id: ProviderId, handle: ProviderHandle) {
        debug_assert_eq!(handle.account.id(), id);
        self.providers.insert(id, handle);
    }

    pub fn get(&self, id: ProviderId) -> Result<ProviderHandle, CloudError> {
        self.providers.get(&id).cloned().ok_or_else(|| {
            CloudError::unsupported(format!("Provider {} 尚未注册或初始化失败", id.as_str()))
        })
    }

    #[allow(dead_code)]
    pub fn contains(&self, id: ProviderId) -> bool {
        self.providers.contains_key(&id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct StubAccount;

    #[async_trait]
    impl AccountProvider for StubAccount {
        fn id(&self) -> ProviderId {
            ProviderId::GitHub
        }

        fn capabilities(&self) -> ProviderCapabilities {
            ProviderCapabilities {
                device_flow: true,
                oauth_broker: false,
                refresh_token: true,
                create_personal_repo: true,
                create_org_repo: false,
                git_https_token: true,
            }
        }

        async fn begin_login(&self) -> Result<AuthChallenge, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn poll_login(
            &self,
            _device_code: &SecretString,
            _interval: u64,
        ) -> Result<LoginOutcome, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn refresh(&self, _refresh_token: &SecretString) -> Result<TokenSet, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn profile(
            &self,
            _access_token: &SecretString,
        ) -> Result<ProviderProfile, CloudError> {
            Err(CloudError::unsupported("stub"))
        }
    }

    struct StubRepository;

    #[async_trait]
    impl RepositoryProvider for StubRepository {
        async fn list(
            &self,
            _access_token: &SecretString,
            _page: u32,
            _per_page: u32,
            _search: Option<&str>,
        ) -> Result<RepositoryPage, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn organizations(
            &self,
            _access_token: &SecretString,
        ) -> Result<Vec<CloudOrganizationDto>, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn get(
            &self,
            _access_token: &SecretString,
            _owner: &str,
            _repo: &str,
        ) -> Result<RepositoryInfo, CloudError> {
            Err(CloudError::unsupported("stub"))
        }

        async fn create(
            &self,
            _access_token: &SecretString,
            _request: &CreateCloudRepositoryRequest,
        ) -> Result<RepositoryInfo, CloudError> {
            Err(CloudError::unsupported("stub"))
        }
    }

    struct StubGit;

    impl GitCredentialProvider for StubGit {
        fn credential(
            &self,
            _account: &CloudAccount,
            _repository: &RepositoryInfo,
            _access_token: &SecretString,
        ) -> Result<GitCredential, CloudError> {
            Err(CloudError::unsupported("stub"))
        }
    }

    #[test]
    fn registers_and_finds_provider() {
        let mut registry = ProviderRegistry::default();
        registry.register(
            ProviderId::GitHub,
            ProviderHandle {
                account: Arc::new(StubAccount),
                repository: Arc::new(StubRepository),
                git: Arc::new(StubGit),
                capabilities: StubAccount.capabilities(),
            },
        );
        assert!(registry.contains(ProviderId::GitHub));
        assert!(
            registry
                .get(ProviderId::GitHub)
                .expect("GitHub")
                .capabilities
                .device_flow
        );
    }

    #[test]
    fn unregistered_provider_returns_explicit_error() {
        let registry = ProviderRegistry::default();
        let error = match registry.get(ProviderId::Gitee) {
            Ok(_) => panic!("Gitee 不应已注册"),
            Err(error) => error,
        };
        assert_eq!(error.code, ErrorCode::CloudUnsupported);
        assert!(error.message.contains("gitee"));
    }
}

use serde::{Deserialize, Serialize};

use super::vault::SecretString;

pub const CLOUD_SCHEMA_VERSION: u32 = 1;
pub const PROVIDER_GITHUB: &str = "github";

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AccountStatus {
    #[default]
    Active,
    NeedsReauth,
    Revoked,
}

impl<'de> serde::Deserialize<'de> for AccountStatus {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct StatusVisitor;

        impl serde::de::Visitor<'_> for StatusVisitor {
            type Value = AccountStatus;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("active、needs_reauth、needsreauth 或 revoked")
            }

            fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                match value {
                    "active" => Ok(AccountStatus::Active),
                    "needs_reauth" | "needsreauth" => Ok(AccountStatus::NeedsReauth),
                    "revoked" => Ok(AccountStatus::Revoked),
                    other => Err(E::unknown_variant(
                        other,
                        &["active", "needs_reauth", "needsreauth", "revoked"],
                    )),
                }
            }
        }

        deserializer.deserialize_str(StatusVisitor)
    }
}

impl AccountStatus {
    #[allow(dead_code)]
    pub fn as_str(&self) -> &'static str {
        match self {
            AccountStatus::Active => "active",
            AccountStatus::NeedsReauth => "needs_reauth",
            AccountStatus::Revoked => "revoked",
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccount {
    pub id: String,
    pub provider: String,
    pub provider_user_id: String,
    pub login: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub status: AccountStatus,
    pub created_at: String,
    pub last_used_at: Option<String>,
    pub token_expires_at: Option<String>,
    pub refresh_expires_at: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    pub access_credential_ref: String,
    pub refresh_credential_ref: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCredential {
    pub id: String,
    pub account_id: String,
    pub provider: String,
    pub kind: String,
    pub service: String,
    pub account: String,
    pub expires_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AccountsFile {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub accounts: Vec<CloudAccount>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CredentialsFile {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub credentials: Vec<CloudCredential>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryPermissions {
    pub admin: bool,
    pub push: bool,
    pub pull: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryInfo {
    pub provider: String,
    pub provider_repo_id: String,
    pub owner: String,
    pub name: String,
    pub full_name: String,
    pub description: Option<String>,
    pub clone_url_https: String,
    pub html_url: String,
    pub private: bool,
    pub visibility: String,
    pub default_branch: String,
    pub owner_type: String,
    pub permissions: Option<RepositoryPermissions>,
    pub is_empty: Option<bool>,
    pub updated_at: Option<String>,
}

impl RepositoryInfo {
    pub fn writable(&self) -> Option<bool> {
        self.permissions
            .as_ref()
            .map(|permissions| permissions.push)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRemoteBinding {
    #[serde(default = "default_schema")]
    pub schema_version: u32,
    pub workspace_hash: String,
    pub mode: String,
    pub provider: String,
    pub account_id: Option<String>,
    pub repository: Option<RepositoryInfo>,
    pub remote_url: String,
    pub branch: String,
    pub last_sync_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn default_schema() -> u32 {
    CLOUD_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderInfo {
    pub id: String,
    pub name: String,
    pub configured: bool,
    pub device_flow: bool,
    pub create_personal_repo: bool,
    pub create_org_repo: bool,
    pub install_url: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccountDto {
    pub id: String,
    pub provider: String,
    pub provider_user_id: String,
    pub login: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub status: AccountStatus,
    pub token_expires_at: Option<String>,
    pub refresh_expires_at: Option<String>,
    pub binding_count: u32,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLoginStart {
    pub session_id: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLoginPoll {
    pub status: String,
    pub account: Option<CloudAccountDto>,
    pub message: Option<String>,
    pub interval: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRepositoryDto {
    pub provider: String,
    pub provider_repo_id: String,
    pub owner: String,
    pub name: String,
    pub full_name: String,
    pub description: Option<String>,
    pub clone_url_https: String,
    pub html_url: String,
    pub private: bool,
    pub visibility: String,
    pub default_branch: String,
    pub owner_type: String,
    pub permissions: Option<RepositoryPermissions>,
    pub is_empty: Option<bool>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRepositoryPage {
    pub items: Vec<CloudRepositoryDto>,
    pub page: u32,
    pub per_page: u32,
    pub total: Option<u32>,
    pub has_more: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOrganizationDto {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCloudRepositoryRequest {
    pub owner_type: String,
    pub organization: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub private: Option<bool>,
    pub default_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBindingDto {
    pub workspace_hash: String,
    pub mode: String,
    pub provider: String,
    pub account_id: Option<String>,
    pub account_login: Option<String>,
    pub repository: Option<RepositoryInfo>,
    pub remote_url: String,
    pub branch: String,
    pub last_sync_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBindingResult {
    pub binding: CloudBindingDto,
    pub warnings: Vec<String>,
    pub remote_empty: bool,
    pub is_repo: bool,
    pub has_head: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncStatus {
    pub binding_mode: Option<String>,
    pub account_login: Option<String>,
    pub account_status: Option<AccountStatus>,
    pub repository_full_name: Option<String>,
    pub provider: Option<String>,
    pub remote_url: Option<String>,
    pub branch: Option<String>,
}

/// 只在进程内使用，不实现 Debug/Serialize，避免 Token 进入日志或 JSON。
#[derive(Clone)]
pub struct TokenSet {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<String>,
    pub refresh_expires_at: Option<String>,
    pub scope: Option<String>,
}

pub struct DeviceSession {
    pub provider: String,
    pub device_code: SecretString,
    pub expires_at: std::time::Instant,
    pub interval: u64,
    pub last_poll: Option<std::time::Instant>,
}

pub fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn expires_soon(iso: &str, minutes: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(iso)
        .map(|value| {
            value.with_timezone(&chrono::Utc)
                <= chrono::Utc::now() + chrono::Duration::minutes(minutes)
        })
        .unwrap_or(true)
}

pub fn add_seconds(seconds: u64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(seconds as i64)).to_rfc3339()
}

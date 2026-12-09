use std::path::Path;
use std::sync::Arc;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::{self as git_sync};

use super::account_service::AccountService;
use super::model::{
    now_iso, CloudBindingDto, CloudBindingResult, CloudRepositoryDto, CloudRepositoryPage,
    CloudSyncStatus, CreateCloudRepositoryRequest, RepositoryInfo, WorkspaceRemoteBinding,
    CLOUD_SCHEMA_VERSION,
};
use super::provider::{ProviderId, ProviderRegistry};
use super::store::CloudStore;

pub struct RepositoryService {
    store: CloudStore,
    accounts: Arc<AccountService>,
    registry: ProviderRegistry,
}

impl RepositoryService {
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

    pub async fn list_repositories(
        &self,
        account_id: &str,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<CloudRepositoryPage, AppError> {
        let account = self.accounts.find_account(account_id)?;
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let token = self.accounts.ensure_access_token(account_id).await?;
        let page = page.max(1);
        let per_page = per_page.clamp(1, 100);
        let result = handle.repository.list(&token, page, per_page, search).await;
        let page_result = self
            .accounts
            .observe_provider_result(&account, &token, result)?;
        Ok(CloudRepositoryPage {
            items: page_result.items.into_iter().map(repository_dto).collect(),
            page,
            per_page,
            total: page_result.total,
            has_more: page_result.has_more,
            warnings: page_result.warnings,
        })
    }

    pub async fn list_organizations(
        &self,
        account_id: &str,
    ) -> Result<Vec<super::model::CloudOrganizationDto>, AppError> {
        let account = self.accounts.find_account(account_id)?;
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let token = self.accounts.ensure_access_token(account_id).await?;
        Ok(handle.repository.organizations(&token).await?)
    }

    pub async fn create_repository(
        &self,
        account_id: &str,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<CloudRepositoryDto, AppError> {
        let account = self.accounts.find_account(account_id)?;
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let token = self.accounts.ensure_access_token(account_id).await?;
        let result = handle.repository.create(&token, request).await;
        let info = self
            .accounts
            .observe_provider_result(&account, &token, result)?;
        if provider == ProviderId::Gitee
            && (!info.owner.eq_ignore_ascii_case(&account.login)
                || !info.name.eq_ignore_ascii_case(&request.name))
        {
            return Err(AppError::new(
                ErrorCode::CloudRepoCreateFailed,
                "Gitee 返回的仓库归属或名称与所选账号和名称不符",
            ));
        }
        Ok(repository_dto(info))
    }

    pub fn get_binding(&self, partition: &str) -> Option<CloudBindingDto> {
        self.store.load_binding(partition).map(|binding| {
            let login = binding
                .account_id
                .as_deref()
                .and_then(|id| {
                    self.accounts
                        .accounts_snapshot()
                        .into_iter()
                        .find(|item| item.id == id)
                })
                .map(|account| account.login);
            binding_dto(binding, login)
        })
    }

    pub fn binding_summary(&self, partition: &str) -> CloudSyncStatus {
        let Some(binding) = self.store.load_binding(partition) else {
            return CloudSyncStatus {
                binding_mode: None,
                account_login: None,
                account_status: None,
                repository_full_name: None,
                provider: None,
                remote_url: None,
                branch: None,
            };
        };
        let account = binding.account_id.as_deref().and_then(|id| {
            self.accounts
                .accounts_snapshot()
                .into_iter()
                .find(|item| item.id == id)
        });
        CloudSyncStatus {
            binding_mode: Some(binding.mode),
            account_login: account.as_ref().map(|account| account.login.clone()),
            account_status: account.map(|account| account.status),
            repository_full_name: binding
                .repository
                .as_ref()
                .map(|repo| repo.full_name.clone()),
            provider: Some(binding.provider),
            remote_url: Some(binding.remote_url),
            branch: Some(binding.branch),
        }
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
        git_sync::validate_branch(branch)?;
        let existing = self.store.load_binding(partition);
        if existing.is_some() && !overwrite {
            return Err(AppError::invalid_argument(
                "当前笔记库已绑定远端仓库；如需更换请先解绑或确认覆盖",
            ));
        }
        let account = self.accounts.find_account(account_id)?;
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let token = self.accounts.ensure_access_token(account_id).await?;
        let result = handle.repository.get(&token, owner, repo).await;
        let repository = self
            .accounts
            .observe_provider_result(&account, &token, result)?;
        if expected_repository_id.is_some_and(|id| {
            id != repository.provider_repo_id
                || !repository.owner.eq_ignore_ascii_case(owner)
                || !repository.name.eq_ignore_ascii_case(repo)
        }) {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "所选仓库已变更，请重新选择并预览",
            ));
        }
        if repository.writable() == Some(false)
            || (provider == ProviderId::Gitee && repository.writable() != Some(true))
        {
            return Err(AppError::new(
                ErrorCode::CloudRepoPermissionDenied,
                "无法确认当前账号有写权限，不能绑定为双向同步仓库",
            ));
        }
        validate_binding_remote(provider, &repository.clone_url_https)?;
        let hash = partition.to_string();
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
        let credential = handle.git.credential(&account, &repository, &token)?;
        self.accounts
            .require_current_credential(account_id, &token)?;
        let auth = Some(GitAuth::new(
            credential.username,
            credential.secret.expose(),
        )?);
        let remote_empty = match remote_has_heads(&repository.clone_url_https, auth.as_ref()).await
        {
            Ok(empty) => empty,
            Err(error) if provider == ProviderId::GitHub => {
                warnings.push(format!("无法读取远端分支：{}", error.message));
                true
            }
            Err(error) => return Err(error),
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
            mode: match provider {
                ProviderId::GitHub => "oauth",
                ProviderId::Gitee => "pat",
            }
            .to_string(),
            provider: account.provider.clone(),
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
        self.accounts
            .with_active_credential(account_id, Some(&token), |_| {
                self.store.save_binding(&binding)
            })?;
        log::info!(
            "已绑定工作区到 {} 仓库：{}（账号 {}）",
            account.provider,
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

    pub fn unbind_workspace(&self, partition: &str) -> Result<bool, AppError> {
        self.store.delete_binding(partition)
    }

    pub fn copy_clone_binding(
        &self,
        source_partition: &str,
        expected_account_id: &str,
        expected_remote_url: &str,
        expected_branch: &str,
        target_partition: &str,
    ) -> Result<CloudBindingDto, AppError> {
        let mut binding = self.store.load_binding(source_partition).ok_or_else(|| {
            AppError::new(ErrorCode::CloudAuthRequired, "克隆来源的云端绑定已变更")
        })?;
        if binding.account_id.as_deref() != Some(expected_account_id)
            || binding.remote_url != expected_remote_url
            || binding.branch != expected_branch
            || self.store.load_binding(target_partition).is_some()
        {
            return Err(AppError::invalid_argument("克隆来源或目标的绑定已变更"));
        }
        self.accounts
            .with_active_credential(expected_account_id, None, |account| {
                if account.provider != binding.provider {
                    return Err(AppError::new(
                        ErrorCode::CloudAuthRequired,
                        "克隆来源的云端账号已失效",
                    ));
                }
                let now = now_iso();
                binding.workspace_hash = target_partition.to_string();
                binding.last_sync_at = None;
                binding.created_at = now.clone();
                binding.updated_at = now;
                self.store.save_binding(&binding)?;
                Ok(binding_dto(binding, Some(account.login.clone())))
            })
    }

    pub fn touch_binding_sync_time(&self, partition: &str, at: &str) {
        if let Some(mut binding) = self.store.load_binding(partition) {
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

pub(super) fn validate_binding_remote(provider: ProviderId, url: &str) -> Result<(), AppError> {
    let expected_host = match provider {
        ProviderId::GitHub => "github.com",
        ProviderId::Gitee => "gitee.com",
    };
    if let Ok(parsed) = url::Url::parse(url) {
        let credential_free = parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.query().is_none()
            && parsed.fragment().is_none();
        let valid_https = parsed.scheme() == "https"
            && parsed.host_str() == Some(expected_host)
            && parsed.port().is_none();
        let mock_loopback = cfg!(debug_assertions)
            && parsed.scheme() == "http"
            && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"))
            && parsed.port().is_some();
        if credential_free && (valid_https || mock_loopback) {
            return Ok(());
        }
    }
    let allow_local = cfg!(debug_assertions)
        || std::env::var("QUICKNOTE_ALLOW_LOCAL_REMOTE")
            .map(|value| value == "1")
            .unwrap_or(false);
    if allow_local && provider == ProviderId::GitHub {
        let path = url.strip_prefix("file://").unwrap_or(url);
        if Path::new(path).is_absolute() {
            return Ok(());
        }
    }
    Err(AppError::invalid_argument(format!(
        "云端仓库地址必须是 https://{expected_host}/owner/repo.git"
    )))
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
        ));
    }
    Ok(output.stdout.trim().is_empty())
}

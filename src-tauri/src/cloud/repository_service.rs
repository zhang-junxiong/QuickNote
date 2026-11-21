use std::path::Path;
use std::sync::Arc;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::auth::GitAuth;
use crate::git::sync::{self as git_sync};
use crate::services::storage;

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
        let page_result = handle
            .repository
            .list(&token, page, per_page, search)
            .await?;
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
        let info = handle.repository.create(&token, request).await?;
        Ok(repository_dto(info))
    }

    pub fn get_binding(&self, workspace: &WorkspaceRoot) -> Option<CloudBindingDto> {
        self.store.load_binding(workspace).map(|binding| {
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
                self.accounts
                    .accounts_snapshot()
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
        let account = self.accounts.find_account(account_id)?;
        let provider = ProviderId::parse(&account.provider)
            .ok_or_else(|| AppError::new(ErrorCode::CloudUnsupported, "未知的云端 Provider"))?;
        let handle = self.registry.get(provider)?;
        let token = self.accounts.ensure_access_token(account_id).await?;
        let repository = handle.repository.get(&token, owner, repo).await?;
        if repository.writable() == Some(false) {
            return Err(AppError::new(
                ErrorCode::CloudRepoPermissionDenied,
                "当前 GitHub 账号没有该仓库的写入权限，不能绑定为双向同步仓库",
            ));
        }
        validate_binding_remote(&repository.clone_url_https)?;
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
        let credential = handle.git.credential(&account, &repository, &token)?;
        let auth = Some(GitAuth::new(
            credential.username,
            credential.secret.expose(),
        )?);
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
        self.store.save_binding(&binding)?;
        if is_repo {
            if let Err(error) = git_sync::ensure_remote(workspace.path(), &binding.remote_url, None)
            {
                warnings.push(format!("写入本地 Git remote 失败：{}", error.message));
            }
        }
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

    pub fn unbind_workspace(&self, workspace: &WorkspaceRoot) -> Result<bool, AppError> {
        self.store
            .delete_binding(&storage::workspace_hash(workspace))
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

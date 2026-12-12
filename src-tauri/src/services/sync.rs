use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::domain::dto::{AppConfig, SyncRecord, WorkspaceRecordDto, WorkspaceRemoteConfig};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::git::auth::GitAuth;
use crate::git::sync::{Resolution, SyncOptions};
use crate::git::{scope as git_scope, sync as git_sync};
use crate::security::credentials::{CredentialStore, WindowsCredentialStore};
use crate::services::storage;

pub const GITEE_TOKEN_ACCOUNT: &str = "gitee:default";

fn sync_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("sync")
}

fn folder_scope_path(data_dir: &Path, partition: &str) -> PathBuf {
    sync_dir(data_dir).join(format!("{partition}-folders.json"))
}

// The caller holds the workspace's repository lock and has verified it is
// unbound. Persist the selected scope before making the binding visible.
pub(crate) async fn bind_with_initial_scope<T>(
    root: &Path,
    data_dir: &Path,
    partition: &str,
    folder: Option<String>,
    bind: impl std::future::Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    let previous = load_folder_scope(data_dir, partition)?;
    let next = folder.map(|folder| vec![folder]);
    if previous == next {
        return bind.await;
    }
    set_folder_scope(root, data_dir, partition, next)?;
    match bind.await {
        Ok(binding) => Ok(binding),
        Err(reason) => {
            set_folder_scope(root, data_dir, partition, previous).map_err(|error| {
                AppError::new(
                    ErrorCode::IoError,
                    "绑定失败，未能恢复原本机同步范围，请重新选择目录",
                )
                .with_details(format!("{} · {}", reason.message, error.message))
            })?;
            Err(reason)
        }
    }
}

pub(crate) fn load_folder_scope(
    data_dir: &Path,
    partition: &str,
) -> Result<Option<Vec<String>>, AppError> {
    let path = folder_scope_path(data_dir, partition);
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let folders = serde_json::from_slice::<Option<Vec<String>>>(&bytes)
        .map_err(|_| AppError::invalid_argument("本机同步目录设置无法读取"))?;
    git_scope::normalize(folders)
}

pub(crate) fn set_folder_scope(
    root: &Path,
    data_dir: &Path,
    partition: &str,
    folders: Option<Vec<String>>,
) -> Result<Option<Vec<String>>, AppError> {
    let folders = git_scope::normalize(folders)?;
    let previous = load_folder_scope(data_dir, partition)?;
    let initialized = git_sync::is_repository(root);
    git_sync::validate_folder_configuration(root, previous.as_deref())?;
    if folders == previous {
        return Ok(previous);
    }
    // Sparse checkout would remove a clean tracked vault. In a new workspace,
    // creating the same exclusion would instead block the first upload.
    if previous.is_none()
        && folders.is_some()
        && root.join(super::vault::VAULT_FILE).try_exists()?
    {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "选择部分目录会排除本机根目录的密码保险库。请保留全部目录同步，或在另一空目录接入所选目录。",
        ));
    }
    let bytes =
        serde_json::to_vec(&folders).map_err(|_| AppError::internal("无法保存本机同步目录设置"))?;
    if initialized {
        if let Some(folders) = &folders {
            git_sync::verify_pending_scope(root, folders)?;
        }
        git_scope::apply(root, previous.as_deref(), folders.as_deref())?;
    }
    if let Err(error) = atomic::write_atomic(&folder_scope_path(data_dir, partition), &bytes) {
        if initialized && git_scope::apply(root, folders.as_deref(), previous.as_deref()).is_err() {
            return Err(AppError::new(
                ErrorCode::IoError,
                "保存同步目录设置失败，无法恢复原检出设置。同步已暂停，请保留本地文件并检查仓库。",
            ));
        }
        return Err(error);
    }
    super::search::invalidate(partition);
    Ok(folders)
}

pub fn is_local_test_remote(url: &str) -> bool {
    cfg!(debug_assertions) && !url.trim_start().starts_with("https://")
}

fn remote_entry(config: &AppConfig) -> WorkspaceRemoteConfig {
    WorkspaceRemoteConfig {
        remote_url: config.gitee_remote_url.clone(),
        username: config.gitee_username.clone(),
        branch: Some(config.gitee_branch.clone()),
    }
}

/// 当前工作区生效的远端配置：
/// 1. 优先使用按工作区保存的条目；
/// 2. 旧配置只有登记了 owner 才归属该工作区；
/// 3. 无 owner 的旧配置不自动启用，必须由迁移证据或用户显式确认。
pub fn scope_to_workspace(config: &AppConfig, current_workspace: Option<&str>) -> AppConfig {
    if let Some(current) = current_workspace {
        if let Some(entry) = config.gitee_workspace_remotes.get(current) {
            let mut scoped = config.clone();
            scoped.gitee_remote_url = entry
                .remote_url
                .clone()
                .filter(|value| !value.trim().is_empty());
            scoped.gitee_username = entry.username.clone();
            scoped.gitee_branch = entry
                .branch
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "main".to_string());
            scoped.last_sync_at = None;
            return scoped;
        }
    }
    let belongs = match (config.gitee_owner_workspace.as_deref(), current_workspace) {
        (Some(owner), Some(current)) => owner == current,
        _ => false,
    };
    if belongs {
        return config.clone();
    }
    let mut scoped = config.clone();
    scoped.gitee_remote_url = None;
    scoped.gitee_username = None;
    scoped.gitee_branch = "main".to_string();
    scoped.last_sync_at = None;
    scoped
}

/// 将旧版单远端配置迁移到能确认归属的工作区。
/// 返回 true 表示配置发生了变化，需要持久化。
/// 归属无法确认时保留原配置，不猜测、不分配给“当前工作区”。
/// `legacy_single_root` 只在旧版无注册表、由单一根目录升级时为 true；
/// 注册表已存在时（例如解除 A 后只剩 B），不得把旧远端交给剩下的工作区。
pub fn migrate_legacy_gitee(
    config: &mut AppConfig,
    workspaces: &[WorkspaceRecordDto],
    data_dir: &Path,
    legacy_single_root: bool,
) -> bool {
    let Some(remote) = config.gitee_remote_url.clone() else {
        return false;
    };
    if let Some(owner) = config.gitee_owner_workspace.clone() {
        // owner 已登记：补齐按工作区的条目，后续配置互不覆盖。
        let entry = config.gitee_workspace_remotes.entry(owner).or_default();
        if entry.remote_url.is_none() {
            entry.remote_url = Some(remote);
            entry.username = config.gitee_username.clone();
            entry.branch = Some(config.gitee_branch.clone());
            return true;
        }
        return false;
    }
    if workspaces.is_empty() {
        return false;
    }
    // 只迁移给有证据支持的原工作区；旧版单根目录升级时唯一的根目录可视为证据。
    let candidates: Vec<&WorkspaceRecordDto> = workspaces
        .iter()
        .filter(|record| workspace_has_remote_evidence(record, &remote, data_dir))
        .collect();
    let owner = if candidates.len() == 1 {
        Some(candidates[0])
    } else if candidates.is_empty() && workspaces.len() == 1 && legacy_single_root {
        Some(&workspaces[0])
    } else {
        None
    };
    let Some(record) = owner else {
        log::warn!("旧 Gitee 远端归属不明，保留原配置并等待用户显式确认");
        return false;
    };
    config.gitee_owner_workspace = Some(record.id.clone());
    config
        .gitee_workspace_remotes
        .insert(record.id.clone(), remote_entry(config));
    log::info!("旧 Gitee 远端已按本地证据归属到工作区：{}", record.id);
    true
}

/// 本地证据：实际 Git origin，或已按先前规则确认归属的本机身份绑定。
fn workspace_has_remote_evidence(
    record: &WorkspaceRecordDto,
    remote: &str,
    data_dir: &Path,
) -> bool {
    let root = Path::new(&record.root);
    if read_git_origin(root)
        .as_deref()
        .map(|url| same_remote(url, remote))
        .unwrap_or(false)
    {
        return true;
    }
    let bindings = data_dir.join("cloud").join("bindings");
    let key = storage::workspace_partition(&record.id);
    let binding = bindings.join(format!("{key}.json"));
    std::fs::read_to_string(binding)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("remoteUrl")
                .and_then(|item| item.as_str())
                .map(|url| same_remote(url, remote))
        })
        .unwrap_or(false)
}

pub(crate) fn same_remote(left: &str, right: &str) -> bool {
    fn normalize(value: &str) -> String {
        value
            .trim()
            .trim_end_matches('/')
            .trim_end_matches(".git")
            .to_lowercase()
    }
    normalize(left) == normalize(right)
}

/// 只读取本机 `.git/config`，不执行 Git 命令。
fn read_git_origin(root: &Path) -> Option<String> {
    let config = root.join(".git").join("config");
    let text = std::fs::read_to_string(config).ok()?;
    let mut in_origin = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_origin = trimmed.starts_with("[remote \"origin\"]");
            continue;
        }
        if in_origin {
            if let Some((key, value)) = trimmed.split_once('=') {
                if key.trim().eq_ignore_ascii_case("url") {
                    return Some(value.trim().to_string());
                }
            }
        }
    }
    None
}

pub fn options_from_config(config: &AppConfig) -> Result<SyncOptions, AppError> {
    let remote_url = config.gitee_remote_url.clone().ok_or_else(|| {
        AppError::new(
            ErrorCode::SyncNotConfigured,
            "尚未配置 Gitee 仓库，请先填写仓库地址",
        )
    })?;
    Ok(SyncOptions {
        remote_url,
        branch: config.gitee_branch.clone(),
        device: config.device_name.clone(),
        folders: None,
        binding_revision: None,
    })
}

/// 从 Windows 凭据管理器读取 Token；本地测试远端不要求 Token。
pub fn load_auth(config: &AppConfig) -> Result<Option<GitAuth>, AppError> {
    let Some(url) = config.gitee_remote_url.as_deref() else {
        return Err(AppError::new(
            ErrorCode::SyncNotConfigured,
            "尚未配置 Gitee 仓库",
        ));
    };
    if is_local_test_remote(url) {
        return Ok(None);
    }
    let username = config
        .gitee_username
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::GitAuthenticationFailed,
                "请先填写 Gitee 用户名并保存 Token",
            )
        })?;
    let token = WindowsCredentialStore::default()
        .get(GITEE_TOKEN_ACCOUNT)?
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::GitAuthenticationFailed,
                "尚未配置 Gitee Token，请先保存 Token",
            )
        })?;
    Ok(Some(GitAuth::new(username, token)?))
}

pub fn token_configured() -> Result<bool, AppError> {
    Ok(WindowsCredentialStore::default()
        .get(GITEE_TOKEN_ACCOUNT)?
        .is_some())
}

fn history_path(data_dir: &Path, partition: &str) -> PathBuf {
    sync_dir(data_dir).join(format!("{partition}-history.json"))
}

fn resolutions_path(data_dir: &Path, partition: &str) -> PathBuf {
    sync_dir(data_dir).join(format!("{partition}-resolutions.json"))
}

pub fn load_history(data_dir: &Path, partition: &str) -> Vec<SyncRecord> {
    let path = history_path(data_dir, partition);
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SyncRecord>>(&text).unwrap_or_default()
}

/// 追加一条同步记录，最多保留 50 条。写入 AppData，不写入笔记仓库。
pub fn append_history(
    data_dir: &Path,
    partition: &str,
    record: SyncRecord,
) -> Result<(), AppError> {
    let dir = sync_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = history_path(data_dir, partition);
    let mut records = load_history(data_dir, partition);
    records.insert(0, record);
    records.truncate(50);
    let text = serde_json::to_string_pretty(&records).map_err(|error| {
        AppError::internal("同步历史序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&path, text.as_bytes())
}

pub fn load_resolutions(data_dir: &Path, partition: &str) -> BTreeMap<String, Resolution> {
    let path = resolutions_path(data_dir, partition);
    let Ok(text) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, Resolution>>(&text).unwrap_or_default()
}

pub fn save_resolutions(
    data_dir: &Path,
    partition: &str,
    resolutions: &BTreeMap<String, Resolution>,
) -> Result<(), AppError> {
    let dir = sync_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = resolutions_path(data_dir, partition);
    let text = serde_json::to_string_pretty(resolutions).map_err(|error| {
        AppError::internal("冲突解决方案序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&path, text.as_bytes())
}

pub fn clear_resolutions(data_dir: &Path, partition: &str) -> Result<(), AppError> {
    let path = resolutions_path(data_dir, partition);
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AppError::from(error)),
    }
}

/// 冲突解决前备份本地文件到 AppData。
pub fn backup_local_file(
    data_dir: &Path,
    root: &WorkspaceRoot,
    partition: &str,
    relative_path: &str,
) -> Result<Option<PathBuf>, AppError> {
    validate_relative(relative_path)?;
    let source = root.join_checked(relative_path)?;
    if !source.is_file() {
        return Ok(None);
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let target_root = sync_dir(data_dir)
        .join("backups")
        .join(partition)
        .join(stamp.to_string());
    let target = target_root.join(relative_path.replace('/', std::path::MAIN_SEPARATOR_STR));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(&source, &target)?;
    log::info!("冲突解决前已备份本地文件：{}", display_path(&target));
    Ok(Some(target))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn onboarding_restores_device_scope_if_binding_fails() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("notes");
        std::fs::create_dir(&root).unwrap();
        let original = Some(vec!["原目录".to_owned()]);
        set_folder_scope(&root, temp.path(), "ws-a", original.clone()).unwrap();
        let bind = async {
            assert_eq!(
                load_folder_scope(temp.path(), "ws-a").unwrap(),
                Some(vec!["工作".into()])
            );
            Err::<(), _>(AppError::invalid_argument("凭据失效"))
        };
        let failure = tauri::async_runtime::block_on(bind_with_initial_scope(
            &root,
            temp.path(),
            "ws-a",
            Some("工作".into()),
            bind,
        ))
        .unwrap_err();
        assert_eq!(failure.message, "凭据失效");
        assert_eq!(load_folder_scope(temp.path(), "ws-a").unwrap(), original);
        assert!(!root.join(".git").exists());
    }

    #[test]
    fn folders_are_local_to_device_and_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("notes");
        std::fs::create_dir(&root).unwrap();
        let first = temp.path().join("device-a");
        let second = temp.path().join("device-b");
        let selection = Some(vec!["共享".to_string(), "项目 A".to_string()]);
        let saved = set_folder_scope(&root, &first, "ws-a", selection).unwrap();
        assert_eq!(load_folder_scope(&first, "ws-a").unwrap(), saved);
        assert_eq!(load_folder_scope(&first, "ws-b").unwrap(), None);
        assert_eq!(load_folder_scope(&second, "ws-a").unwrap(), None);
        set_folder_scope(&root, &first, "ws-a", None).unwrap();
        assert_eq!(load_folder_scope(&first, "ws-a").unwrap(), None);
        assert!(!root.join(".git").exists());
    }

    fn config_with_owner(owner: &str) -> AppConfig {
        AppConfig {
            gitee_remote_url: Some("C:\\temp\\quicknote-m5-2b1-remote.git".to_string()),
            gitee_username: Some("tester".to_string()),
            gitee_owner_workspace: Some(owner.to_string()),
            ..AppConfig::default()
        }
    }

    fn record(id: &str, root: &Path) -> WorkspaceRecordDto {
        WorkspaceRecordDto {
            id: id.to_string(),
            root: root.to_string_lossy().to_string(),
            name: id.to_string(),
            state: "active".to_string(),
            lineage_id: Some(format!("lineage-{id}")),
            last_opened_at: None,
            is_current: false,
        }
    }

    fn write_git_origin(root: &Path, url: &str) {
        std::fs::create_dir_all(root.join(".git")).expect("git 目录");
        std::fs::write(
            root.join(".git").join("config"),
            format!("[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = {url}\n"),
        )
        .expect("git 配置");
    }

    /// F02：旧远端只服务登记它的工作区，其他工作区不得继承。
    #[test]
    fn gitee_remote_is_scoped_to_owning_workspace() {
        let mut config = config_with_owner("workspace-a");
        config.gitee_branch = "private-dev".to_string();
        config.last_sync_at = Some("2026-11-23T12:00:00+08:00".to_string());

        let owner_view = scope_to_workspace(&config, Some("workspace-a"));
        assert_eq!(owner_view.gitee_remote_url, config.gitee_remote_url);
        assert!(options_from_config(&owner_view).is_ok());

        let other_view = scope_to_workspace(&config, Some("workspace-b"));
        assert!(other_view.gitee_remote_url.is_none());
        assert!(other_view.gitee_username.is_none());
        assert_eq!(other_view.gitee_branch, "main");
        assert!(other_view.last_sync_at.is_none());
        let error = options_from_config(&other_view).expect_err("其他工作区不得使用该远端");
        assert_eq!(error.code, ErrorCode::SyncNotConfigured);

        let no_workspace = scope_to_workspace(&config, None);
        assert!(no_workspace.gitee_remote_url.is_none());
        assert!(options_from_config(&no_workspace).is_err());
    }

    /// F02：无 owner 的旧配置不自动启用；必须由迁移证据或用户显式确认。
    #[test]
    fn legacy_config_without_owner_is_hidden_until_confirmed() {
        let config = AppConfig {
            gitee_remote_url: Some("C:\\temp\\legacy.git".to_string()),
            ..AppConfig::default()
        };
        let single = scope_to_workspace(&config, Some("workspace-b"));
        assert!(single.gitee_remote_url.is_none());
        assert!(options_from_config(&single).is_err());

        let multi = scope_to_workspace(&config, Some("workspace-b"));
        assert!(multi.gitee_remote_url.is_none());
        assert!(options_from_config(&multi).is_err());
    }

    /// F02：解除 A 的注册后只剩 B，重启迁移不得把 A 的旧远端交给 B。
    #[test]
    fn legacy_remote_is_not_reassigned_to_remaining_workspace() {
        let holder = tempfile::tempdir().expect("临时目录");
        let root_b = holder.path().join("beta");
        std::fs::create_dir_all(&root_b).expect("B");
        let records = vec![record("workspace-b", &root_b)];
        let mut config = AppConfig {
            gitee_remote_url: Some("C:\\temp\\legacy.git".to_string()),
            ..AppConfig::default()
        };
        // 注册表已存在（不是旧版单根目录首次升级），唯一剩下的工作区也不得继承。
        assert!(!migrate_legacy_gitee(
            &mut config,
            &records,
            holder.path(),
            false
        ));
        assert!(config.gitee_owner_workspace.is_none());
        assert!(config.gitee_workspace_remotes.is_empty());
        assert!(scope_to_workspace(&config, Some("workspace-b"))
            .gitee_remote_url
            .is_none());

        // 旧版单根目录首次升级时，唯一的根目录才可视为归属证据。
        let mut legacy = AppConfig {
            gitee_remote_url: Some("C:\\temp\\legacy.git".to_string()),
            ..AppConfig::default()
        };
        assert!(migrate_legacy_gitee(
            &mut legacy,
            &records,
            holder.path(),
            true
        ));
        assert_eq!(
            legacy
                .gitee_workspace_remotes
                .get("workspace-b")
                .map(|entry| entry.remote_url.clone()),
            Some(Some("C:\\temp\\legacy.git".to_string()))
        );
    }

    /// F02：两个工作区各自保存远端，重新配置一个不得覆盖另一个。
    #[test]
    fn workspace_remotes_do_not_overwrite_each_other() {
        let mut config = AppConfig::default();
        config.gitee_workspace_remotes.insert(
            "workspace-a".to_string(),
            WorkspaceRemoteConfig {
                remote_url: Some("https://gitee.com/owner/a.git".to_string()),
                username: Some("a-user".to_string()),
                branch: Some("main".to_string()),
            },
        );
        // 模拟 B 重新配置自己的远端（命令层只写入 B 的条目）。
        config.gitee_workspace_remotes.insert(
            "workspace-b".to_string(),
            WorkspaceRemoteConfig {
                remote_url: Some("https://gitee.com/owner/b.git".to_string()),
                username: Some("b-user".to_string()),
                branch: Some("dev".to_string()),
            },
        );
        let view_a = scope_to_workspace(&config, Some("workspace-a"));
        let view_b = scope_to_workspace(&config, Some("workspace-b"));
        assert_eq!(
            view_a.gitee_remote_url.as_deref(),
            Some("https://gitee.com/owner/a.git")
        );
        assert_eq!(
            view_b.gitee_remote_url.as_deref(),
            Some("https://gitee.com/owner/b.git")
        );
        assert_eq!(view_a.gitee_branch, "main");
        assert_eq!(view_b.gitee_branch, "dev");
    }

    /// F02：旧版 A 配置远端后切到 B 再升级，只能按本地仓库证据迁回 A。
    #[test]
    fn migrates_legacy_remote_to_workspace_with_evidence() {
        let holder = tempfile::tempdir().expect("临时目录");
        let root_a = holder.path().join("alpha");
        let root_b = holder.path().join("beta");
        std::fs::create_dir_all(&root_a).expect("A");
        std::fs::create_dir_all(&root_b).expect("B");
        let remote = "C:\\temp\\legacy.git";
        write_git_origin(&root_a, remote);
        let records = vec![
            record("workspace-a", &root_a),
            record("workspace-b", &root_b),
        ];
        let mut config = AppConfig {
            gitee_remote_url: Some(remote.to_string()),
            gitee_username: Some("tester".to_string()),
            ..AppConfig::default()
        };

        assert!(migrate_legacy_gitee(
            &mut config,
            &records,
            holder.path(),
            false
        ));
        assert_eq!(config.gitee_owner_workspace.as_deref(), Some("workspace-a"));
        assert!(config.gitee_workspace_remotes.contains_key("workspace-a"));
        assert!(!config.gitee_workspace_remotes.contains_key("workspace-b"));

        let view_b = scope_to_workspace(&config, Some("workspace-b"));
        assert!(view_b.gitee_remote_url.is_none());
        assert!(options_from_config(&view_b).is_err());
        let view_a = scope_to_workspace(&config, Some("workspace-a"));
        assert_eq!(view_a.gitee_remote_url.as_deref(), Some(remote));
    }

    #[test]
    fn a_reused_path_does_not_inherit_an_unclaimed_legacy_binding() {
        let holder = tempfile::tempdir().unwrap();
        let root = holder.path().join("workspace");
        let bindings = holder.path().join("cloud").join("bindings");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&bindings).unwrap();
        let remote = "https://gitee.com/example/notes.git";
        let payload = serde_json::json!({"remoteUrl": remote}).to_string();
        std::fs::write(
            bindings.join(format!("{}.json", storage::workspace_hash_for_path(&root))),
            &payload,
        )
        .unwrap();
        let records = [record("new-uuid", &root)];
        let mut config = AppConfig {
            gitee_remote_url: Some(remote.to_string()),
            ..AppConfig::default()
        };
        assert!(!migrate_legacy_gitee(
            &mut config,
            &records,
            holder.path(),
            false
        ));
        assert!(scope_to_workspace(&config, Some("new-uuid"))
            .gitee_remote_url
            .is_none());
        std::fs::write(
            bindings.join(format!("{}.json", storage::workspace_partition("new-uuid"))),
            payload,
        )
        .unwrap();
        assert!(migrate_legacy_gitee(
            &mut config,
            &records,
            holder.path(),
            false
        ));
        assert_eq!(config.gitee_owner_workspace.as_deref(), Some("new-uuid"));
    }

    /// F02：归属不明时保留原配置，B 不得使用或覆盖 A 的远端。
    #[test]
    fn ambiguous_legacy_remote_requires_explicit_confirmation() {
        let holder = tempfile::tempdir().expect("临时目录");
        let root_a = holder.path().join("alpha");
        let root_b = holder.path().join("beta");
        std::fs::create_dir_all(&root_a).expect("A");
        std::fs::create_dir_all(&root_b).expect("B");
        let records = vec![
            record("workspace-a", &root_a),
            record("workspace-b", &root_b),
        ];
        let mut config = AppConfig {
            gitee_remote_url: Some("C:\\temp\\legacy.git".to_string()),
            ..AppConfig::default()
        };

        assert!(!migrate_legacy_gitee(
            &mut config,
            &records,
            holder.path(),
            false
        ));
        // 原配置保留，但归属仍未登记。
        assert_eq!(
            config.gitee_remote_url.as_deref(),
            Some("C:\\temp\\legacy.git")
        );
        assert!(config.gitee_owner_workspace.is_none());
        assert!(config.gitee_workspace_remotes.is_empty());
        assert!(scope_to_workspace(&config, Some("workspace-b"))
            .gitee_remote_url
            .is_none());
        assert!(scope_to_workspace(&config, Some("workspace-a"))
            .gitee_remote_url
            .is_none());

        // 用户在 B 显式保存配置：只登记 B，不影响任何旧配置证据。
        config.gitee_workspace_remotes.insert(
            "workspace-b".to_string(),
            WorkspaceRemoteConfig {
                remote_url: Some("https://gitee.com/owner/b.git".to_string()),
                username: None,
                branch: Some("main".to_string()),
            },
        );
        let view_b = scope_to_workspace(&config, Some("workspace-b"));
        assert_eq!(
            view_b.gitee_remote_url.as_deref(),
            Some("https://gitee.com/owner/b.git")
        );
        // 旧配置仍在磁盘上等待 A 的显式确认，B 没有改写它。
        assert_eq!(
            config.gitee_remote_url.as_deref(),
            Some("C:\\temp\\legacy.git")
        );
    }
}

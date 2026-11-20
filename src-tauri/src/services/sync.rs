use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::domain::dto::{AppConfig, SyncRecord};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::git::auth::GitAuth;
use crate::git::sync::{Resolution, SyncOptions};
use crate::security::credentials::{CredentialStore, WindowsCredentialStore};
use crate::services::storage;

pub const GITEE_TOKEN_ACCOUNT: &str = "gitee:default";

fn sync_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("sync")
}

pub fn is_local_test_remote(url: &str) -> bool {
    cfg!(debug_assertions) && !url.trim_start().starts_with("https://")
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

pub fn delete_token() -> Result<(), AppError> {
    WindowsCredentialStore::default().delete(GITEE_TOKEN_ACCOUNT)
}

fn history_path(data_dir: &Path, root: &WorkspaceRoot) -> PathBuf {
    sync_dir(data_dir).join(format!("{}-history.json", storage::workspace_hash(root)))
}

fn resolutions_path(data_dir: &Path, root: &WorkspaceRoot) -> PathBuf {
    sync_dir(data_dir).join(format!(
        "{}-resolutions.json",
        storage::workspace_hash(root)
    ))
}

pub fn load_history(data_dir: &Path, root: &WorkspaceRoot) -> Vec<SyncRecord> {
    let path = history_path(data_dir, root);
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SyncRecord>>(&text).unwrap_or_default()
}

/// 追加一条同步记录，最多保留 50 条。写入 AppData，不写入笔记仓库。
pub fn append_history(
    data_dir: &Path,
    root: &WorkspaceRoot,
    record: SyncRecord,
) -> Result<(), AppError> {
    let dir = sync_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = history_path(data_dir, root);
    let mut records = load_history(data_dir, root);
    records.insert(0, record);
    records.truncate(50);
    let text = serde_json::to_string_pretty(&records).map_err(|error| {
        AppError::internal("同步历史序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&path, text.as_bytes())
}

pub fn load_resolutions(data_dir: &Path, root: &WorkspaceRoot) -> BTreeMap<String, Resolution> {
    let path = resolutions_path(data_dir, root);
    let Ok(text) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, Resolution>>(&text).unwrap_or_default()
}

pub fn save_resolutions(
    data_dir: &Path,
    root: &WorkspaceRoot,
    resolutions: &BTreeMap<String, Resolution>,
) -> Result<(), AppError> {
    let dir = sync_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = resolutions_path(data_dir, root);
    let text = serde_json::to_string_pretty(resolutions).map_err(|error| {
        AppError::internal("冲突解决方案序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&path, text.as_bytes())
}

pub fn clear_resolutions(data_dir: &Path, root: &WorkspaceRoot) -> Result<(), AppError> {
    let path = resolutions_path(data_dir, root);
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
        .join(storage::workspace_hash(root))
        .join(stamp.to_string());
    let target = target_root.join(relative_path.replace('/', std::path::MAIN_SEPARATOR_STR));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(&source, &target)?;
    log::info!("冲突解决前已备份本地文件：{}", display_path(&target));
    Ok(Some(target))
}

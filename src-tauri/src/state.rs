use std::path::{Path, PathBuf};
use std::sync::RwLock;

use tauri::{AppHandle, Manager};

use crate::domain::dto::AppConfig;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::locks::NoteWriteRegistry;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::lock::RepoLockRegistry;
use crate::services::config as config_service;
use crate::services::storage;

pub struct AppState {
    pub config_path: PathBuf,
    pub log_dir: PathBuf,
    pub data_dir: PathBuf,
    config: RwLock<AppConfig>,
    #[allow(dead_code)] // M5 同步将使用仓库级互斥锁。
    pub repo_locks: RepoLockRegistry,
    pub note_locks: NoteWriteRegistry,
}

impl AppState {
    pub fn initialize(app: &AppHandle) -> Result<Self, AppError> {
        let data_dir = app_data_dir(app)?;
        std::fs::create_dir_all(&data_dir)?;
        let config_path = data_dir.join("config.json");
        let config = config_service::load(&config_path);
        Ok(Self {
            config_path,
            log_dir: data_dir.join("logs"),
            data_dir,
            config: RwLock::new(config),
            repo_locks: RepoLockRegistry::default(),
            note_locks: NoteWriteRegistry::default(),
        })
    }

    pub fn current_config(&self) -> AppConfig {
        self.config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn replace_config(&self, config: AppConfig) {
        *self
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = config;
    }

    pub fn workspace_root(&self) -> Result<WorkspaceRoot, AppError> {
        let config = self.current_config();
        let root = config.workspace_root.ok_or_else(|| {
            AppError::new(ErrorCode::WorkspaceNotConfigured, "请先选择笔记根目录")
        })?;
        WorkspaceRoot::new(Path::new(&root))
    }

    /// 工作区在应用数据目录中的隔离路径，例如 meta、回收站、恢复草稿与搜索索引。
    pub fn workspace_dir(&self, kind: &str, root: &WorkspaceRoot) -> PathBuf {
        storage::workspace_dir(&self.data_dir, kind, root)
    }
}

/// 应用数据目录：默认 %APPDATA%\QuickNote。
/// 测试可通过 QUICKNOTE_CONFIG_DIR 隔离，避免污染真实配置。
pub fn app_data_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    if let Ok(custom) = std::env::var("QUICKNOTE_CONFIG_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let base = app.path().config_dir().map_err(|error| {
        AppError::new(ErrorCode::IoError, "无法获取应用配置目录").with_details(error.to_string())
    })?;
    Ok(base.join("QuickNote"))
}

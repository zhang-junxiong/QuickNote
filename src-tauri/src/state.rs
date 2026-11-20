use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};

use tauri::{AppHandle, Manager};

use crate::domain::dto::AppConfig;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::locks::NoteWriteRegistry;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::lock::RepoLockRegistry;
use crate::services::config as config_service;
use crate::services::storage;

/// 全局快捷键运行时状态；与持久化配置分开，便于启动注册失败时向界面报告原因。
#[derive(Debug, Clone, Default)]
pub struct ShortcutRuntime {
    pub current: Option<String>,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitAck {
    Pending,
    AllReady,
    Blocked,
}

#[derive(Debug, Default)]
struct QuitInner {
    generation: u64,
    pending: BTreeSet<String>,
}

/// 退出协调：向所有编辑窗口请求 flush，全部成功后才真正退出。
/// 任一窗口保存失败或超时都会取消退出，避免丢弃用户内容。
#[derive(Debug, Default)]
pub struct QuitCoordinator {
    inner: Mutex<QuitInner>,
}

impl QuitCoordinator {
    fn lock(&self) -> std::sync::MutexGuard<'_, QuitInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 开始一次退出请求；已有请求进行中时返回 None，避免重复触发。
    pub fn begin<I: IntoIterator<Item = String>>(&self, labels: I) -> Option<u64> {
        let mut inner = self.lock();
        if !inner.pending.is_empty() {
            return None;
        }
        inner.generation += 1;
        inner.pending = labels.into_iter().collect();
        Some(inner.generation)
    }

    /// 窗口完成 flush 后回报。未知 label 或没有进行中的退出请求时忽略。
    pub fn ack(&self, label: &str, success: bool) -> QuitAck {
        let mut inner = self.lock();
        if !inner.pending.contains(label) {
            return QuitAck::Pending;
        }
        inner.pending.remove(label);
        if !success {
            inner.pending.clear();
            return QuitAck::Blocked;
        }
        if inner.pending.is_empty() {
            QuitAck::AllReady
        } else {
            QuitAck::Pending
        }
    }

    /// 超时检查；只有当前代仍等待时才返回 true。
    pub fn timeout(&self, generation: u64) -> bool {
        let mut inner = self.lock();
        if inner.generation == generation && !inner.pending.is_empty() {
            inner.pending.clear();
            true
        } else {
            false
        }
    }
}

pub struct AppState {
    pub config_path: PathBuf,
    pub log_dir: PathBuf,
    pub data_dir: PathBuf,
    config: RwLock<AppConfig>,
    pub shortcut: RwLock<ShortcutRuntime>,
    pub quit: QuitCoordinator,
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
            shortcut: RwLock::new(ShortcutRuntime::default()),
            quit: QuitCoordinator::default(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quit_coordinator_waits_for_all_windows() {
        let coordinator = QuitCoordinator::default();
        let generation = coordinator
            .begin(["main".to_string(), "quick-capture".to_string()])
            .expect("开始退出");
        assert_eq!(coordinator.begin(["main".to_string()]), None);
        assert_eq!(coordinator.ack("main", true), QuitAck::Pending);
        assert_eq!(coordinator.ack("quick-capture", true), QuitAck::AllReady);
        assert!(!coordinator.timeout(generation));
    }

    #[test]
    fn quit_coordinator_blocks_on_failure() {
        let coordinator = QuitCoordinator::default();
        coordinator.begin(["main".to_string(), "quick-capture".to_string()]);
        assert_eq!(coordinator.ack("main", true), QuitAck::Pending);
        assert_eq!(coordinator.ack("quick-capture", false), QuitAck::Blocked);
        assert_eq!(coordinator.ack("main", true), QuitAck::Pending);
    }

    #[test]
    fn quit_coordinator_times_out_only_current_generation() {
        let coordinator = QuitCoordinator::default();
        let first = coordinator.begin(["main".to_string()]).expect("开始退出");
        assert_eq!(coordinator.ack("main", false), QuitAck::Blocked);
        let second = coordinator
            .begin(["main".to_string(), "quick-capture".to_string()])
            .expect("重新开始退出");
        assert!(!coordinator.timeout(first));
        assert!(coordinator.timeout(second));
        assert_eq!(coordinator.ack("main", true), QuitAck::Pending);
    }
}

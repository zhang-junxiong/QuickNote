use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::cloud::CloudService;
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

#[derive(Debug, Default)]
struct SyncFlushInner {
    generation: u64,
    pending: bool,
    success: bool,
}

/// 同步前要求快速窗口 flush 的协调器。主窗口在调用命令前自行 flush。
#[derive(Debug, Default)]
pub struct SyncFlushCoordinator {
    inner: Mutex<SyncFlushInner>,
    cv: Condvar,
}

impl SyncFlushCoordinator {
    pub fn begin(&self) -> u64 {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.generation += 1;
        inner.pending = true;
        inner.success = false;
        inner.generation
    }

    pub fn ack(&self, generation: u64, success: bool) {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.generation == generation && inner.pending {
            inner.pending = false;
            inner.success = success;
            self.cv.notify_all();
        }
    }

    pub fn wait(&self, generation: u64, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while inner.generation == generation && inner.pending {
            let now = Instant::now();
            if now >= deadline {
                inner.pending = false;
                inner.success = false;
                return false;
            }
            let remaining = deadline.saturating_duration_since(now);
            let (next, _) = self
                .cv
                .wait_timeout(inner, remaining)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            inner = next;
        }
        inner.generation == generation && inner.success
    }

    pub fn cancel(&self) {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.pending = false;
        inner.success = false;
        self.cv.notify_all();
    }
}

pub struct AppState {
    pub config_path: PathBuf,
    pub log_dir: PathBuf,
    pub data_dir: PathBuf,
    config: RwLock<AppConfig>,
    pub shortcut: RwLock<ShortcutRuntime>,
    pub quit: QuitCoordinator,
    pub sync_flush: SyncFlushCoordinator,
    pub sync_cancel: Arc<AtomicBool>,
    pub repo_locks: Arc<RepoLockRegistry>,
    pub note_locks: NoteWriteRegistry,
    pub cloud: Arc<CloudService>,
}

impl AppState {
    pub fn initialize(app: &AppHandle) -> Result<Self, AppError> {
        let data_dir = app_data_dir(app)?;
        std::fs::create_dir_all(&data_dir)?;
        let config_path = data_dir.join("config.json");
        let config = config_service::load(&config_path);
        let cloud = Arc::new(CloudService::new(&data_dir)?);
        Ok(Self {
            config_path,
            log_dir: data_dir.join("logs"),
            data_dir,
            config: RwLock::new(config),
            shortcut: RwLock::new(ShortcutRuntime::default()),
            quit: QuitCoordinator::default(),
            sync_flush: SyncFlushCoordinator::default(),
            sync_cancel: Arc::new(AtomicBool::new(false)),
            repo_locks: Arc::new(RepoLockRegistry::default()),
            note_locks: NoteWriteRegistry::default(),
            cloud,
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
    fn sync_flush_waits_for_ack() {
        let coordinator = SyncFlushCoordinator::default();
        let generation = coordinator.begin();
        coordinator.ack(generation, true);
        assert!(coordinator.wait(generation, Duration::from_millis(100)));
        let failed = coordinator.begin();
        coordinator.ack(failed, false);
        assert!(!coordinator.wait(failed, Duration::from_millis(100)));
    }

    #[test]
    fn sync_flush_times_out_when_window_does_not_respond() {
        let coordinator = SyncFlushCoordinator::default();
        let generation = coordinator.begin();
        assert!(!coordinator.wait(generation, Duration::from_millis(50)));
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

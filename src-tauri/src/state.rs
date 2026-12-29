use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::cloud::CloudService;
use crate::domain::dto::{
    AppConfig, ExternalReadingAction, WorkspaceOpenRequest, WorkspaceRecordDto, WorkspaceSyncMode,
};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::locks::NoteWriteRegistry;
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};
use crate::git::lock::RepoLockRegistry;
use crate::services::config as config_service;
use crate::services::storage;
use crate::services::sync_policy::{RemotePermit, SyncPolicy};
use crate::services::workspace as workspace_service;
use crate::services::workspace_registry::WorkspaceRegistry;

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

pub enum QuitReadyAction {
    Exit,
    Install(tokio::sync::oneshot::Sender<()>),
}

#[derive(Debug, Default)]
struct QuitInner {
    generation: u64,
    participants: BTreeSet<String>,
    pending: BTreeSet<String>,
    opening: usize,
    install_ready: Option<tokio::sync::oneshot::Sender<()>>,
}

impl QuitInner {
    fn clear_request(&mut self) {
        self.pending.clear();
        self.participants.clear();
        self.install_ready = None;
    }
}

/// 退出协调：向所有编辑窗口请求 flush，全部成功后才真正退出。
/// 任一窗口保存失败或超时都会取消退出，避免丢弃用户内容。
#[derive(Debug, Default)]
pub struct QuitCoordinator {
    inner: Mutex<QuitInner>,
}

pub struct EditorOpenGuard<'a>(&'a QuitCoordinator);

impl Drop for EditorOpenGuard<'_> {
    fn drop(&mut self) {
        self.0.lock().opening -= 1;
    }
}

impl QuitCoordinator {
    fn lock(&self) -> std::sync::MutexGuard<'_, QuitInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 开始一次退出请求；已有请求进行中时返回 None，避免重复触发。
    pub fn begin<I: IntoIterator<Item = String>>(&self, labels: I) -> Option<u64> {
        self.begin_request(labels, None)
    }

    pub fn begin_install(
        &self,
        labels: Vec<String>,
    ) -> Option<(u64, tokio::sync::oneshot::Receiver<()>)> {
        if labels.is_empty() {
            return None;
        }
        let (ready, receiver) = tokio::sync::oneshot::channel();
        self.begin_request(labels, Some(ready))
            .map(|generation| (generation, receiver))
    }

    fn begin_request(
        &self,
        labels: impl IntoIterator<Item = String>,
        install_ready: Option<tokio::sync::oneshot::Sender<()>>,
    ) -> Option<u64> {
        let mut inner = self.lock();
        if !inner.participants.is_empty() || (install_ready.is_some() && inner.opening != 0) {
            return None;
        }
        inner.generation += 1;
        inner.participants = labels.into_iter().collect();
        inner.pending = inner.participants.clone();
        inner.install_ready = install_ready;
        Some(inner.generation)
    }

    pub fn begin_editor_open(&self) -> Option<EditorOpenGuard<'_>> {
        let mut inner = self.lock();
        if !inner.participants.is_empty() {
            return None;
        }
        inner.opening += 1;
        Some(EditorOpenGuard(self))
    }

    /// 窗口完成 flush 后回报。忽略其他代和非本次参与窗口的回报。
    pub fn ack(&self, generation: u64, label: &str, success: bool) -> QuitAck {
        let mut inner = self.lock();
        if inner.generation != generation || !inner.pending.remove(label) {
            return QuitAck::Pending;
        }
        if !success {
            inner.clear_request();
            return QuitAck::Blocked;
        }
        if inner.pending.is_empty() {
            QuitAck::AllReady
        } else {
            QuitAck::Pending
        }
    }

    pub fn is_active(&self) -> bool {
        !self.lock().participants.is_empty()
    }

    /// 已在创建中的窗口可能晚于退出快照出现；未参与保存的窗口不能被一并关闭。
    pub fn confirm_window_set(
        &self,
        generation: u64,
        labels: &[String],
    ) -> Option<QuitReadyAction> {
        let mut inner = self.lock();
        if inner.generation != generation
            || !inner.pending.is_empty()
            || inner.participants.is_empty()
        {
            return None;
        }
        if labels
            .iter()
            .any(|label| !inner.participants.contains(label))
        {
            inner.clear_request();
            return None;
        }
        Some(match inner.install_ready.take() {
            Some(ready) => QuitReadyAction::Install(ready),
            None => QuitReadyAction::Exit,
        })
    }

    pub fn cancel(&self, generation: u64) -> bool {
        let mut inner = self.lock();
        if inner.generation != generation || inner.participants.is_empty() {
            return false;
        }
        inner.clear_request();
        true
    }

    /// 超时检查；只有当前代仍等待时才返回 true。
    pub fn timeout(&self, generation: u64) -> bool {
        let mut inner = self.lock();
        if inner.generation == generation && !inner.pending.is_empty() {
            inner.clear_request();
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
    workspace_id: Option<String>,
}

/// 同步前要求快速窗口 flush 的协调器。主窗口在调用命令前自行 flush。
#[derive(Debug, Default)]
pub struct SyncFlushCoordinator {
    inner: Mutex<SyncFlushInner>,
    cv: Condvar,
}

impl SyncFlushCoordinator {
    pub fn begin(&self, workspace_id: Option<String>) -> u64 {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.generation += 1;
        inner.pending = true;
        inner.success = false;
        inner.workspace_id = workspace_id;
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

    pub fn cancel_workspace(&self, workspace_id: &str) {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.workspace_id.as_deref() == Some(workspace_id) {
            inner.pending = false;
            inner.success = false;
            self.cv.notify_all();
        }
    }
}

/// 外部文档会话（工作区之外的 Markdown）。
/// 同一文件只允许存在一个会话：再次打开必须复用同一个会话 ID 与窗口。
#[derive(Debug, Clone)]
pub struct ExternalDoc {
    pub path: PathBuf,
    pub window_label: String,
    pub(crate) parent_identity: Option<String>,
    pub(crate) linked: bool,
    pub(crate) pending_anchor: Option<String>,
}

impl ExternalDoc {
    /// 归一化路径键：Windows 下不区分大小写。
    pub fn key(&self) -> String {
        external_path_key(&self.path)
    }

    pub(crate) fn for_window(document: Option<Self>, label: &str) -> Result<Self, AppError> {
        document
            .filter(|document| document.window_label == label)
            .ok_or_else(external_session_ended)
    }
}

fn external_path_key(path: &Path) -> String {
    let display = crate::filesystem::paths::display_path(path);
    if cfg!(windows) {
        display.to_lowercase()
    } else {
        display
    }
}

const MAX_PENDING_READING: usize = 30;

struct PendingReading<T>(VecDeque<(uuid::Uuid, T)>);

impl<T> Default for PendingReading<T> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<T> PendingReading<T> {
    fn enqueue(&mut self, action: T) -> Result<uuid::Uuid, AppError> {
        if self.0.len() >= MAX_PENDING_READING {
            return Err(AppError::invalid_argument(
                "有多项等待的阅读跳转，请稍后重试",
            ));
        }
        let operation = uuid::Uuid::new_v4();
        self.0.push_back((operation, action));
        Ok(operation)
    }

    fn take(&mut self) -> Vec<T> {
        self.0.drain(..).map(|(_, action)| action).collect()
    }

    fn remove(&mut self, operation: uuid::Uuid) -> bool {
        let before = self.0.len();
        self.0.retain(|(token, _)| *token != operation);
        self.0.len() != before
    }
}

struct ExternalDocEntry {
    document: ExternalDoc,
    reading: PendingReading<ExternalReadingAction>,
}

fn external_session_ended() -> AppError {
    AppError::new(ErrorCode::InvalidPath, "外部文档会话已结束或窗口不匹配")
}

#[derive(Debug, Clone)]
pub struct WorkspaceScope {
    pub id: String,
    /// 本机工作区身份对应的 AppData 分区键。
    pub partition: String,
    pub root: WorkspaceRoot,
}

pub struct AppState {
    pub config_path: PathBuf,
    pub log_dir: PathBuf,
    pub data_dir: PathBuf,
    config: RwLock<AppConfig>,
    workspaces: RwLock<WorkspaceRegistry>,
    pub shortcut: RwLock<ShortcutRuntime>,
    pub quit: QuitCoordinator,
    pub sync_flush: SyncFlushCoordinator,
    pub sync_policy: SyncPolicy,
    pub repo_locks: Arc<RepoLockRegistry>,
    pub note_locks: NoteWriteRegistry,
    pub cloud: Arc<CloudService>,
    pub ai: crate::services::ai_runtime::AiRuntime,
    pub(crate) vault: crate::services::vault::Vault,
    pub(crate) agent: crate::commands::agent::AgentAccess,
    pub pending_open_files: Mutex<Vec<String>>,
    pending_note_links: Mutex<PendingReading<WorkspaceOpenRequest>>,
    external_docs: Mutex<HashMap<String, ExternalDocEntry>>,
    pub(crate) external_opening: tokio::sync::Mutex<()>,
}

impl AppState {
    pub fn initialize(app: &AppHandle) -> Result<Self, AppError> {
        let data_dir = app_data_dir(app)?;
        std::fs::create_dir_all(&data_dir)?;
        let config_path = data_dir.join("config.json");
        let mut config = config_service::load(&config_path);
        // 注册表是否已存在决定旧配置的迁移权限：只有旧版无注册表的单根目录
        // 才能把旧路径哈希分区和旧远端视为当前工作区的证据。
        let registry_preexisting = data_dir.join("workspaces.json").exists();
        let workspaces = WorkspaceRegistry::load(&data_dir, config.workspace_root.as_deref())?;

        // 以注册表为准修正旧配置入口，同时把当前工作区写回 `workspace_root`，
        // 保证旧命令与旧前端仍能工作。
        if let Some(current) = workspaces.current() {
            if config.workspace_root.as_deref() != Some(current.root.as_str()) {
                config.workspace_root = Some(current.root.clone());
                if let Err(error) = config_service::save(&config_path, &config) {
                    log::warn!("同步工作区配置失败：{error}");
                }
            }
        }
        // 旧版路径哈希数据可能在任一轮升级中留下来：每次启动都尝试按可核实证据迁移，
        // 迁移中断后可直接重试；归属不明时保留原数据并登记待处理项。
        let records = workspaces.list();
        let candidates = workspaces.migration_candidates();
        migrate_legacy_workspace_data(&data_dir, &candidates, !registry_preexisting);
        // 旧 Gitee 远端只迁移给有证据支持的原工作区；归属不明时保留原配置并要求显式确认。
        let mut migration = config.clone();
        if crate::services::sync::migrate_legacy_gitee(
            &mut migration,
            &records,
            &data_dir,
            !registry_preexisting,
        ) {
            match config_service::save(&config_path, &migration) {
                Ok(()) => config = migration,
                Err(error) => log::warn!("记录 Gitee 远端归属失败：{error}"),
            }
        }
        let cloud = Arc::new(CloudService::new(&data_dir)?);
        let ai = crate::services::ai_runtime::AiRuntime::new(&data_dir)?;
        let sync_policy = SyncPolicy::new(&data_dir);
        Ok(Self {
            config_path,
            log_dir: data_dir.join("logs"),
            data_dir,
            config: RwLock::new(config),
            workspaces: RwLock::new(workspaces),
            shortcut: RwLock::new(ShortcutRuntime::default()),
            quit: QuitCoordinator::default(),
            sync_flush: SyncFlushCoordinator::default(),
            sync_policy,
            repo_locks: Arc::new(RepoLockRegistry::default()),
            note_locks: NoteWriteRegistry::default(),
            cloud,
            ai,
            vault: Default::default(),
            agent: Default::default(),
            pending_open_files: Mutex::new(Vec::new()),
            pending_note_links: Mutex::new(PendingReading::default()),
            external_docs: Mutex::new(HashMap::new()),
            external_opening: tokio::sync::Mutex::new(()),
        })
    }

    pub fn current_config(&self) -> AppConfig {
        self.config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn update_config(
        &self,
        change: impl FnOnce(&mut AppConfig),
    ) -> Result<AppConfig, AppError> {
        let mut current = self
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut next = current.clone();
        change(&mut next);
        config_service::save(&self.config_path, &next)?;
        *current = next.clone();
        Ok(next)
    }

    /// 当前工作区生效的配置。
    /// 旧 Gitee 远端与 PAT 只服务登记它的那个工作区，其他工作区不得继承。
    pub fn effective_config(&self) -> AppConfig {
        let config = self.current_config();
        let current = self.current_workspace_id();
        crate::services::sync::scope_to_workspace(&config, current.as_deref())
    }

    /// 显式来源工作区的生效配置；克隆等跨工作区操作必须使用发起时确认的来源，
    /// 不能读取等待期间的“当前工作区”。
    pub fn effective_config_for(&self, workspace_id: Option<&str>) -> AppConfig {
        let config = self.current_config();
        crate::services::sync::scope_to_workspace(&config, workspace_id)
    }

    pub fn workspace_root(&self) -> Result<WorkspaceRoot, AppError> {
        // 默认入口与显式 UUID 入口必须走同一套身份校验：
        // 注册表中的当前工作区是权威来源，旧的 `workspace_root` 配置不再绕过校验。
        let record = self.current_workspace().ok_or_else(|| {
            AppError::new(ErrorCode::WorkspaceNotConfigured, "请先选择笔记根目录")
        })?;
        self.workspace_root_by_id(&record.id)
    }

    /// 解析显式 workspaceId；未提供时沿用当前工作区，保持旧调用兼容。
    pub fn workspace_root_for(
        &self,
        workspace_id: Option<&str>,
    ) -> Result<WorkspaceRoot, AppError> {
        match workspace_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(id) => self.workspace_root_by_id(id),
            None => self.workspace_root(),
        }
    }

    pub fn workspace_root_by_id(&self, id: &str) -> Result<WorkspaceRoot, AppError> {
        self.workspace_scope_for(Some(id)).map(|scope| scope.root)
    }

    /// 解析工作区身份、根目录与 AppData 分区键。
    /// 所有工作区级数据（草稿、回收站、索引、同步历史、绑定）都使用该身份，
    /// 路径复用不会读取另一个工作区的状态。
    pub fn workspace_scope_for(
        &self,
        workspace_id: Option<&str>,
    ) -> Result<WorkspaceScope, AppError> {
        let record = match workspace_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(id) => self.workspace_verify(id)?,
            None => {
                let current = self.current_workspace().ok_or_else(|| {
                    AppError::new(ErrorCode::WorkspaceNotConfigured, "请先选择笔记根目录")
                })?;
                self.workspace_verify(&current.id)?
            }
        };
        if record.state != "active" {
            return Err(AppError::new(
                ErrorCode::WorkspaceNotFound,
                "工作区目录不可用，请重新定位或选择其他工作区",
            ));
        }
        let root = WorkspaceRoot::new(Path::new(&record.root))?;
        Ok(WorkspaceScope {
            partition: storage::workspace_partition(&record.id),
            id: record.id,
            root,
        })
    }

    pub fn workspace_has_sync_binding(&self, scope: &WorkspaceScope) -> bool {
        self.effective_config_for(Some(&scope.id))
            .gitee_remote_url
            .is_some()
            || self.cloud.get_binding(&scope.partition).is_some()
    }

    pub fn workspace_sync_mode(&self, scope: &WorkspaceScope) -> WorkspaceSyncMode {
        self.sync_policy
            .mode(&scope.partition, self.workspace_has_sync_binding(scope))
    }

    pub fn begin_remote_workspace(
        &self,
        workspace_id: Option<&str>,
        execute: bool,
    ) -> Result<(WorkspaceScope, RemotePermit), AppError> {
        if workspace_id.is_some_and(|id| id.trim().is_empty()) {
            return Err(AppError::invalid_argument("工作区 ID 不能为空"));
        }
        let scope = self.workspace_scope_for(workspace_id)?;
        let permit = self.sync_policy.begin(
            &scope.partition,
            || self.workspace_has_sync_binding(&scope),
            execute,
        )?;
        let current = self.workspace_scope_for(Some(&scope.id))?;
        if current.root.path() != scope.root.path() {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "工作区根目录已变化，请重新开始操作",
            ));
        }
        Ok((current, permit))
    }

    /// 校验工作区目录仍然可用且未被其他目录替换。
    /// 写入口统一使用该函数：旧注册缺少身份字段时在证据充分的前提下完成一次性迁移。
    pub fn workspace_verify(&self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        self.workspaces
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .verify_and_upgrade(id)
    }

    pub fn workspace_record(&self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(id)
    }

    pub fn workspace_records(&self) -> Vec<WorkspaceRecordDto> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .list()
    }

    pub fn workspace_migration_candidates(
        &self,
    ) -> Vec<crate::services::workspace_registry::WorkspaceMigrationCandidate> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .migration_candidates()
    }

    pub fn workspace_legacy_pending(&self) -> Vec<storage::LegacyPendingItem> {
        storage::list_legacy_pending(&self.data_dir)
    }

    /// 用户在设置页显式确认后认领旧版路径哈希数据。
    pub fn claim_workspace_legacy(
        &self,
        path_hash: &str,
        workspace_id: &str,
    ) -> Result<bool, AppError> {
        let record = self.workspace_verify(workspace_id)?;
        let root = WorkspaceRoot::new(Path::new(&record.root))?;
        let expected = storage::workspace_hash_for_path(root.path());
        if expected != path_hash {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "旧版数据路径与目标工作区不一致，已停止认领",
            ));
        }
        let migrated = storage::claim_legacy_partitions(&self.data_dir, workspace_id, root.path())?;
        log::info!("用户确认认领旧版工作区数据");
        Ok(migrated)
    }

    pub fn ignore_workspace_legacy(&self, path_hash: &str) -> Result<(), AppError> {
        storage::ignore_legacy_pending(&self.data_dir, path_hash)
    }

    pub fn current_workspace(&self) -> Option<WorkspaceRecordDto> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .current()
    }

    pub fn current_workspace_id(&self) -> Option<String> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .current_id()
    }

    pub fn workspace_status(&self) -> crate::domain::dto::WorkspaceStatus {
        let mut status = workspace_service::status(&self.current_config());
        if let Some(record) = self.current_workspace() {
            status.id = Some(record.id);
            status.name = Some(record.name);
            status.state = Some(record.state);
            status.root = Some(record.root);
            status.exists = status.state.as_deref() == Some("active");
            status.configured = true;
        }
        status
    }

    /// 指定工作区的状态。命令返回自己操作的那个工作区，而不是当前工作区。
    pub fn workspace_status_for(
        &self,
        record: &WorkspaceRecordDto,
    ) -> crate::domain::dto::WorkspaceStatus {
        crate::domain::dto::WorkspaceStatus {
            configured: true,
            root: Some(record.root.clone()),
            exists: record.state == "active",
            id: Some(record.id.clone()),
            name: Some(record.name.clone()),
            state: Some(record.state.clone()),
        }
    }

    pub fn register_workspace(&self, path: &Path) -> Result<WorkspaceRecordDto, AppError> {
        let record = self
            .workspaces
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .add(path)?;
        self.apply_current_workspace(&record);
        // 新登记的工作区若发现同路径旧数据，只登记待处理，不自动继承。
        migrate_legacy_workspace_data(
            &self.data_dir,
            &self.workspace_migration_candidates(),
            false,
        );
        Ok(record)
    }

    /// Caller holds the workspace's repository lock and remote-operation permit.
    pub(crate) fn install_initial_sync(
        &self,
        workspace_id: &str,
        root: &Path,
        staged: &Path,
        expected_root_identity: &str,
        expected_marker_revision: Option<&str>,
    ) -> Result<(), AppError> {
        let note_lock = self.note_locks.for_path(root);
        let _notes = note_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.workspaces
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .install_initial_sync(
                workspace_id,
                root,
                staged,
                expected_root_identity,
                expected_marker_revision,
            )
    }

    pub fn switch_workspace(&self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        let record = self
            .workspaces
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .switch(id)?;
        self.apply_current_workspace(&record);
        Ok(record)
    }

    pub fn relocate_workspace(
        &self,
        id: &str,
        path: &Path,
    ) -> Result<WorkspaceRecordDto, AppError> {
        let record = self
            .sync_policy
            .while_idle(&storage::workspace_partition(id), || {
                self.workspaces
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .relocate(id, path)
            })?;
        if self
            .current_workspace_id()
            .map(|current| current == id)
            .unwrap_or(false)
        {
            self.apply_current_workspace(&record);
        }
        Ok(record)
    }

    pub fn remove_workspace(&self, id: &str) -> Result<bool, AppError> {
        let removed = self
            .sync_policy
            .while_idle(&storage::workspace_partition(id), || {
                self.workspaces
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(id)
            })?;
        self.sync_config_to_current();
        Ok(removed)
    }

    pub fn delete_workspace(
        &self,
        id: &str,
        expected_root: &str,
        expected_token: &str,
        confirm: bool,
    ) -> Result<crate::services::workspace_registry::WorkspaceDeleteResult, AppError> {
        let result = self
            .sync_policy
            .while_idle(&storage::workspace_partition(id), || {
                self.workspaces
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .delete_permanently(id, expected_root, expected_token, confirm)
            })?;
        self.sync_config_to_current();
        Ok(result)
    }

    pub fn workspace_delete_preview(
        &self,
        id: &str,
    ) -> Result<crate::services::workspace_registry::WorkspaceDeletePreview, AppError> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .delete_preview(id)
    }

    pub fn workspace_for_path(&self, path: &Path) -> Option<WorkspaceRecordDto> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .find_containing(path)
    }

    /// 查找已注册且根目录完全一致的记录。
    pub fn workspace_by_root(&self, path: &Path) -> Option<WorkspaceRecordDto> {
        self.workspaces
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .find_by_root(path)
    }

    pub fn queue_open_files(&self, files: Vec<String>) -> usize {
        let mut pending = self
            .pending_open_files
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for file in files {
            if !pending
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(&file))
            {
                pending.push(file);
            }
        }
        pending.len()
    }

    pub fn take_open_files(&self) -> Vec<String> {
        std::mem::take(
            &mut *self
                .pending_open_files
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        )
    }

    pub(crate) fn queue_note_link(
        &self,
        request: WorkspaceOpenRequest,
    ) -> Result<uuid::Uuid, AppError> {
        self.pending_note_links
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .enqueue(request)
    }

    pub(crate) fn take_note_links(&self) -> Vec<WorkspaceOpenRequest> {
        self.pending_note_links
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }

    pub(crate) fn remove_note_link(&self, operation: uuid::Uuid) -> bool {
        self.pending_note_links
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(operation)
    }

    /// 登记外部文档会话，保留首次打开携带的标题定位。
    pub fn register_external_doc(&self, id: &str, mut document: ExternalDoc) {
        if !document.linked {
            document.parent_identity = document
                .path
                .parent()
                .and_then(|parent| directory_identity(parent).ok());
        }
        self.external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                id.to_string(),
                ExternalDocEntry {
                    document,
                    reading: PendingReading::default(),
                },
            );
    }

    /// 按会话 ID 取外部文档。
    pub fn external_doc(&self, id: &str) -> Option<ExternalDoc> {
        self.external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(id)
            .map(|entry| entry.document.clone())
    }

    pub(crate) fn external_doc_for_window(
        &self,
        id: &str,
        label: &str,
    ) -> Result<ExternalDoc, AppError> {
        ExternalDoc::for_window(self.external_doc(id), label)
    }

    pub(crate) fn external_doc_by_window(&self, label: &str) -> Option<(String, ExternalDoc)> {
        let documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut matching = documents
            .iter()
            .filter(|(_, entry)| entry.document.window_label == label);
        let (id, entry) = matching.next()?;
        matching
            .next()
            .is_none()
            .then(|| (id.clone(), entry.document.clone()))
    }

    pub(crate) fn set_external_anchor(
        &self,
        id: &str,
        fragment: Option<String>,
    ) -> Result<(), AppError> {
        let mut documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = documents.get_mut(id).ok_or_else(external_session_ended)?;
        entry.document.pending_anchor = fragment;
        Ok(())
    }

    pub(crate) fn take_external_anchor(
        &self,
        id: &str,
        label: &str,
    ) -> Result<Option<String>, AppError> {
        let mut documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = documents
            .get_mut(id)
            .filter(|entry| entry.document.window_label == label)
            .ok_or_else(external_session_ended)?;
        Ok(entry.document.pending_anchor.take())
    }

    pub(crate) fn queue_external_reading(
        &self,
        id: &str,
        label: &str,
        action: ExternalReadingAction,
    ) -> Result<Option<uuid::Uuid>, AppError> {
        let mut documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        documents
            .get_mut(id)
            .filter(|entry| entry.document.window_label == label)
            .map(|entry| entry.reading.enqueue(action))
            .transpose()
    }

    pub(crate) fn take_external_reading(
        &self,
        id: &str,
        label: &str,
    ) -> Result<Vec<ExternalReadingAction>, AppError> {
        let mut documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = documents
            .get_mut(id)
            .filter(|entry| entry.document.window_label == label)
            .ok_or_else(external_session_ended)?;
        Ok(entry.reading.take())
    }

    pub(crate) fn remove_external_reading(&self, id: &str, operation: uuid::Uuid) -> bool {
        let mut documents = self
            .external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(entry) = documents.get_mut(id) else {
            return false;
        };
        entry.reading.remove(operation)
    }

    /// 按文件路径查找已存在的外部会话：同一文件重复打开必须复用。
    pub fn external_doc_by_path(&self, path: &Path) -> Option<(String, ExternalDoc)> {
        let key = external_path_key(path);
        self.external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .find(|(_, entry)| entry.document.key() == key)
            .map(|(id, entry)| (id.clone(), entry.document.clone()))
    }

    /// 结束外部文档会话。
    pub fn remove_external_doc(&self, id: &str) -> Option<ExternalDoc> {
        self.external_docs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(id)
            .map(|entry| entry.document)
    }

    fn apply_current_workspace(&self, record: &WorkspaceRecordDto) {
        self.agent.revoke();
        self.vault.lock_all();
        if let Err(error) =
            self.update_config(|config| config.workspace_root = Some(record.root.clone()))
        {
            log::warn!("保存当前工作区配置失败：{error}");
        }
    }

    fn sync_config_to_current(&self) {
        self.agent.revoke();
        self.vault.lock_all();
        let current = self.current_workspace();
        if let Err(error) =
            self.update_config(|config| config.workspace_root = current.map(|record| record.root))
        {
            log::warn!("保存工作区配置失败：{error}");
        }
    }

    /// 工作区身份分区路径，例如 meta、回收站、恢复草稿与搜索索引。
    pub fn workspace_dir(&self, kind: &str, partition: &str) -> PathBuf {
        storage::workspace_dir(&self.data_dir, kind, partition)
    }
}

/// 启动/登记时尝试迁移旧路径哈希数据；无法确认归属时只登记待处理入口。
fn migrate_legacy_workspace_data(
    data_dir: &Path,
    candidates: &[crate::services::workspace_registry::WorkspaceMigrationCandidate],
    legacy_creation: bool,
) {
    for record in candidates {
        let root = Path::new(&record.root);
        if !root.is_dir() {
            continue;
        }
        let hash = storage::workspace_hash_for_path(root);
        if !storage::legacy_partition_present(data_dir, &hash) {
            continue;
        }
        if let Some(claim) = storage::legacy_claim(data_dir, &hash) {
            if claim.workspace_id != record.id {
                let _ = storage::record_legacy_pending(
                    data_dir,
                    &hash,
                    root,
                    Some(claim.workspace_id),
                    "旧版数据归属其他已注册或已移除的工作区",
                );
                continue;
            }
            // 自动归属必须沿用首次登记的时间证据逐条目核对；
            // 旧 claim 缺少比较时间时保持待处理，绝不退化成迁移整个分区。
            let result = if claim.evidence.as_deref() == Some("registry-before-legacy-data") {
                storage::migrate_legacy_partitions_evidenced(
                    data_dir,
                    &record.id,
                    root,
                    "registry-before-legacy-data",
                    claim.created_at.as_deref(),
                )
            } else {
                storage::migrate_legacy_partitions(data_dir, &record.id, root, None)
            };
            match result {
                Ok(_) => {
                    if storage::legacy_partition_present(data_dir, &hash) {
                        let _ = storage::record_legacy_pending(
                            data_dir,
                            &hash,
                            root,
                            Some(record.id.clone()),
                            "部分旧版数据归属无法确认；请在设置页确认或忽略",
                        );
                    } else {
                        let _ = storage::remove_legacy_pending(data_dir, &hash);
                    }
                }
                Err(error) => {
                    log::warn!("旧版数据分区迁移未完成：{}", error.message);
                    let _ = storage::record_legacy_pending(
                        data_dir,
                        &hash,
                        root,
                        Some(record.id.clone()),
                        "迁移未完成，可在设置页重试认领",
                    );
                }
            }
            continue;
        }
        if storage::is_legacy_ignored(data_dir, &hash) {
            continue;
        }
        let evidence = storage::legacy_auto_evidence(
            data_dir,
            &hash,
            record.created_at.as_deref(),
            legacy_creation && candidates.len() == 1,
        );
        let Some(evidence) = evidence else {
            let _ = storage::record_legacy_pending(
                data_dir,
                &hash,
                root,
                None,
                "身份无法可靠确认；请在设置页确认是否属于当前工作区",
            );
            continue;
        };
        match storage::migrate_legacy_partitions_evidenced(
            data_dir,
            &record.id,
            root,
            &evidence,
            record.created_at.as_deref(),
        ) {
            Ok(_) => {
                if storage::legacy_partition_present(data_dir, &hash) {
                    let _ = storage::record_legacy_pending(
                        data_dir,
                        &hash,
                        root,
                        Some(record.id.clone()),
                        "部分旧版数据归属无法确认；请在设置页确认或忽略",
                    );
                } else {
                    let _ = storage::remove_legacy_pending(data_dir, &hash);
                }
            }
            Err(error) => {
                log::warn!("旧版数据分区自动迁移失败：{}", error.message);
                let _ = storage::record_legacy_pending(
                    data_dir,
                    &hash,
                    root,
                    Some(record.id.clone()),
                    "自动迁移失败，可在设置页重试认领",
                );
            }
        }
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
    if cfg!(feature = "portable") {
        let base = app.path().local_data_dir().map_err(|error| {
            AppError::new(ErrorCode::IoError, "无法获取本机独立配置目录")
                .with_details(error.to_string())
        })?;
        return Ok(base.join("QuickNote-Portable"));
    }
    let base = app.path().config_dir().map_err(|error| {
        AppError::new(ErrorCode::IoError, "无法获取应用配置目录").with_details(error.to_string())
    })?;
    Ok(base.join("QuickNote"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::dto::{ExternalReadingDirection, ExternalReadingPoint, ReadingTarget};
    use crate::filesystem::paths::display_path;
    use sha2::{Digest, Sha256};

    #[test]
    fn external_reading_queues_are_bounded_and_drained_in_order_per_session() {
        fn session(label: &str) -> ExternalDocEntry {
            ExternalDocEntry {
                document: ExternalDoc {
                    path: PathBuf::from("isolated.md"),
                    window_label: label.to_owned(),
                    parent_identity: Some("isolated".into()),
                    linked: true,
                    pending_anchor: Some("legacy-heading".into()),
                },
                reading: PendingReading::default(),
            }
        }

        let origin = ReadingTarget::External {
            id: uuid::Uuid::new_v4().to_string(),
            point: uuid::Uuid::new_v4().to_string(),
        };
        let mut one = session("external-one");
        let mut two = session("external-two");
        let queued = (0..MAX_PENDING_READING)
            .map(|index| {
                let action = ExternalReadingAction::Link {
                    fragment: Some(format!("heading-{index}")),
                    origin: origin.clone(),
                };
                one.reading.enqueue(action.clone()).unwrap();
                action
            })
            .collect::<Vec<_>>();
        let restore = ExternalReadingAction::Restore {
            point: uuid::Uuid::new_v4().to_string(),
            direction: ExternalReadingDirection::Back,
            origin,
        };
        assert!(one.reading.enqueue(restore.clone()).is_err());
        two.reading.enqueue(restore.clone()).unwrap();

        assert_eq!(one.reading.take(), queued);
        assert!(one.reading.take().is_empty());
        assert_eq!(
            one.document.pending_anchor.as_deref(),
            Some("legacy-heading")
        );
        assert_eq!(two.reading.take(), [restore]);
    }

    #[test]
    fn workspace_reading_retracts_only_undelivered_operation_and_drains_mixed_fifo() {
        let mut pending = PendingReading::<WorkspaceOpenRequest>::default();
        let link = |path: &str| WorkspaceOpenRequest::Link {
            workspace_id: uuid::Uuid::new_v4().to_string(),
            path: path.to_string(),
            fragment: None,
            origin: None,
        };
        let first = link("first.md");
        let restore = WorkspaceOpenRequest::Restore {
            point: uuid::Uuid::new_v4().to_string(),
            direction: ExternalReadingDirection::Forward,
            origin: ExternalReadingPoint {
                id: uuid::Uuid::new_v4().to_string(),
                point: uuid::Uuid::new_v4().to_string(),
            },
        };
        let last = link("last.md");
        let first_operation = pending.enqueue(first.clone()).unwrap();
        let failed_operation = pending.enqueue(first.clone()).unwrap();
        pending.enqueue(restore.clone()).unwrap();
        pending.enqueue(last.clone()).unwrap();
        assert!(pending.remove(failed_operation));
        assert!(!pending.remove(failed_operation));
        assert_eq!(pending.take(), [first, restore, last]);
        assert!(!pending.remove(first_operation));
        assert!(pending.take().is_empty());
        for _ in 0..MAX_PENDING_READING {
            pending.enqueue(link("kept.md")).unwrap();
        }
        assert!(pending.enqueue(link("rejected.md")).is_err());
        assert_eq!(pending.take().len(), MAX_PENDING_READING);
    }

    #[test]
    fn quit_coordinator_waits_for_all_windows() {
        let coordinator = QuitCoordinator::default();
        let generation = coordinator
            .begin(["main".to_string(), "quick-capture".to_string()])
            .expect("开始退出");
        assert_eq!(coordinator.begin(["main".to_string()]), None);
        assert_eq!(coordinator.ack(generation, "main", true), QuitAck::Pending);
        assert_eq!(
            coordinator.ack(generation, "quick-capture", true),
            QuitAck::AllReady
        );
        assert!(!coordinator.timeout(generation));
        assert_eq!(coordinator.begin(["main".to_string()]), None);
    }

    #[test]
    fn quit_coordinator_blocks_on_failure() {
        let coordinator = QuitCoordinator::default();
        let generation = coordinator
            .begin(["main".to_string(), "quick-capture".to_string()])
            .unwrap();
        assert_eq!(coordinator.ack(generation, "main", true), QuitAck::Pending);
        assert_eq!(
            coordinator.ack(generation, "quick-capture", false),
            QuitAck::Blocked
        );
        assert_eq!(coordinator.ack(generation, "main", true), QuitAck::Pending);
        assert!(!coordinator.is_active());
    }

    #[test]
    fn sync_flush_waits_for_ack() {
        let coordinator = SyncFlushCoordinator::default();
        let generation = coordinator.begin(None);
        coordinator.ack(generation, true);
        assert!(coordinator.wait(generation, Duration::from_millis(100)));
        let failed = coordinator.begin(None);
        coordinator.ack(failed, false);
        assert!(!coordinator.wait(failed, Duration::from_millis(100)));
    }

    #[test]
    fn sync_flush_times_out_when_window_does_not_respond() {
        let coordinator = SyncFlushCoordinator::default();
        let generation = coordinator.begin(None);
        assert!(!coordinator.wait(generation, Duration::from_millis(50)));
    }

    #[test]
    fn quit_coordinator_times_out_only_current_generation() {
        let coordinator = QuitCoordinator::default();
        let first = coordinator.begin(["main".to_string()]).expect("开始退出");
        assert_eq!(coordinator.ack(first, "main", false), QuitAck::Blocked);
        let second = coordinator
            .begin(["main".to_string(), "quick-capture".to_string()])
            .expect("重新开始退出");
        assert!(!coordinator.timeout(first));
        assert!(coordinator.timeout(second));
        assert_eq!(coordinator.ack(second, "main", true), QuitAck::Pending);
    }

    #[test]
    fn late_ack_cannot_complete_a_later_quit() {
        let coordinator = QuitCoordinator::default();
        let first = coordinator.begin(["main".to_string()]).unwrap();
        assert!(coordinator.timeout(first));
        let second = coordinator.begin(["main".to_string()]).unwrap();
        assert_eq!(coordinator.ack(first, "main", true), QuitAck::Pending);
        assert_eq!(coordinator.ack(second, "main", true), QuitAck::AllReady);
    }

    #[test]
    fn editor_opened_after_quit_started_blocks_commit() {
        let coordinator = QuitCoordinator::default();
        let generation = coordinator.begin(["main".to_string()]).unwrap();
        assert_eq!(coordinator.ack(generation, "main", true), QuitAck::AllReady);
        assert!(coordinator
            .confirm_window_set(
                generation,
                &["main".to_string(), "external-new".to_string()]
            )
            .is_none());
        assert!(!coordinator.is_active());
    }

    #[test]
    fn update_flush_holds_editing_lock_until_native_install_finishes() {
        let coordinator = QuitCoordinator::default();
        let open = coordinator.begin_editor_open().unwrap();
        assert!(coordinator.begin_install(vec!["main".into()]).is_none());
        drop(open);

        let labels = vec![
            "main".into(),
            "quick-capture".into(),
            "external-proof".into(),
        ];
        let (generation, mut receiver) = coordinator.begin_install(labels.clone()).unwrap();
        assert!(coordinator.begin_editor_open().is_none());
        assert_eq!(coordinator.ack(generation, "main", true), QuitAck::Pending);
        assert!(receiver.try_recv().is_err());
        assert_eq!(
            coordinator.ack(generation, "quick-capture", true),
            QuitAck::Pending
        );
        assert_eq!(
            coordinator.ack(generation, "external-proof", true),
            QuitAck::AllReady
        );
        let Some(QuitReadyAction::Install(ready)) =
            coordinator.confirm_window_set(generation, &labels)
        else {
            panic!("更新应等待安装器，不能执行普通退出");
        };
        ready.send(()).unwrap();
        assert!(receiver.try_recv().is_ok());
        assert!(coordinator.is_active());
        assert!(coordinator.begin_editor_open().is_none());
        assert!(coordinator.cancel(generation));
        assert!(coordinator.begin_editor_open().is_some());
    }

    #[test]
    fn update_flush_rejects_unsaved_window_and_releases_editing_lock() {
        let coordinator = QuitCoordinator::default();
        let (generation, mut receiver) = coordinator.begin_install(vec!["main".into()]).unwrap();
        assert_eq!(coordinator.ack(generation, "main", false), QuitAck::Blocked);
        assert_eq!(
            receiver.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        );
        assert!(!coordinator.is_active());
    }

    /// F01：已有注册表的升级夹具在启动迁移后，正常入口能读到旧的元数据、
    /// 草稿、回收站与云绑定；迁移后源路径哈希数据被清理。
    #[test]
    fn existing_registry_upgrade_migrates_normal_entry_data() {
        let holder = tempfile::tempdir().expect("临时目录");
        let data_dir = holder.path().join("appdata");
        let root = holder.path().join("notes");
        std::fs::create_dir_all(root.join("Inbox")).expect("工作区");
        std::fs::create_dir_all(root.join(".quicknote")).expect("共享目录");
        std::fs::write(
            root.join(".quicknote").join("workspace.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceLineageId": "legacy-lineage",
                "createdAt": "2026-01-01T00:00:00+08:00"
            })
            .to_string(),
        )
        .expect("共享身份");
        std::fs::write(root.join("Inbox").join("旧笔记.md"), "# 旧笔记\n").expect("笔记");
        std::fs::create_dir_all(&data_dir).expect("AppData");
        std::fs::write(
            data_dir.join("workspaces.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaces": [{
                    "id": "legacy-ws-a",
                    "canonicalRoot": display_path(&root),
                    "displayName": "notes",
                    "lineageId": "legacy-lineage",
                    "createdAt": "2026-01-01T00:00:00+08:00"
                }],
                "lastWorkspaceId": "legacy-ws-a"
            })
            .to_string(),
        )
        .expect("注册表");

        let hash = storage::workspace_hash_for_path(&root);
        std::fs::create_dir_all(data_dir.join("workspaces").join(&hash)).expect("元数据目录");
        std::fs::write(
            data_dir.join("workspaces").join(&hash).join("meta.json"),
            "{\"version\":1,\"pinned\":[\"Inbox/旧笔记.md\"],\"recent\":[]}",
        )
        .expect("旧元数据");
        std::fs::create_dir_all(data_dir.join("recovery").join(&hash)).expect("草稿目录");
        let draft_name = {
            let mut hasher = Sha256::new();
            hasher.update("Inbox/旧笔记.md".as_bytes());
            format!("{:x}", hasher.finalize())[..32].to_string()
        };
        std::fs::write(
            data_dir
                .join("recovery")
                .join(&hash)
                .join(format!("{draft_name}.json")),
            "{\"version\":1,\"relativePath\":\"Inbox/旧笔记.md\",\"content\":\"旧草稿内容\",\"baseRevision\":\"abc\",\"savedAt\":\"2026-01-02T00:00:00+08:00\"}",
        )
        .expect("旧草稿");
        std::fs::create_dir_all(data_dir.join("trash").join(&hash).join("entry-1"))
            .expect("旧回收站");
        std::fs::write(
            data_dir
                .join("trash")
                .join(&hash)
                .join("entry-1")
                .join("meta.json"),
            "{\"version\":1,\"trashId\":\"entry-1\",\"originalRelativePath\":\"Inbox/删除了.md\",\"title\":\"删除了\",\"deletedAt\":\"2026-01-01T00:00:00+08:00\",\"size\":4,\"revision\":\"abc\"}",
        )
        .expect("旧回收站元数据");
        std::fs::write(
            data_dir
                .join("trash")
                .join(&hash)
                .join("entry-1")
                .join("content.md"),
            "# 删除\n",
        )
        .expect("旧回收站正文");
        std::fs::create_dir_all(data_dir.join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            data_dir
                .join("cloud")
                .join("bindings")
                .join(format!("{hash}.json")),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceHash": hash,
                "mode": "pat",
                "provider": "gitee",
                "accountId": null,
                "repository": null,
                "remoteUrl": "https://example.com/legacy.git",
                "branch": "main",
                "lastSyncAt": null,
                "createdAt": "2026-01-01T00:00:00+08:00",
                "updatedAt": "2026-01-01T00:00:00+08:00"
            })
            .to_string(),
        )
        .expect("旧绑定");

        let registry = WorkspaceRegistry::load(&data_dir, None).expect("加载注册表");
        let candidates = registry.migration_candidates();
        migrate_legacy_workspace_data(&data_dir, &candidates, false);
        let partition = storage::workspace_partition("legacy-ws-a");
        assert!(data_dir
            .join("workspaces")
            .join(&partition)
            .join("meta.json")
            .exists());
        assert!(data_dir
            .join("recovery")
            .join(&partition)
            .join(format!("{draft_name}.json"))
            .exists());
        assert!(data_dir
            .join("trash")
            .join(&partition)
            .join("entry-1")
            .join("content.md")
            .exists());
        let binding = std::fs::read_to_string(
            data_dir
                .join("cloud")
                .join("bindings")
                .join(format!("{partition}.json")),
        )
        .expect("迁移后绑定");
        assert!(binding.contains(&partition));
        assert!(!data_dir.join("workspaces").join(&hash).exists());
        assert!(storage::list_legacy_pending(&data_dir).is_empty());
    }

    /// F01：混合分区升级时，B 的较新元数据可迁移，但 A 的旧绑定/草稿必须留在源位置
    /// 并出现在正常待处理入口；重启重试也不能把它们自动归给 B。
    #[test]
    fn mixed_age_legacy_partition_stays_pending_through_normal_entry() {
        let holder = tempfile::tempdir().expect("临时目录");
        let data_dir = holder.path().join("appdata");
        let root = holder.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        std::fs::create_dir_all(&data_dir).expect("AppData");
        let hash = storage::workspace_hash_for_path(&root);

        std::fs::create_dir_all(data_dir.join("recovery").join(&hash)).expect("旧草稿目录");
        std::fs::write(
            data_dir.join("recovery").join(&hash).join("draft.json"),
            "{\"relativePath\":\"Inbox/a.md\"}",
        )
        .expect("旧草稿");
        std::fs::create_dir_all(data_dir.join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            data_dir
                .join("cloud")
                .join("bindings")
                .join(format!("{hash}.json")),
            format!("{{\"workspaceHash\":\"{hash}\",\"remoteUrl\":\"https://example.com/a.git\"}}"),
        )
        .expect("旧绑定");

        std::thread::sleep(std::time::Duration::from_millis(2200));
        let created_at = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
        std::thread::sleep(std::time::Duration::from_millis(2200));
        std::fs::create_dir_all(data_dir.join("workspaces").join(&hash)).expect("元数据目录");
        std::fs::write(
            data_dir.join("workspaces").join(&hash).join("meta.json"),
            "{\"version\":1,\"pinned\":[\"Inbox/b.md\"]}",
        )
        .expect("B 的新元数据");

        let candidates = vec![
            crate::services::workspace_registry::WorkspaceMigrationCandidate {
                id: "workspace-b".to_string(),
                root: display_path(&root),
                created_at: Some(created_at.clone()),
            },
        ];
        migrate_legacy_workspace_data(&data_dir, &candidates, false);
        let partition = storage::workspace_partition("workspace-b");
        assert!(data_dir
            .join("workspaces")
            .join(&partition)
            .join("meta.json")
            .exists());
        assert!(!data_dir.join("workspaces").join(&hash).exists());
        assert!(data_dir.join("recovery").join(&hash).exists());
        assert!(data_dir
            .join("cloud")
            .join("bindings")
            .join(format!("{hash}.json"))
            .exists());
        assert!(!data_dir.join("recovery").join(&partition).exists());
        assert!(!data_dir
            .join("cloud")
            .join("bindings")
            .join(format!("{partition}.json"))
            .exists());
        let pending = storage::list_legacy_pending(&data_dir);
        assert!(
            pending.iter().any(|item| item.path_hash == hash
                && item.kinds.contains(&"recovery".to_string())
                && item.kinds.contains(&"cloud-binding".to_string())),
            "旧绑定/草稿必须进入待处理入口"
        );

        // 再次启动：claim 保存的时间证据仍只允许迁移 B 的新条目。
        migrate_legacy_workspace_data(&data_dir, &candidates, false);
        assert!(data_dir.join("recovery").join(&hash).exists());
        assert!(data_dir
            .join("cloud")
            .join("bindings")
            .join(format!("{hash}.json"))
            .exists());
        assert!(!data_dir.join("recovery").join(&partition).exists());
    }

    #[test]
    fn restored_legacy_draft_keeps_original_owner_evidence_across_restarts() {
        use crate::services::recovery;
        use std::time::SystemTime;

        let holder = tempfile::tempdir().expect("临时目录");
        let data_dir = holder.path().join("appdata");
        let root = holder.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = storage::workspace_hash_for_path(&root);
        let registered = SystemTime::now() - Duration::from_secs(60);
        let saved = registered - Duration::from_secs(60);
        let candidates = [
            crate::services::workspace_registry::WorkspaceMigrationCandidate {
                id: "workspace-b".to_string(),
                root: display_path(&root),
                created_at: Some(chrono::DateTime::<chrono::Utc>::from(registered).to_rfc3339()),
            },
        ];
        let relative_path = "Inbox/共享标题.md";
        let bytes = serde_json::json!({
            "version": 1,
            "relativePath": relative_path,
            "content": "A 的旧草稿",
            "baseRevision": "revision-a",
            "savedAt": chrono::DateTime::<chrono::Utc>::from(saved).to_rfc3339(),
        })
        .to_string();
        let source = recovery::draft_path(&data_dir, &hash, relative_path);
        std::fs::create_dir_all(source.parent().expect("旧草稿目录")).expect("创建目录");
        std::fs::write(&source, &bytes).expect("在 B 登记后从备份重写 A 草稿");
        let metadata = std::fs::metadata(&source).expect("草稿元数据");
        assert!(metadata.modified().expect("修改时间") > registered);
        if let Ok(created) = metadata.created() {
            assert!(created > registered);
        }

        let partition = storage::workspace_partition("workspace-b");
        for _ in 0..2 {
            migrate_legacy_workspace_data(&data_dir, &candidates, false);
            assert_eq!(std::fs::read_to_string(&source).expect("旧草稿仍在"), bytes);
            assert!(recovery::get(&data_dir, &partition, relative_path)
                .expect("B 的恢复入口")
                .is_none());
            assert!(storage::list_legacy_pending(&data_dir)
                .iter()
                .any(|item| item.path_hash == hash
                    && item.kinds.iter().any(|kind| kind == "recovery")));
            assert!(storage::legacy_claim(&data_dir, &hash).is_none());
        }
    }
}

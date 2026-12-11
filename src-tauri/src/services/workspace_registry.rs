use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::domain::dto::WorkspaceRecordDto;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, WorkspaceRoot};
#[cfg(test)]
use crate::services::storage;

mod initial_sync;

pub const WORKSPACE_SCHEMA_VERSION: u32 = 1;
pub const SHARED_DIR: &str = ".quicknote";
pub const SHARED_FILE: &str = "workspace.json";

const REGISTRY_FILE: &str = "workspaces.json";

/// 共享身份文件：随 Workspace 目录一起移动/克隆，用于判断两个目录是否属于同一知识库。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedWorkspaceIdentity {
    #[serde(default = "default_schema")]
    pub schema_version: u32,
    pub workspace_lineage_id: String,
    #[serde(default)]
    pub created_at: Option<String>,
}

fn default_schema() -> u32 {
    WORKSPACE_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    pub id: String,
    pub canonical_root: String,
    pub display_name: String,
    #[serde(default)]
    pub lineage_id: Option<String>,
    /// 根目录的物理身份（卷序列号 + 文件索引）。用于识别“同一路径被另一目录替换”。
    #[serde(default)]
    pub root_identity: Option<String>,
    /// 共享身份文件内容指纹。
    #[serde(default)]
    pub identity_fingerprint: Option<String>,
    #[serde(default)]
    pub last_opened_at: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WorkspaceRegistryFile {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    workspaces: Vec<WorkspaceRecord>,
    #[serde(default)]
    last_workspace_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDeletePreview {
    pub id: String,
    pub root: String,
    pub name: String,
    pub markdown_count: u32,
    pub entry_count: u32,
    pub total_bytes: u64,
    /// 绑定目录身份与删除范围的确认令牌，删除时必须原样回传。
    pub delete_token: String,
    pub can_delete: bool,
    pub warnings: Vec<String>,
}

/// 永久删除的完整范围统计（不做截断，扫描即真实删除范围）。
#[derive(Debug, Clone, Default)]
struct DeleteScope {
    entry_count: u32,
    markdown_count: u32,
    total_bytes: u64,
    /// 实际文件清单（相对路径 + 类型 + 大小）的 SHA-256。
    manifest_sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDeleteResult {
    pub id: String,
    pub root: String,
    pub deleted: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMigrationCandidate {
    pub id: String,
    pub root: String,
    pub created_at: Option<String>,
}

pub struct WorkspaceRegistry {
    path: PathBuf,
    data_dir: PathBuf,
    file: WorkspaceRegistryFile,
}

impl WorkspaceRegistry {
    /// 加载注册表。首次运行时从旧 `config.json` 的单根目录迁移为一个本机 Workspace。
    pub fn load(data_dir: &Path, legacy_root: Option<&str>) -> Result<Self, AppError> {
        std::fs::create_dir_all(data_dir)?;
        let path = data_dir.join(REGISTRY_FILE);
        let mut file = match std::fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<WorkspaceRegistryFile>(&text) {
                Ok(file) => file,
                Err(error) => {
                    log::warn!("工作区注册表无法解析，已保留原文件：{error}");
                    let backup = data_dir.join("workspaces.json.corrupt.bak");
                    if !backup.exists() {
                        let _ = std::fs::copy(&path, backup);
                    }
                    WorkspaceRegistryFile::default()
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                WorkspaceRegistryFile::default()
            }
            Err(error) => return Err(error.into()),
        };
        file.schema_version = WORKSPACE_SCHEMA_VERSION;

        if file.workspaces.is_empty() {
            if let Some(root) = legacy_root.map(str::trim).filter(|value| !value.is_empty()) {
                match Self::record_for_root(Path::new(root), None) {
                    Ok(record) => {
                        file.workspaces.push(record);
                        file.last_workspace_id =
                            file.workspaces.first().map(|item| item.id.clone());
                        log::info!("已从旧配置迁移单工作区注册");
                    }
                    Err(error) => {
                        // 旧根目录可能离线；保留注册记录但标记 Missing，等待用户重定位。
                        log::warn!("旧工作区根目录不可用，保留离线注册：{}", error.message);
                        file.workspaces.push(WorkspaceRecord {
                            id: uuid::Uuid::new_v4().to_string(),
                            canonical_root: root.to_string(),
                            display_name: Path::new(root)
                                .file_name()
                                .map(|name| name.to_string_lossy().to_string())
                                .unwrap_or_else(|| root.to_string()),
                            lineage_id: None,
                            root_identity: directory_identity(Path::new(root)),
                            identity_fingerprint: None,
                            last_opened_at: None,
                            created_at: Some(now_iso()),
                        });
                        file.last_workspace_id =
                            file.workspaces.first().map(|item| item.id.clone());
                    }
                }
            }
        }

        if file
            .last_workspace_id
            .as_deref()
            .map(|id| !file.workspaces.iter().any(|item| item.id == id))
            .unwrap_or(true)
        {
            file.last_workspace_id = file.workspaces.first().map(|item| item.id.clone());
        }

        let registry = Self {
            path,
            data_dir: data_dir.to_path_buf(),
            file,
        };
        if !registry.path.exists() && !registry.file.workspaces.is_empty() {
            registry.persist()?;
        }
        Ok(registry)
    }

    fn record_for_root(
        path: &Path,
        preferred_lineage: Option<&str>,
    ) -> Result<WorkspaceRecord, AppError> {
        let root = WorkspaceRoot::new(path)?;
        let identity = ensure_shared_identity(root.path(), preferred_lineage)?;
        Ok(WorkspaceRecord {
            id: uuid::Uuid::new_v4().to_string(),
            canonical_root: display_path(root.path()),
            display_name: root
                .path()
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| display_path(root.path())),
            lineage_id: Some(identity.workspace_lineage_id),
            root_identity: directory_identity(root.path()),
            identity_fingerprint: shared_identity_fingerprint(root.path()),
            last_opened_at: Some(now_iso()),
            created_at: Some(now_iso()),
        })
    }

    fn persist(&self) -> Result<(), AppError> {
        self.persist_file(&self.file)
    }

    fn persist_file(&self, file: &WorkspaceRegistryFile) -> Result<(), AppError> {
        let text = serde_json::to_string_pretty(file).map_err(|error| {
            AppError::internal("工作区注册表序列化失败").with_details(error.to_string())
        })?;
        atomic::write_atomic(&self.path, text.as_bytes())
    }

    pub fn list(&self) -> Vec<WorkspaceRecordDto> {
        let current = self.file.last_workspace_id.clone();
        self.file
            .workspaces
            .iter()
            .map(|record| self.dto(record, current.as_deref()))
            .collect()
    }

    pub fn current_id(&self) -> Option<String> {
        self.file.last_workspace_id.clone()
    }

    /// 供旧 AppData 迁移判断“注册记录是否早于旧数据”的候选列表。
    pub fn migration_candidates(&self) -> Vec<WorkspaceMigrationCandidate> {
        self.file
            .workspaces
            .iter()
            .map(|record| WorkspaceMigrationCandidate {
                id: record.id.clone(),
                root: record.canonical_root.clone(),
                created_at: record.created_at.clone(),
            })
            .collect()
    }

    pub fn current(&self) -> Option<WorkspaceRecordDto> {
        let id = self.file.last_workspace_id.as_deref()?;
        self.file
            .workspaces
            .iter()
            .find(|record| record.id == id)
            .map(|record| self.dto(record, Some(id)))
    }

    pub fn get(&self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        let current = self.file.last_workspace_id.as_deref();
        self.file
            .workspaces
            .iter()
            .find(|record| record.id == id)
            .map(|record| self.dto(record, current))
            .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "工作区不存在或已移除"))
    }

    /// 写入口使用的校验：在确认目录身份的前提下，为旧注册补齐身份字段。
    /// 归属无法确认时停止，不写入任何数据。
    pub fn verify_and_upgrade(&mut self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        let index = self
            .file
            .workspaces
            .iter()
            .position(|record| record.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "工作区不存在或已移除"))?;
        self.upgrade_and_verify(index)
    }

    pub(crate) fn install_initial_sync(
        &mut self,
        workspace_id: &str,
        root: &Path,
        staged: &Path,
        expected_root_identity: &str,
        expected_marker_revision: Option<&str>,
    ) -> Result<(), AppError> {
        let record = self.verify_and_upgrade(workspace_id)?;
        if path_key(Path::new(&record.root)) != path_key(root) {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "工作区目录已变化，请重新生成同步预览",
            ));
        }
        let install = initial_sync::InitialInstall::prepare(root, staged)?;
        let adoption = install.identity().map(|(identity, bytes)| {
            let mut next = self.file.clone();
            let record = next
                .workspaces
                .iter_mut()
                .find(|record| record.id == workspace_id)
                .expect("已验证的工作区仍在注册表中");
            record.lineage_id = Some(identity.workspace_lineage_id.clone());
            record.identity_fingerprint = Some(hash_bytes(bytes));
            next
        });
        install.publish(expected_root_identity, expected_marker_revision, || {
            if let Some(next) = adoption {
                self.persist_file(&next)?;
                self.file = next;
            }
            Ok(())
        })
    }

    fn upgrade_and_verify(&mut self, index: usize) -> Result<WorkspaceRecordDto, AppError> {
        let root = PathBuf::from(&self.file.workspaces[index].canonical_root);
        if !root.is_dir() {
            return Err(AppError::new(
                ErrorCode::WorkspaceNotFound,
                "工作区目录不可用，请重新定位后再打开",
            ));
        }
        let stored_lineage = self.file.workspaces[index].lineage_id.clone();
        let stored_identity = self.file.workspaces[index].root_identity.clone();
        let stored_fingerprint = self.file.workspaces[index].identity_fingerprint.clone();
        let current_identity = directory_identity(&root);
        let shared = read_shared_identity(&root);

        // 已登记 lineage 是权威身份：共享身份文件必须存在且一致。
        let resolved_lineage = match (&stored_lineage, &shared) {
            (Some(expected), Some(identity)) => {
                if &identity.workspace_lineage_id != expected {
                    return Err(AppError::new(
                        ErrorCode::WorkspaceInvalid,
                        "工作区共享身份与注册记录不一致，已停止写入",
                    ));
                }
                Some(expected.clone())
            }
            (Some(_), None) => {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "工作区共享身份文件缺失，已停止写入，请重新定位确认目录",
                ));
            }
            // 旧注册没有 lineage：只有在物理目录身份仍与注册记录一致时才采纳共享身份。
            (None, Some(identity)) => {
                if let Some(expected) = &stored_identity {
                    if current_identity.as_deref() != Some(expected.as_str()) {
                        return Err(AppError::new(
                            ErrorCode::WorkspaceInvalid,
                            "工作区目录已被其他目录替换，请先重新定位",
                        ));
                    }
                }
                Some(identity.workspace_lineage_id.clone())
            }
            // 既无 lineage 也无共享身份：只有物理目录身份仍匹配才允许一次性补齐。
            (None, None) => match (&stored_identity, &current_identity) {
                (Some(expected), Some(current)) if expected == current => None,
                _ => {
                    return Err(AppError::new(
                        ErrorCode::WorkspaceInvalid,
                        "旧版工作区缺少可核验的身份信息，请先重新定位确认目录",
                    ));
                }
            },
        };

        if let Some(expected) = &stored_identity {
            if current_identity.as_deref() != Some(expected.as_str()) {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "工作区目录已被其他目录替换，请先重新定位",
                ));
            }
        }
        if let Some(expected) = &stored_fingerprint {
            if shared_identity_fingerprint(&root).as_deref() != Some(expected.as_str()) {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "工作区共享身份文件已被替换，已停止写入，请先重新定位",
                ));
            }
        }

        let lineage = match resolved_lineage {
            Some(value) => value,
            None => {
                // 物理目录身份匹配，可安全补写共享身份文件。
                ensure_shared_identity(&root, None)?.workspace_lineage_id
            }
        };
        let fingerprint = shared_identity_fingerprint(&root);
        let needs_update = self.file.workspaces[index].lineage_id.as_deref()
            != Some(lineage.as_str())
            || self.file.workspaces[index].root_identity != current_identity
            || self.file.workspaces[index].identity_fingerprint != fingerprint;
        if needs_update {
            let mut next = self.file.clone();
            let record = &mut next.workspaces[index];
            record.lineage_id = Some(lineage);
            record.root_identity = current_identity;
            record.identity_fingerprint = fingerprint;
            self.persist_file(&next)?;
            self.file = next;
        }
        self.get(&self.file.workspaces[index].id)
    }

    /// 查找根目录完全一致的注册记录（大小写不敏感）。
    pub fn find_by_root(&self, path: &Path) -> Option<WorkspaceRecordDto> {
        let key = path_key(path);
        self.file
            .workspaces
            .iter()
            .find(|record| path_key(Path::new(&record.canonical_root)) == key)
            .map(|record| self.dto(record, self.file.last_workspace_id.as_deref()))
    }

    pub fn find_containing(&self, path: &Path) -> Option<WorkspaceRecordDto> {
        let key = path_key(path);
        self.file
            .workspaces
            .iter()
            .filter(|record| is_within(&key, &path_key(Path::new(&record.canonical_root))))
            .max_by_key(|record| record.canonical_root.len())
            .map(|record| self.dto(record, self.file.last_workspace_id.as_deref()))
    }

    pub fn add(&mut self, path: &Path) -> Result<WorkspaceRecordDto, AppError> {
        let root = WorkspaceRoot::new(path)?;
        self.ensure_no_conflict(&root, None)?;
        let record = Self::record_for_root(root.path(), None)?;
        let mut next = self.file.clone();
        next.workspaces.push(record);
        next.last_workspace_id = next.workspaces.last().map(|item| item.id.clone());
        self.persist_file(&next)?;
        self.file = next;
        log::info!("已注册工作区：{}", display_path(root.path()));
        self.current()
            .ok_or_else(|| AppError::internal("工作区注册失败"))
    }

    pub fn switch(&mut self, id: &str) -> Result<WorkspaceRecordDto, AppError> {
        let index = self
            .file
            .workspaces
            .iter()
            .position(|record| record.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "工作区不存在或已移除"))?;
        // 切换是写入口：目录被替换或身份缺失时不得继续使用旧 UUID。
        self.upgrade_and_verify(index)?;
        let mut next = self.file.clone();
        {
            let record = &mut next.workspaces[index];
            record.last_opened_at = Some(now_iso());
        }
        next.last_workspace_id = Some(id.to_string());
        self.persist_file(&next)?;
        self.file = next;
        self.get(id)
    }

    pub fn relocate(&mut self, id: &str, new_path: &Path) -> Result<WorkspaceRecordDto, AppError> {
        let new_root = WorkspaceRoot::new(new_path)?;
        self.ensure_no_conflict(&new_root, Some(id))?;
        let index = self
            .file
            .workspaces
            .iter()
            .position(|record| record.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "工作区不存在或已移除"))?;

        let old_root = PathBuf::from(&self.file.workspaces[index].canonical_root);
        let same_path = path_key(&old_root) == path_key(new_root.path());
        let registered_lineage = self.file.workspaces[index].lineage_id.clone();
        let registered_identity = self.file.workspaces[index].root_identity.clone();
        let old_identity = read_shared_identity(&old_root);
        let new_identity = read_shared_identity(new_root.path());

        // 注册表中的 lineage 是权威身份：原目录不可达时也必须用它核验目标。
        let expected_lineage = registered_lineage.clone().or_else(|| {
            old_identity
                .as_ref()
                .map(|identity| identity.workspace_lineage_id.clone())
        });

        if let Some(expected) = &expected_lineage {
            if let Some(new) = &new_identity {
                if &new.workspace_lineage_id != expected {
                    return Err(AppError::new(
                        ErrorCode::WorkspaceInvalid,
                        "目标目录属于另一个知识库，不能用于重定位当前工作区",
                    ));
                }
            } else if same_path {
                // 同一路径上原身份文件消失，说明目录已被替换。
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "原目录已被其他目录替换，请选择新的工作区目录",
                ));
            }
            // 原目录仍可达时，其身份必须与注册表一致。
            if let Some(old) = &old_identity {
                if &old.workspace_lineage_id != expected {
                    return Err(AppError::new(
                        ErrorCode::WorkspaceInvalid,
                        "原目录身份与注册记录不一致，已停止重定位",
                    ));
                }
            }
        } else if same_path {
            // 旧注册没有 lineage：同路径重定位只有在物理目录身份仍匹配时才可采纳。
            let current_identity = directory_identity(new_root.path());
            let identity_ok = match (&registered_identity, &current_identity) {
                (Some(expected), Some(current)) => expected == current,
                _ => false,
            };
            if !identity_ok {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "旧版工作区缺少可核验的身份信息，请选择新的目录并显式确认",
                ));
            }
        }
        if same_path {
            let expected = self.file.workspaces[index].root_identity.clone();
            let fingerprint = self.file.workspaces[index].identity_fingerprint.clone();
            if expected.is_some()
                && !root_identity_matches(
                    new_root.path(),
                    expected.as_deref(),
                    fingerprint.as_deref(),
                )
            {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "原目录已被其他目录替换，已停止重定位",
                ));
            }
        }

        let identity = ensure_shared_identity(new_root.path(), expected_lineage.as_deref())?;

        // AppData 分区以本机工作区 UUID 为键，重定位不改变 UUID，
        // 因此不需要迁移路径哈希数据，也不会把目标路径上的陈旧绑定带进来。
        let _ = &self.data_dir;

        let mut next = self.file.clone();
        {
            let record = &mut next.workspaces[index];
            record.canonical_root = display_path(new_root.path());
            record.display_name = new_root
                .path()
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| display_path(new_root.path()));
            record.lineage_id = Some(identity.workspace_lineage_id);
            record.root_identity = directory_identity(new_root.path());
            record.identity_fingerprint = shared_identity_fingerprint(new_root.path());
            record.last_opened_at = Some(now_iso());
        }
        self.persist_file(&next)?;
        self.file = next;
        if self.file.last_workspace_id.as_deref() == Some(id) {
            log::info!("当前工作区已重定位：{}", display_path(new_root.path()));
        }
        self.get(id)
    }

    pub fn remove(&mut self, id: &str) -> Result<bool, AppError> {
        let mut next = self.file.clone();
        let before = next.workspaces.len();
        next.workspaces.retain(|record| record.id != id);
        if next.workspaces.len() == before {
            return Err(AppError::new(
                ErrorCode::WorkspaceNotFound,
                "工作区不存在或已移除",
            ));
        }
        if next.last_workspace_id.as_deref() == Some(id) {
            next.last_workspace_id = next.workspaces.first().map(|item| item.id.clone());
        }
        self.persist_file(&next)?;
        self.file = next;
        log::info!("已解除工作区注册（磁盘文件保留）");
        Ok(true)
    }

    pub fn delete_preview(&self, id: &str) -> Result<WorkspaceDeletePreview, AppError> {
        let record = self
            .file
            .workspaces
            .iter()
            .find(|record| record.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "工作区不存在或已移除"))?;
        let root = Path::new(&record.canonical_root);
        let mut warnings = Vec::new();
        let mut can_delete = true;

        if !root.is_dir() {
            can_delete = false;
            warnings.push("工作区目录不存在，无需永久删除".to_string());
        } else {
            // 删除是破坏性操作：预览必须核对注册身份，不能给替代目录签发令牌。
            let shared = read_shared_identity(root);
            let shared_ok = match (record.lineage_id.as_deref(), shared) {
                (Some(expected), Some(identity)) => identity.workspace_lineage_id == expected,
                _ => false,
            };
            if !shared_ok {
                can_delete = false;
                warnings.push("工作区身份缺失或与注册记录不一致，已停止删除预览".to_string());
            } else if !root_identity_matches(
                root,
                record.root_identity.as_deref(),
                record.identity_fingerprint.as_deref(),
            ) {
                can_delete = false;
                warnings.push("工作区目录已被其他目录替换，已停止删除预览".to_string());
            }
        }
        if is_dangerous_root(root) {
            can_delete = false;
            warnings.push("该目录属于系统或用户受保护目录，禁止永久删除".to_string());
        }
        if is_reparse_point(root) {
            can_delete = false;
            warnings.push("工作区根目录是链接或重解析点，禁止永久删除".to_string());
        }
        let key = path_key(root);
        if self.file.workspaces.iter().any(|other| {
            other.id != id && is_within(&path_key(Path::new(&other.canonical_root)), &key)
        }) {
            can_delete = false;
            warnings.push("存在嵌套的其他工作区注册，禁止永久删除".to_string());
        }

        let scope = if can_delete {
            match complete_delete_scope(root) {
                Ok(scope) => scope,
                Err(error) => {
                    can_delete = false;
                    warnings.push(error.message);
                    DeleteScope::default()
                }
            }
        } else {
            DeleteScope::default()
        };
        let token = delete_token(
            &record.canonical_root,
            directory_identity(root),
            shared_identity_fingerprint(root),
            &scope,
        );

        Ok(WorkspaceDeletePreview {
            id: record.id.clone(),
            root: record.canonical_root.clone(),
            name: record.display_name.clone(),
            markdown_count: scope.markdown_count,
            entry_count: scope.entry_count,
            total_bytes: scope.total_bytes,
            delete_token: token,
            can_delete,
            warnings,
        })
    }

    /// 永久删除受控目录。确认必须绑定预览时的目录身份与删除范围。
    pub fn delete_permanently(
        &mut self,
        id: &str,
        expected_root: &str,
        expected_token: &str,
        confirm: bool,
    ) -> Result<WorkspaceDeleteResult, AppError> {
        if !confirm {
            return Err(AppError::invalid_argument("永久删除需要二次确认"));
        }
        let preview = self.delete_preview(id)?;
        if !preview.can_delete {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                preview
                    .warnings
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "当前工作区不能永久删除".to_string()),
            ));
        }
        if path_key(Path::new(&preview.root)) != path_key(Path::new(expected_root)) {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "目标目录在确认后发生变化，已停止删除",
            ));
        }
        if expected_token.trim().is_empty() || expected_token.trim() != preview.delete_token {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "目录内容或身份在确认后发生变化，已停止删除，请重新预览",
            ));
        }
        std::fs::remove_dir_all(&preview.root).map_err(|error| {
            AppError::new(ErrorCode::IoError, "永久删除工作区失败").with_details(error.to_string())
        })?;
        let mut next = self.file.clone();
        next.workspaces.retain(|record| record.id != id);
        if next.last_workspace_id.as_deref() == Some(id) {
            next.last_workspace_id = next.workspaces.first().map(|item| item.id.clone());
        }
        self.persist_file(&next)?;
        self.file = next;
        log::warn!("工作区目录已永久删除（远端仓库未受影响）");
        Ok(WorkspaceDeleteResult {
            id: id.to_string(),
            root: preview.root,
            deleted: true,
            warnings: preview.warnings,
        })
    }

    fn ensure_no_conflict(
        &self,
        root: &WorkspaceRoot,
        ignore_id: Option<&str>,
    ) -> Result<(), AppError> {
        let key = path_key(root.path());
        for record in &self.file.workspaces {
            if ignore_id.map(|id| record.id == id).unwrap_or(false) {
                continue;
            }
            let existing = path_key(Path::new(&record.canonical_root));
            if existing == key || is_within(&key, &existing) || is_within(&existing, &key) {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "该目录与已注册工作区相同、互为别名或存在父子重叠",
                ));
            }
        }
        Ok(())
    }

    fn dto(&self, record: &WorkspaceRecord, current: Option<&str>) -> WorkspaceRecordDto {
        let exists = Path::new(&record.canonical_root).is_dir();
        WorkspaceRecordDto {
            id: record.id.clone(),
            root: record.canonical_root.clone(),
            name: record.display_name.clone(),
            state: if exists { "active" } else { "missing" }.to_string(),
            lineage_id: record.lineage_id.clone(),
            last_opened_at: record.last_opened_at.clone(),
            is_current: current == Some(record.id.as_str()),
        }
    }
}

fn read_shared_identity(root: &Path) -> Option<SharedWorkspaceIdentity> {
    let path = root.join(SHARED_DIR).join(SHARED_FILE);
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// 共享身份文件内容指纹，用于识别身份文件被替换的情况。
fn shared_identity_fingerprint(root: &Path) -> Option<String> {
    let path = root.join(SHARED_DIR).join(SHARED_FILE);
    let bytes = std::fs::read(path).ok()?;
    Some(hash_bytes(&bytes))
}

/// 目录的物理身份。Windows 使用创建时间（稳定 API）。
/// 注意：不能用目录的最后写入时间——增删目录内的文件就会改变它，
/// 会把正常的内容变化误判成“目录被其他目录替换”。
fn directory_identity(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        Some(format!("win:{}", metadata.creation_time()))
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("unix:{}:{}", metadata.ino(), metadata.dev()))
    }
}

/// 目录身份是否仍然匹配注册记录：物理身份 + 共享身份文件指纹。
fn root_identity_matches(root: &Path, expected: Option<&str>, fingerprint: Option<&str>) -> bool {
    if let Some(expected) = expected {
        match directory_identity(root) {
            Some(current) if current == expected => {}
            _ => return false,
        }
    }
    if let Some(fingerprint) = fingerprint {
        match shared_identity_fingerprint(root) {
            Some(current) if current == fingerprint => {}
            _ => return false,
        }
    }
    true
}

fn hash_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// 统计完整删除范围。超过上限、存在无法读取或无法核实的条目时视为预览不完整，拒绝删除。
/// 清单按相对路径、类型与大小生成 SHA-256，等量重命名也会使旧令牌失效。
fn complete_delete_scope(root: &Path) -> Result<DeleteScope, AppError> {
    complete_delete_scope_with(root, &mut |dir| std::fs::read_dir(dir))
}

fn complete_delete_scope_with(
    root: &Path,
    reader: &mut dyn FnMut(&Path) -> std::io::Result<std::fs::ReadDir>,
) -> Result<DeleteScope, AppError> {
    use sha2::{Digest, Sha256};

    const MAX_SCOPE_ENTRIES: u32 = 200_000;
    let mut scope = DeleteScope::default();
    let mut manifest: Vec<(String, bool, u64)> = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = reader(&dir).map_err(|error| {
            AppError::new(ErrorCode::IoError, "无法读取待删除目录，删除预览不完整")
                .with_details(error.to_string())
        })?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                AppError::new(ErrorCode::IoError, "无法枚举待删除目录条目，删除预览不完整")
                    .with_details(error.to_string())
            })?;
            scope.entry_count = scope.entry_count.saturating_add(1);
            if scope.entry_count > MAX_SCOPE_ENTRIES {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "目录条目过多，删除预览不完整，已停止操作",
                ));
            }
            let path = entry.path();
            let relative = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let file_type = entry.file_type().map_err(|error| {
                AppError::new(ErrorCode::IoError, "无法确认待删除条目类型，删除预览不完整")
                    .with_details(error.to_string())
            })?;
            if file_type.is_symlink() {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    format!("目录包含链接条目，删除预览无法核实完整范围：{relative}"),
                ));
            }
            if file_type.is_dir() {
                manifest.push((relative, true, 0));
                stack.push(path);
                continue;
            }
            if !file_type.is_file() {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    format!("目录包含特殊条目，删除预览无法核实完整范围：{relative}"),
                ));
            }
            if is_markdown_name(
                &path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_default(),
            ) {
                scope.markdown_count = scope.markdown_count.saturating_add(1);
            }
            let metadata = entry.metadata().map_err(|error| {
                AppError::new(ErrorCode::IoError, "无法读取待删除文件信息，删除预览不完整")
                    .with_details(error.to_string())
            })?;
            let size = metadata.len();
            scope.total_bytes = scope.total_bytes.saturating_add(size);
            manifest.push((relative, false, size));
        }
    }
    manifest.sort_by(|left, right| {
        left.0
            .to_lowercase()
            .cmp(&right.0.to_lowercase())
            .then(left.0.cmp(&right.0))
    });
    let mut hasher = Sha256::new();
    for (relative, is_dir, size) in manifest {
        hasher.update(relative.to_lowercase().as_bytes());
        hasher.update([0u8]);
        hasher.update([if is_dir { b'd' } else { b'f' }]);
        hasher.update([0u8]);
        hasher.update(size.to_le_bytes());
        hasher.update(b"\n");
    }
    scope.manifest_sha256 = format!("{:x}", hasher.finalize());
    Ok(scope)
}

/// 确认令牌：绑定根路径、目录物理身份、共享身份指纹与完整文件清单。
fn delete_token(
    root: &str,
    identity: Option<String>,
    fingerprint: Option<String>,
    scope: &DeleteScope,
) -> String {
    let payload = format!(
        "{}|{}|{}|{}|{}|{}|{}",
        path_key(Path::new(root)),
        identity.unwrap_or_default(),
        fingerprint.unwrap_or_default(),
        scope.entry_count,
        scope.markdown_count,
        scope.total_bytes,
        scope.manifest_sha256
    );
    hash_bytes(payload.as_bytes())
}

fn ensure_shared_identity(
    root: &Path,
    preferred_lineage: Option<&str>,
) -> Result<SharedWorkspaceIdentity, AppError> {
    let dir = root.join(SHARED_DIR);
    let path = dir.join(SHARED_FILE);
    if path.exists() {
        let text = std::fs::read_to_string(&path)?;
        let identity = serde_json::from_str::<SharedWorkspaceIdentity>(&text).map_err(|error| {
            AppError::new(ErrorCode::WorkspaceInvalid, "共享工作区身份文件无法解析")
                .with_details(error.to_string())
        })?;
        return Ok(identity);
    }
    let identity = SharedWorkspaceIdentity {
        schema_version: WORKSPACE_SCHEMA_VERSION,
        workspace_lineage_id: preferred_lineage
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        created_at: Some(now_iso()),
    };
    std::fs::create_dir_all(&dir)?;
    let text = serde_json::to_string_pretty(&identity).map_err(|error| {
        AppError::internal("共享工作区身份序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&path, text.as_bytes())?;
    Ok(identity)
}

fn path_key(path: &Path) -> String {
    display_path(path)
        .trim_end_matches(['\\', '/'])
        .to_lowercase()
}

fn is_within(child: &str, parent: &str) -> bool {
    child == parent
        || child
            .strip_prefix(parent)
            .map(|rest| rest.starts_with('\\') || rest.starts_with('/'))
            .unwrap_or(false)
}

fn is_markdown_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn is_dangerous_root(root: &Path) -> bool {
    let key = path_key(root);
    if key.is_empty() || key == "c:" || key.ends_with(':') {
        return true;
    }
    if key.starts_with("\\\\") && key.matches('\\').count() <= 3 {
        return true;
    }
    let protected = [
        std::env::var("USERPROFILE").ok(),
        std::env::var("APPDATA").ok(),
        std::env::var("LOCALAPPDATA").ok(),
        std::env::var("ProgramFiles").ok(),
        std::env::var("WINDIR").ok(),
    ];
    protected
        .into_iter()
        .flatten()
        .any(|value| path_key(Path::new(&value)) == key)
}

#[cfg(windows)]
fn is_reparse_point(root: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    std::fs::symlink_metadata(root)
        .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn is_reparse_point(root: &Path) -> bool {
    std::fs::symlink_metadata(root)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
}

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace_dir(parent: &Path, name: &str) -> PathBuf {
        let dir = parent.join(name);
        std::fs::create_dir_all(&dir).expect("创建目录");
        dir
    }

    #[test]
    fn migrates_legacy_single_root_once() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let first =
            WorkspaceRegistry::load(data.path(), Some(&root.to_string_lossy())).expect("加载");
        assert_eq!(first.list().len(), 1);
        assert_eq!(
            first.list()[0].root,
            display_path(&root.canonicalize().unwrap())
        );
        let id = first.current_id().expect("当前工作区");

        let second =
            WorkspaceRegistry::load(data.path(), Some(&root.to_string_lossy())).expect("重载");
        assert_eq!(second.list().len(), 1);
        assert_eq!(second.current_id().as_deref(), Some(id.as_str()));
        assert!(root.join(SHARED_DIR).join(SHARED_FILE).exists());
    }

    #[test]
    fn keeps_offline_legacy_root_as_missing() {
        let data = tempfile::tempdir().expect("数据目录");
        let missing = data.path().join("removed-notes");
        let registry =
            WorkspaceRegistry::load(data.path(), Some(&missing.to_string_lossy())).expect("加载");
        assert_eq!(registry.list().len(), 1);
        assert_eq!(registry.list()[0].state, "missing");
    }

    #[test]
    fn rejects_duplicate_alias_and_overlapping_roots() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let child = workspace_dir(&root, "child");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        registry.add(&root).expect("注册");
        assert!(registry.add(&root).is_err());
        assert!(registry.add(&child).is_err());
        let alias = parent.path().join("NOTES");
        if alias.exists() {
            assert!(registry.add(&alias).is_err());
        }
    }

    #[test]
    fn same_lineage_copies_keep_independent_local_ids() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let first = workspace_dir(parent.path(), "first");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&first).expect("注册");
        let lineage = record.lineage_id.expect("lineage");

        let second = workspace_dir(parent.path(), "second");
        std::fs::create_dir_all(second.join(SHARED_DIR)).expect("共享目录");
        std::fs::write(
            second.join(SHARED_DIR).join(SHARED_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceLineageId": lineage,
                "createdAt": "2026-11-21T00:00:00Z"
            })
            .to_string(),
        )
        .expect("写身份");
        let second_record = registry.add(&second).expect("注册副本");
        assert_ne!(record.id, second_record.id);
        assert_eq!(second_record.lineage_id.as_deref(), Some(lineage.as_str()));
    }

    fn prepare_initial_sync_clone(staged: &Path, marker: Option<&[u8]>) {
        std::fs::create_dir(staged.join(".git")).expect("暂存 Git 目录");
        std::fs::write(staged.join(".git/HEAD"), "ref: refs/heads/main\n").expect("暂存分支");
        std::fs::create_dir(staged.join("Inbox")).expect("暂存笔记目录");
        std::fs::write(staged.join("Inbox/note.md"), "# 远端笔记").expect("暂存笔记");
        if let Some(bytes) = marker {
            std::fs::create_dir(staged.join(SHARED_DIR)).expect("暂存身份目录");
            std::fs::write(staged.join(SHARED_DIR).join(SHARED_FILE), bytes).expect("暂存身份");
        }
    }

    #[test]
    fn initial_sync_adopts_remote_identity_without_replacing_registered_directory() {
        let fixture = tempfile::tempdir().expect("临时目录");
        let data = workspace_dir(fixture.path(), "data");
        let root = workspace_dir(fixture.path(), "local");
        let staged = workspace_dir(fixture.path(), "staged");
        let marker = br#"{"schemaVersion":1,"workspaceLineageId":"remote-notebook"}"#;
        prepare_initial_sync_clone(&staged, Some(marker));
        let mut registry = WorkspaceRegistry::load(&data, None).expect("加载");
        let initial = registry.add(&root).expect("注册");
        let identity = crate::filesystem::paths::directory_identity(&root).expect("物理身份");
        let placeholder = shared_identity_fingerprint(&root).expect("占位标记");

        registry
            .install_initial_sync(&initial.id, &root, &staged, &identity, Some(&placeholder))
            .expect("安装远端副本");

        assert_eq!(
            crate::filesystem::paths::directory_identity(&root).expect("原工作区未替换"),
            identity
        );
        assert_eq!(
            std::fs::read(root.join(SHARED_DIR).join(SHARED_FILE)).expect("读取共享标记"),
            marker
        );
        assert_eq!(
            std::fs::read_to_string(root.join("Inbox/note.md")).expect("读取远端笔记"),
            "# 远端笔记"
        );
        assert!(root.join(".git/HEAD").is_file());
        let mut reloaded = WorkspaceRegistry::load(&data, None).expect("重载注册表");
        let verified = reloaded.verify_and_upgrade(&initial.id).expect("核对身份");
        assert_eq!(verified.id, initial.id);
        assert_eq!(verified.root, initial.root);
        assert_eq!(verified.lineage_id.as_deref(), Some("remote-notebook"));
    }

    #[test]
    fn initial_sync_from_legacy_remote_preserves_local_identity() {
        let fixture = tempfile::tempdir().expect("临时目录");
        let data = workspace_dir(fixture.path(), "data");
        let root = workspace_dir(fixture.path(), "local");
        let staged = workspace_dir(fixture.path(), "staged");
        prepare_initial_sync_clone(&staged, None);
        let mut registry = WorkspaceRegistry::load(&data, None).expect("加载");
        let initial = registry.add(&root).expect("注册");
        let identity = crate::filesystem::paths::directory_identity(&root).expect("物理身份");
        let placeholder = shared_identity_fingerprint(&root).expect("占位标记");

        registry
            .install_initial_sync(&initial.id, &root, &staged, &identity, Some(&placeholder))
            .expect("安装没有共享身份的远端副本");

        assert_eq!(shared_identity_fingerprint(&root), Some(placeholder));
        assert_eq!(
            registry.verify_and_upgrade(&initial.id).unwrap().lineage_id,
            initial.lineage_id
        );
    }

    #[test]
    fn initial_sync_rolls_back_if_registry_cannot_be_persisted() {
        let fixture = tempfile::tempdir().expect("临时目录");
        let data = workspace_dir(fixture.path(), "data");
        let root = workspace_dir(fixture.path(), "local");
        let staged = workspace_dir(fixture.path(), "staged");
        let marker = br#"{"schemaVersion":1,"workspaceLineageId":"remote-notebook"}"#;
        prepare_initial_sync_clone(&staged, Some(marker));
        let mut registry = WorkspaceRegistry::load(&data, None).expect("加载");
        let initial = registry.add(&root).expect("注册");
        let identity = crate::filesystem::paths::directory_identity(&root).expect("物理身份");
        let placeholder = shared_identity_fingerprint(&root).expect("占位标记");
        registry.path = workspace_dir(fixture.path(), "held-registry");

        let error = registry
            .install_initial_sync(&initial.id, &root, &staged, &identity, Some(&placeholder))
            .expect_err("注册表路径被目录占用");

        assert_eq!(error.code, ErrorCode::IoError);
        assert_eq!(shared_identity_fingerprint(&root), Some(placeholder));
        assert!(!root.join(".git").exists());
        assert!(!root.join("Inbox").exists());
        assert!(staged.join("Inbox/note.md").is_file());
        assert_eq!(
            registry.verify_and_upgrade(&initial.id).unwrap().lineage_id,
            initial.lineage_id
        );
    }

    #[test]
    fn hide_missing_state_and_remove_keeps_disk() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        registry.remove(&record.id).expect("移除");
        assert!(root.join("a.md").exists());
        assert!(registry.list().is_empty());
    }

    /// F01：AppData 分区以本机 UUID 为键，重定位不迁移路径哈希数据，
    /// 目标路径上的陈旧绑定也不会被带入。
    #[test]
    fn relocate_keeps_identity_partition_and_ignores_stale_target_data() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let old = workspace_dir(parent.path(), "old");
        let new = workspace_dir(parent.path(), "new");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&old).expect("注册");
        let partition = storage::workspace_partition(&record.id);
        std::fs::create_dir_all(data.path().join("workspaces").join(&partition)).expect("身份分区");
        std::fs::write(
            data.path()
                .join("workspaces")
                .join(&partition)
                .join("meta.json"),
            "{\"pinned\":[\"a.md\"]}",
        )
        .expect("写元数据");

        // 目标路径存在旧版路径哈希绑定，但源工作区没有绑定。
        let stale_hash = storage::workspace_hash_for_path(&new);
        std::fs::create_dir_all(data.path().join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            data.path()
                .join("cloud")
                .join("bindings")
                .join(format!("{stale_hash}.json")),
            format!(
                "{{\"workspaceHash\":\"{stale_hash}\",\"remoteUrl\":\"https://example.com/stale.git\"}}"
            ),
        )
        .expect("写陈旧绑定");

        let moved = registry.relocate(&record.id, &new).expect("重定位");
        assert_eq!(moved.id, record.id);
        assert_eq!(moved.lineage_id, record.lineage_id);
        // 身份分区保持不变，没有为新路径产生分区。
        assert!(data
            .path()
            .join("workspaces")
            .join(&partition)
            .join("meta.json")
            .exists());
        let new_hash = storage::workspace_hash_for_path(&new);
        assert!(!data
            .path()
            .join("workspaces")
            .join(&new_hash)
            .join("meta.json")
            .exists());
        // 陈旧绑定仍留在原位，没有被认领为当前工作区的绑定。
        assert!(data
            .path()
            .join("cloud")
            .join("bindings")
            .join(format!("{stale_hash}.json"))
            .exists());
        assert!(!data
            .path()
            .join("cloud")
            .join("bindings")
            .join(format!("{partition}.json"))
            .exists());

        // 重试仍然幂等。
        let again = registry.relocate(&record.id, &new).expect("重复重定位");
        assert_eq!(again.root, moved.root);
    }

    /// F01：解除 A 的注册、移走 A，再在原路径登记独立的 B 时，
    /// B 拥有不同身份分区，无法读取 A 的元数据与绑定。
    #[test]
    fn reusing_workspace_path_does_not_leak_previous_identity_state() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record_a = registry.add(&root).expect("注册 A");
        let partition_a = storage::workspace_partition(&record_a.id);
        std::fs::create_dir_all(data.path().join("workspaces").join(&partition_a))
            .expect("A 元数据分区");
        std::fs::write(
            data.path()
                .join("workspaces")
                .join(&partition_a)
                .join("meta.json"),
            "{\"pinned\":[\"a.md\"]}",
        )
        .expect("写 A 元数据");
        std::fs::create_dir_all(data.path().join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            data.path()
                .join("cloud")
                .join("bindings")
                .join(format!("{partition_a}.json")),
            format!("{{\"workspaceHash\":\"{partition_a}\",\"remoteUrl\":\"https://example.com/a.git\"}}"),
        )
        .expect("写 A 绑定");

        registry.remove(&record_a.id).expect("解除 A 注册");
        let moved = parent.path().join("notes-away");
        std::fs::rename(&root, &moved).expect("移走 A");
        std::fs::create_dir_all(&root).expect("重建原路径");

        let record_b = registry.add(&root).expect("在原路径注册 B");
        assert_ne!(record_a.id, record_b.id);
        assert_ne!(record_a.lineage_id, record_b.lineage_id);
        let partition_b = storage::workspace_partition(&record_b.id);
        assert_ne!(partition_a, partition_b);
        assert!(!data
            .path()
            .join("workspaces")
            .join(&partition_b)
            .join("meta.json")
            .exists());
        assert!(!data
            .path()
            .join("cloud")
            .join("bindings")
            .join(format!("{partition_b}.json"))
            .exists());
        // A 的数据仍在自己的身份分区中，B 无法访问。
        assert!(data
            .path()
            .join("workspaces")
            .join(&partition_a)
            .join("meta.json")
            .exists());
        assert!(data
            .path()
            .join("cloud")
            .join("bindings")
            .join(format!("{partition_a}.json"))
            .exists());
    }

    #[test]
    fn delete_requires_confirmation_matching_root_and_token() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        let preview = registry.delete_preview(&record.id).expect("预览");
        assert!(preview.can_delete);
        assert_eq!(preview.markdown_count, 1);
        assert!(!preview.delete_token.is_empty());
        assert!(registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, false)
            .is_err());
        assert!(registry
            .delete_permanently(&record.id, "C:\\another", &preview.delete_token, true)
            .is_err());
        // 令牌缺失或不匹配时必须拒绝删除。
        assert!(registry
            .delete_permanently(&record.id, &preview.root, "", true)
            .is_err());
        assert!(registry
            .delete_permanently(&record.id, &preview.root, "stale-token", true)
            .is_err());
        assert!(root.exists());
        let result = registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, true)
            .expect("删除");
        assert!(result.deleted);
        assert!(!root.exists());
        assert!(registry.list().is_empty());
    }

    /// F03：预览之后目录被替换或内容变化时，确认必须失败并保留文件。
    #[test]
    fn delete_rejects_changed_directory_identity() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        let preview = registry.delete_preview(&record.id).expect("预览");

        // 预览之后新增文件：删除范围变化，旧令牌失效。
        std::fs::write(root.join("b.md"), "# B").expect("新增笔记");
        assert!(registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, true)
            .is_err());
        assert!(root.join("a.md").exists());
        assert!(root.join("b.md").exists());

        // 目录被整体替换：物理身份与共享身份都不匹配。
        std::fs::remove_dir_all(&root).expect("移除原目录");
        std::fs::create_dir_all(&root).expect("重建目录");
        std::fs::write(root.join("c.md"), "# C").expect("写替身");
        assert!(registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, true)
            .is_err());
        assert!(root.join("c.md").exists());
    }

    /// F01：原目录离线时，重定位必须以注册表中的 lineage 核验目标。
    #[test]
    fn relocate_uses_registered_lineage_when_source_is_offline() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        let registered_lineage = record.lineage_id.clone().expect("lineage");

        // 另一个知识库：lineage 不同。
        let foreign = workspace_dir(parent.path(), "foreign");
        std::fs::create_dir_all(foreign.join(SHARED_DIR)).expect("共享目录");
        std::fs::write(
            foreign.join(SHARED_DIR).join(SHARED_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceLineageId": "another-lineage"
            })
            .to_string(),
        )
        .expect("写身份");

        // 移开原目录使其离线。
        let offline = parent.path().join("notes-offline");
        std::fs::rename(&root, &offline).expect("移开原目录");

        let error = registry
            .relocate(&record.id, &foreign)
            .expect_err("不同 lineage 必须被拒绝");
        assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
        // 注册记录保持不变，仍指向旧路径且保持 Missing 状态。
        let after = registry.get(&record.id).expect("注册记录");
        assert_eq!(after.id, record.id);
        assert_eq!(
            after.lineage_id.as_deref(),
            Some(registered_lineage.as_str())
        );
        assert_eq!(after.state, "missing");

        // 同一 lineage 的副本可以被接受，并继承注册身份。
        let copy = workspace_dir(parent.path(), "copy");
        std::fs::create_dir_all(copy.join(SHARED_DIR)).expect("共享目录");
        std::fs::write(
            copy.join(SHARED_DIR).join(SHARED_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceLineageId": registered_lineage
            })
            .to_string(),
        )
        .expect("写身份");
        let relocated = registry
            .relocate(&record.id, &copy)
            .expect("同 lineage 重定位");
        assert_eq!(relocated.id, record.id);
        assert_eq!(
            relocated.lineage_id.as_deref(),
            Some(registered_lineage.as_str())
        );
        assert_eq!(relocated.state, "active");
    }

    /// F01：目录内容变化不得改变目录身份（否则正常编辑会被误判为目录被替换）。
    #[test]
    fn directory_identity_is_stable_when_contents_change() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");

        // 增删目录内容后身份必须保持一致，工作区仍可切换。
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        assert!(registry.switch(&record.id).is_ok());
        std::fs::remove_file(root.join("a.md")).expect("删除笔记");
        assert!(registry.switch(&record.id).is_ok());
    }

    /// F01：同一路径被另一目录替换后不得继续使用旧注册。
    #[test]
    fn switch_rejects_replaced_directory() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");

        std::fs::remove_dir_all(&root).expect("移除");
        std::fs::create_dir_all(&root).expect("重建");
        std::fs::write(root.join("b.md"), "# B").expect("写替身");
        assert!(registry.switch(&record.id).is_err());
    }

    #[test]
    fn dangerous_roots_are_blocked() {
        assert!(is_dangerous_root(Path::new("C:\\")));
        assert!(!is_dangerous_root(Path::new("C:\\QuickNote-Test")));
    }

    /// F01：旧注册缺少身份字段时，只有共享身份文件可核验才补齐并落盘。
    #[test]
    fn legacy_registration_identity_is_upgraded_with_evidence() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::create_dir_all(root.join(SHARED_DIR)).expect("共享目录");
        std::fs::write(
            root.join(SHARED_DIR).join(SHARED_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaceLineageId": "legacy-lineage"
            })
            .to_string(),
        )
        .expect("写共享身份");
        std::fs::write(
            data.path().join(REGISTRY_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaces": [{
                    "id": "legacy-id",
                    "canonicalRoot": display_path(&root),
                    "displayName": "notes",
                    "lineageId": "legacy-lineage"
                }],
                "lastWorkspaceId": "legacy-id"
            })
            .to_string(),
        )
        .expect("写旧注册表");

        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.verify_and_upgrade("legacy-id").expect("补齐身份");
        assert_eq!(record.lineage_id.as_deref(), Some("legacy-lineage"));
        let stored = registry
            .file
            .workspaces
            .iter()
            .find(|item| item.id == "legacy-id")
            .expect("记录");
        assert!(stored.root_identity.is_some());
        assert!(stored.identity_fingerprint.is_some());

        // 重启后不再要求重新迁移。
        let mut reloaded = WorkspaceRegistry::load(data.path(), None).expect("重载");
        assert!(reloaded.verify_and_upgrade("legacy-id").is_ok());
    }

    /// F01：旧注册没有任何可核验身份时停止写入口，且不改写注册表。
    #[test]
    fn legacy_registration_without_identity_stops_writes() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        std::fs::write(
            data.path().join(REGISTRY_FILE),
            serde_json::json!({
                "schemaVersion": 1,
                "workspaces": [{
                    "id": "legacy-id",
                    "canonicalRoot": display_path(&root),
                    "displayName": "notes"
                }],
                "lastWorkspaceId": "legacy-id"
            })
            .to_string(),
        )
        .expect("写旧注册表");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");

        let error = registry
            .verify_and_upgrade("legacy-id")
            .expect_err("缺少身份必须拒绝写入");
        assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
        assert!(registry
            .file
            .workspaces
            .iter()
            .find(|item| item.id == "legacy-id")
            .expect("记录")
            .lineage_id
            .is_none());
        // 未确认身份时不得向目录写入共享身份文件。
        assert!(!root.join(SHARED_DIR).join(SHARED_FILE).exists());
    }

    /// F03：子目录在枚举后不可读取时，预览必须视为不完整并停止。
    #[test]
    fn delete_scope_stops_when_child_directory_cannot_be_read() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let child = workspace_dir(&root, "child");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        std::fs::write(child.join("b.md"), "# B").expect("写子笔记");

        let mut remove_child = true;
        let mut reader = |dir: &Path| {
            if remove_child && dir == child {
                remove_child = false;
                std::fs::remove_dir_all(&child).expect("移除子目录");
            }
            std::fs::read_dir(dir)
        };
        let error =
            complete_delete_scope_with(&root, &mut reader).expect_err("不可读取子目录时必须停止");
        assert_eq!(error.code, ErrorCode::IoError);

        // 标准预览仍可对完好的目录签发令牌；上述失败不会删除任何文件。
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        let preview = registry.delete_preview(&record.id).expect("预览");
        assert!(preview.can_delete);
        assert!(root.join("a.md").exists());
    }

    /// F03：目录包含链接条目时无法核实真实删除范围，必须拒绝删除。
    #[test]
    fn delete_preview_rejects_directory_with_symlink() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        let outside = workspace_dir(parent.path(), "outside");
        std::fs::write(outside.join("secret.md"), "# Secret").expect("外部文件");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        #[cfg(windows)]
        let link_result =
            std::os::windows::fs::symlink_file(outside.join("secret.md"), root.join("link.md"));
        #[cfg(not(windows))]
        let link_result =
            std::os::unix::fs::symlink(outside.join("secret.md"), root.join("link.md"));
        let Ok(()) = link_result else {
            eprintln!("当前环境不允许创建符号链接，跳过链接预览测试");
            return;
        };

        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");
        let preview = registry.delete_preview(&record.id).expect("预览");
        assert!(!preview.can_delete);
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| warning == "目录包含链接条目，删除预览无法核实完整范围：link.md"),
            "链接应触发范围阻断，实际警告：{:?}",
            preview.warnings
        );
        assert!(registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, true)
            .is_err());
        assert!(root.join("a.md").exists());
        assert!(outside.join("secret.md").exists());
    }

    /// F03：首次预览前目录被替换时必须拒绝签发可删除令牌。
    #[test]
    fn delete_preview_rejects_replaced_directory() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# A").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");

        // 移开原目录并在原路径放入另一目录。
        let moved = parent.path().join("notes-old");
        std::fs::rename(&root, &moved).expect("移开原目录");
        std::fs::create_dir_all(&root).expect("重建目录");
        std::fs::write(root.join("fake.md"), "# Fake").expect("写替身");

        let preview = registry.delete_preview(&record.id).expect("预览");
        assert!(!preview.can_delete);
        assert!(preview
            .warnings
            .iter()
            .any(|warning| warning.contains("替换") || warning.contains("身份")));
        assert!(registry
            .delete_permanently(&record.id, &preview.root, &preview.delete_token, true)
            .is_err());
        // 被拒绝时两个目录的文件都保留。
        assert!(root.join("fake.md").exists());
        assert!(moved.join("a.md").exists());
    }

    /// F03：预览后等量重命名（条目数与字节数不变）必须让旧令牌失效。
    #[test]
    fn delete_token_invalidated_by_equal_size_rename() {
        let data = tempfile::tempdir().expect("数据目录");
        let parent = tempfile::tempdir().expect("父目录");
        let root = workspace_dir(parent.path(), "notes");
        std::fs::write(root.join("a.md"), "# same").expect("写笔记");
        let mut registry = WorkspaceRegistry::load(data.path(), None).expect("加载");
        let record = registry.add(&root).expect("注册");

        let first = registry.delete_preview(&record.id).expect("首次预览");
        assert!(first.can_delete);
        std::fs::rename(root.join("a.md"), root.join("renamed.md")).expect("重命名");
        let second = registry.delete_preview(&record.id).expect("再次预览");
        assert_eq!(first.entry_count, second.entry_count);
        assert_eq!(first.total_bytes, second.total_bytes);
        assert_ne!(first.delete_token, second.delete_token);
        assert!(registry
            .delete_permanently(&record.id, &first.root, &first.delete_token, true)
            .is_err());
        assert!(root.join("renamed.md").exists());
    }
}

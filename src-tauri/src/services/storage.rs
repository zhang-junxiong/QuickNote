use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::display_path;

use super::recovery;

/// 旧版按物理路径哈希划分 AppData 的键。只用于迁移旧数据与识别旧绑定，
/// 不再用于新数据的分区，避免同一路径被另一工作区复用时读取旧状态。
pub fn workspace_hash_for_path(path: &Path) -> String {
    let normalized = display_path(path).to_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    digest[..16].to_string()
}

/// 本机工作区身份对应的数据分区键。UUID 在注册时生成，重定位后保持不变，
/// 而同一路径上的另一个工作区拥有不同 UUID，因此不会复用旧状态。
pub fn workspace_partition(workspace_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"quicknote-workspace-id:");
    hasher.update(workspace_id.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    format!("ws-{}", &digest[..32])
}

/// 应用数据下的工作区分区目录，例如 `%APPDATA%\QuickNote\trash\ws-<identity>`。
pub fn workspace_dir(data_dir: &Path, kind: &str, partition: &str) -> PathBuf {
    data_dir.join(kind).join(partition)
}

const CLAIMS_FILE: &str = "partition-claims.json";
const PENDING_FILE: &str = "legacy-pending.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPartitionClaim {
    pub workspace_id: String,
    /// pending / completed
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub evidence: Option<String>,
    /// 自动归属时使用的注册记录时间；重试时仍按同一时间逐条目核对，
    /// 不能因为某次迁移把部分条目写新就扩大自动认领范围。
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum StoredClaim {
    /// 第三轮写入的旧格式：只记录 owner。
    Owner(String),
    Detail(LegacyPartitionClaim),
}

fn stored_claim(value: StoredClaim) -> LegacyPartitionClaim {
    match value {
        StoredClaim::Owner(workspace_id) => LegacyPartitionClaim {
            workspace_id,
            status: "pending".to_string(),
            evidence: None,
            created_at: None,
            path: None,
            updated_at: None,
        },
        StoredClaim::Detail(claim) => claim,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PartitionClaims {
    #[serde(default)]
    claims: std::collections::BTreeMap<String, StoredClaim>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPendingItem {
    pub path_hash: String,
    pub path: String,
    pub kinds: Vec<String>,
    pub entry_count: u64,
    pub bytes: u64,
    pub recorded_owner: Option<String>,
    pub reason: String,
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PendingItem {
    #[serde(default)]
    path: String,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    recorded_owner: Option<String>,
    #[serde(default)]
    ignored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PendingFile {
    #[serde(default)]
    items: std::collections::BTreeMap<String, PendingItem>,
}

fn claims_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CLAIMS_FILE)
}

fn pending_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PENDING_FILE)
}

fn load_claims(data_dir: &Path) -> PartitionClaims {
    std::fs::read_to_string(claims_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_claims(data_dir: &Path, claims: &PartitionClaims) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(claims).map_err(|error| {
        AppError::internal("分区归属记录序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&claims_path(data_dir), text.as_bytes())
}

fn load_pending(data_dir: &Path) -> PendingFile {
    std::fs::read_to_string(pending_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_pending(data_dir: &Path, pending: &PendingFile) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(pending).map_err(|error| {
        AppError::internal("旧版数据待处理记录序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&pending_path(data_dir), text.as_bytes())
}

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

type LegacyEntry = (PathBuf, PathBuf, bool);

/// 旧路径哈希分区对应的已知数据路径。
fn legacy_entries(data_dir: &Path, legacy_hash: &str, partition: &str) -> Vec<LegacyEntry> {
    vec![
        (
            data_dir.join("index").join(format!("{legacy_hash}.json")),
            data_dir.join("index").join(format!("{partition}.json")),
            false,
        ),
        (
            data_dir
                .join("sync")
                .join(format!("{legacy_hash}-history.json")),
            data_dir
                .join("sync")
                .join(format!("{partition}-history.json")),
            false,
        ),
        (
            data_dir
                .join("sync")
                .join(format!("{legacy_hash}-resolutions.json")),
            data_dir
                .join("sync")
                .join(format!("{partition}-resolutions.json")),
            false,
        ),
        (
            data_dir.join("workspaces").join(legacy_hash),
            data_dir.join("workspaces").join(partition),
            true,
        ),
        (
            data_dir.join("trash").join(legacy_hash),
            data_dir.join("trash").join(partition),
            true,
        ),
        (
            data_dir.join("recovery").join(legacy_hash),
            data_dir.join("recovery").join(partition),
            true,
        ),
        (
            data_dir.join("sync").join("backups").join(legacy_hash),
            data_dir.join("sync").join("backups").join(partition),
            true,
        ),
    ]
}

fn legacy_record_collections(data_dir: &Path, legacy_hash: &str) -> [PathBuf; 3] {
    [
        data_dir.join("trash").join(legacy_hash),
        data_dir.join("recovery").join(legacy_hash),
        data_dir.join("sync").join("backups").join(legacy_hash),
    ]
}

/// 集合只负责存放条目。回收站的正文及元数据、同步备份同一时间戳下的目录须一起迁移。
fn legacy_migration_units(
    data_dir: &Path,
    legacy_hash: &str,
    partition: &str,
) -> Result<Vec<LegacyEntry>, AppError> {
    let collections = legacy_record_collections(data_dir, legacy_hash);
    let mut units = Vec::new();
    for (source, target, is_dir) in legacy_entries(data_dir, legacy_hash, partition) {
        if !collections.contains(&source) {
            if source.exists() {
                units.push((source, target, is_dir));
            }
            continue;
        }

        let metadata = match std::fs::symlink_metadata(&source) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        if !metadata.is_dir() || is_link(&metadata) {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "旧版数据集合不可安全读取，已保留原数据",
            ));
        }
        for entry in std::fs::read_dir(&source)? {
            let entry = entry?;
            let metadata = std::fs::symlink_metadata(entry.path())?;
            if is_link(&metadata) || (!metadata.is_dir() && !metadata.is_file()) {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "旧版数据集合包含链接或特殊条目，已保留原数据",
                ));
            }
            units.push((
                entry.path(),
                target.join(entry.file_name()),
                metadata.is_dir(),
            ));
        }
    }
    Ok(units)
}

fn has_legacy_records(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !is_link(&metadata) => {
            std::fs::read_dir(path).map_or(true, |mut entries| entries.next().is_some())
        }
        Ok(_) => true,
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

fn legacy_binding(data_dir: &Path, legacy_hash: &str) -> PathBuf {
    data_dir
        .join("cloud")
        .join("bindings")
        .join(format!("{legacy_hash}.json"))
}

pub fn legacy_partition_kinds(data_dir: &Path, legacy_hash: &str) -> Vec<String> {
    let mut kinds = Vec::new();
    let index = data_dir.join("index").join(format!("{legacy_hash}.json"));
    if index.is_file() {
        kinds.push("index".to_string());
    }
    let history = data_dir
        .join("sync")
        .join(format!("{legacy_hash}-history.json"));
    if history.is_file() {
        kinds.push("sync-history".to_string());
    }
    let resolutions = data_dir
        .join("sync")
        .join(format!("{legacy_hash}-resolutions.json"));
    if resolutions.is_file() {
        kinds.push("sync-resolutions".to_string());
    }
    if data_dir.join("workspaces").join(legacy_hash).is_dir() {
        kinds.push("metadata".to_string());
    }
    let [trash, recovery, backups] = legacy_record_collections(data_dir, legacy_hash);
    for (path, kind) in [
        (trash, "trash"),
        (recovery, "recovery"),
        (backups, "sync-backups"),
    ] {
        if has_legacy_records(&path) {
            kinds.push(kind.to_string());
        }
    }
    if legacy_binding(data_dir, legacy_hash).is_file() {
        kinds.push("cloud-binding".to_string());
    }
    kinds
}

pub fn legacy_partition_present(data_dir: &Path, legacy_hash: &str) -> bool {
    !legacy_partition_kinds(data_dir, legacy_hash).is_empty()
}

fn is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn oldest_entry_time(path: &Path) -> Option<std::time::SystemTime> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if is_link(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
        return None;
    }
    let modified = metadata.modified().ok()?;
    let mut oldest = metadata
        .created()
        .map_or(modified, |created| modified.min(created));
    if metadata.is_dir() {
        for entry in std::fs::read_dir(path).ok()? {
            oldest = oldest.min(oldest_entry_time(&entry.ok()?.path())?);
        }
    }
    Some(oldest)
}

/// 各记录独立判断。成组记录按组内最早的时间核对，单个文件更新不能证明其他文件的归属。
/// 旧注册时间只有秒精度，同一秒内的先后未知，保留给用户核对。
fn legacy_entry_owned(source: &Path, recovery_dir: &Path, created_at: Option<&str>) -> bool {
    let Some(value) = created_at else {
        return false;
    };
    let Ok(created) = chrono::DateTime::parse_from_rfc3339(value) else {
        return false;
    };
    let Some(oldest) = oldest_entry_time(source) else {
        return false;
    };
    let Ok(elapsed) = oldest.duration_since(std::time::UNIX_EPOCH) else {
        return false;
    };
    if created.timestamp() >= elapsed.as_secs() as i64 {
        return false;
    }
    // 从备份重写草稿会刷新文件时间，草稿内的保存时间仍须支持同一归属。
    source.parent() != Some(recovery_dir)
        || recovery::migration_saved_at(source)
            .is_some_and(|saved| saved.timestamp() > created.timestamp())
}

/// 旧路径哈希数据是否有一个可验证的归属证据。
/// 证据必须来自某个具体条目；混合分区里较新的普通元数据不能让旧绑定/草稿一并被认领。
pub fn legacy_auto_evidence(
    data_dir: &Path,
    legacy_hash: &str,
    created_at: Option<&str>,
    legacy_single_root: bool,
) -> Option<String> {
    if legacy_single_root {
        return Some("legacy-single-root".to_string());
    }
    let units = legacy_migration_units(data_dir, legacy_hash, "").ok()?;
    let recovery_dir = workspace_dir(data_dir, "recovery", legacy_hash);
    let owned_entry = units
        .iter()
        .any(|(source, _, _)| legacy_entry_owned(source, &recovery_dir, created_at));
    let owned_binding = {
        let binding = legacy_binding(data_dir, legacy_hash);
        binding.is_file() && legacy_entry_owned(&binding, &recovery_dir, created_at)
    };
    if owned_entry || owned_binding {
        Some("registry-before-legacy-data".to_string())
    } else {
        None
    }
}

pub fn legacy_claim(data_dir: &Path, legacy_hash: &str) -> Option<LegacyPartitionClaim> {
    load_claims(data_dir)
        .claims
        .remove(legacy_hash)
        .map(stored_claim)
}

fn write_claim(
    data_dir: &Path,
    legacy_hash: &str,
    mut claim: LegacyPartitionClaim,
) -> Result<LegacyPartitionClaim, AppError> {
    claim.updated_at = Some(now_iso());
    let mut claims = load_claims(data_dir);
    claims
        .claims
        .insert(legacy_hash.to_string(), StoredClaim::Detail(claim.clone()));
    save_claims(data_dir, &claims)?;
    Ok(claim)
}

/// 把旧路径哈希分区迁移到工作区身份分区。
/// 先复制并核对所有目标，再写完成标记，最后删除源数据；任一步中断都可重试。
pub fn migrate_legacy_partitions(
    data_dir: &Path,
    workspace_id: &str,
    root: &Path,
    evidence: Option<&str>,
) -> Result<bool, AppError> {
    migrate_legacy_partitions_inner(data_dir, workspace_id, root, evidence, None, false)
}

/// 自动归属：只迁移自身时间证据成立的条目。
/// 混合分区（较新的普通元数据 + 较早的旧绑定/草稿）保留未证实条目和源数据，
/// 由调用方登记待处理，不能把整个分区一起迁给新库。
pub fn migrate_legacy_partitions_evidenced(
    data_dir: &Path,
    workspace_id: &str,
    root: &Path,
    evidence: &str,
    created_at: Option<&str>,
) -> Result<bool, AppError> {
    if evidence == "registry-before-legacy-data" && created_at.is_none() {
        // 旧 claim 没有保存比较时间时不能退化成“迁移全部”。
        return Ok(false);
    }
    let only_owned = evidence == "registry-before-legacy-data";
    migrate_legacy_partitions_inner(
        data_dir,
        workspace_id,
        root,
        Some(evidence),
        created_at,
        only_owned,
    )
}

fn migrate_legacy_partitions_inner(
    data_dir: &Path,
    workspace_id: &str,
    root: &Path,
    evidence: Option<&str>,
    created_at: Option<&str>,
    only_owned: bool,
) -> Result<bool, AppError> {
    let legacy_hash = workspace_hash_for_path(root);
    if !legacy_partition_present(data_dir, &legacy_hash) {
        return Ok(false);
    }
    let partition = workspace_partition(workspace_id);
    if legacy_hash == partition {
        return Ok(false);
    }
    let units = legacy_migration_units(data_dir, &legacy_hash, &partition)?;
    let recovery_dir = workspace_dir(data_dir, "recovery", &legacy_hash);
    let binding_source = legacy_binding(data_dir, &legacy_hash);
    let binding_exists = binding_source.is_file();
    let binding_selected = binding_exists
        && (!only_owned || legacy_entry_owned(&binding_source, &recovery_dir, created_at));
    let present_count = units.len() + usize::from(binding_exists);
    let entries: Vec<_> = units
        .into_iter()
        .filter(|(source, _, _)| {
            !only_owned || legacy_entry_owned(source, &recovery_dir, created_at)
        })
        .collect();
    if entries.is_empty() && !binding_selected {
        return Ok(false);
    }
    let selected_count = entries.len() + usize::from(binding_selected);
    let remaining_after = present_count > selected_count;

    let mut claim = match legacy_claim(data_dir, &legacy_hash) {
        Some(existing) => {
            if existing.workspace_id != workspace_id {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "旧版数据分区已归属其他工作区，已停止迁移",
                ));
            }
            existing
        }
        None => {
            let Some(evidence) = evidence else {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "旧版数据归属无法可靠确认，已保留原数据等待用户处理",
                ));
            };
            LegacyPartitionClaim {
                workspace_id: workspace_id.to_string(),
                status: "pending".to_string(),
                evidence: Some(evidence.to_string()),
                created_at: created_at.map(str::to_string),
                path: Some(display_path(root)),
                updated_at: None,
            }
        }
    };
    if claim.evidence.is_none() {
        claim.evidence = evidence.map(str::to_string);
    }
    // 保留首次自动归属时的时间证据；重试不能因为目标已提前写入而放宽范围。
    if claim.created_at.is_none() {
        claim.created_at = created_at.map(str::to_string);
    }
    claim.status = "pending".to_string();
    claim.path = Some(display_path(root));
    write_claim(data_dir, &legacy_hash, claim.clone())?;

    let mut sources_to_remove: Vec<(PathBuf, bool)> = Vec::new();
    for (source, target, is_dir) in entries {
        let copied = if is_dir {
            copy_legacy_dir(&source, &target)?
        } else {
            copy_legacy_file(&source, &target)?
        };
        if !copied {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "旧版数据在迁移期间发生变化，已保留源数据，请重试",
            ));
        }
        sources_to_remove.push((source, is_dir));
    }
    // 云绑定需要改写内部 workspaceHash，但不提前删除源文件。
    if binding_selected {
        copy_legacy_binding(data_dir, &legacy_hash, &partition)?;
        sources_to_remove.push((binding_source, false));
    }
    // 所有已选目标均已存在并核对一致，才允许标记完成并清理对应源数据。
    // 仍有未证实条目时保持 pending，待用户显式处理，不能宣告整个分区完成。
    claim.status = if remaining_after {
        "pending".to_string()
    } else {
        "completed".to_string()
    };
    write_claim(data_dir, &legacy_hash, claim)?;
    for (source, is_dir) in sources_to_remove {
        let result = if is_dir {
            std::fs::remove_dir_all(&source)
        } else {
            std::fs::remove_file(&source)
        };
        if let Err(error) = result {
            log::warn!("旧版数据清理未完成（可重试）：{error}");
        }
    }
    // 只删除迁完后为空的容器；仍含待确认条目的容器继续保留。
    for directory in legacy_record_collections(data_dir, &legacy_hash) {
        if let Err(error) = std::fs::remove_dir(&directory) {
            if !matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::DirectoryNotEmpty
            ) {
                log::warn!("旧版数据空目录清理未完成（可重试）：{error}");
            }
        }
    }
    log::info!("已把旧版路径哈希分区中可确认的数据迁移到工作区身份分区");
    Ok(!legacy_partition_present(data_dir, &legacy_hash))
}

/// 用户在界面显式确认后接管旧分区；允许覆盖已移除工作区的历史归属。
pub fn claim_legacy_partitions(
    data_dir: &Path,
    workspace_id: &str,
    root: &Path,
) -> Result<bool, AppError> {
    let legacy_hash = workspace_hash_for_path(root);
    if !legacy_partition_present(data_dir, &legacy_hash) {
        return Ok(false);
    }
    write_claim(
        data_dir,
        &legacy_hash,
        LegacyPartitionClaim {
            workspace_id: workspace_id.to_string(),
            status: "pending".to_string(),
            evidence: Some("user-confirmed".to_string()),
            created_at: None,
            path: Some(display_path(root)),
            updated_at: None,
        },
    )?;
    let result = migrate_legacy_partitions(data_dir, workspace_id, root, Some("user-confirmed"));
    match &result {
        // 冲突/复制失败时源数据仍在，待处理入口必须保留，用户解决冲突后可重试。
        Err(_) => {
            let _ = record_legacy_pending(
                data_dir,
                &legacy_hash,
                root,
                Some(workspace_id.to_string()),
                "认领遇到分区冲突，源数据已保留；请处理冲突后重试",
            );
        }
        Ok(_) => {
            if legacy_partition_present(data_dir, &legacy_hash) {
                let _ = record_legacy_pending(
                    data_dir,
                    &legacy_hash,
                    root,
                    Some(workspace_id.to_string()),
                    "仍有未迁移的旧版数据，请检查后重试",
                );
            } else {
                remove_legacy_pending(data_dir, &legacy_hash)?;
            }
        }
    }
    result
}

fn copy_legacy_file(source: &Path, target: &Path) -> Result<bool, AppError> {
    if !source.is_file() {
        return Ok(false);
    }
    if target.exists() {
        if !files_equal(source, target) {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "目标数据分区已存在且内容不同，已停止迁移旧版数据",
            ));
        }
        return Ok(true);
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = target.with_extension("migrating");
    let _ = std::fs::remove_file(&temp);
    std::fs::copy(source, &temp)?;
    if !files_equal(source, &temp) {
        return Err(AppError::new(ErrorCode::IoError, "旧版数据副本校验失败"));
    }
    std::fs::rename(&temp, target)?;
    Ok(true)
}

fn copy_legacy_dir(source: &Path, target: &Path) -> Result<bool, AppError> {
    if !source.is_dir() {
        return Ok(false);
    }
    if target.exists() {
        if !dirs_equal(source, target) {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "目标数据分区已存在且内容不同，已停止迁移旧版数据",
            ));
        }
        return Ok(true);
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = target.with_extension("migrating");
    let _ = std::fs::remove_dir_all(&temp);
    copy_dir_recursive(source, &temp)?;
    if !dirs_equal(source, &temp) {
        return Err(AppError::new(ErrorCode::IoError, "旧版目录副本校验失败"));
    }
    std::fs::rename(&temp, target)?;
    Ok(true)
}

/// 旧绑定文件改写到身份分区，并把内部的 workspaceHash 改为新键。
fn copy_legacy_binding(
    data_dir: &Path,
    legacy_hash: &str,
    partition: &str,
) -> Result<bool, AppError> {
    let source = legacy_binding(data_dir, legacy_hash);
    if !source.is_file() {
        return Ok(false);
    }
    let target = data_dir
        .join("cloud")
        .join("bindings")
        .join(format!("{partition}.json"));
    let mut value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&source)?)
        .map_err(|error| {
            AppError::new(ErrorCode::WorkspaceInvalid, "旧远端绑定文件无法解析")
                .with_details(error.to_string())
        })?;
    value["workspaceHash"] = serde_json::Value::String(partition.to_string());
    let text = serde_json::to_string_pretty(&value).map_err(|error| {
        AppError::internal("旧远端绑定序列化失败").with_details(error.to_string())
    })?;
    if target.exists() && std::fs::read(&target)? != text.as_bytes() {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "目标远端绑定已存在且内容不同，已停止迁移旧版数据",
        ));
    }
    atomic::write_atomic(&target, text.as_bytes())?;
    Ok(true)
}

pub fn record_legacy_pending(
    data_dir: &Path,
    legacy_hash: &str,
    path: &Path,
    recorded_owner: Option<String>,
    reason: &str,
) -> Result<(), AppError> {
    let mut pending = load_pending(data_dir);
    let item = pending.items.entry(legacy_hash.to_string()).or_default();
    if item.path.is_empty() {
        item.path = display_path(path);
    }
    item.reason = reason.to_string();
    item.recorded_owner = recorded_owner.or_else(|| item.recorded_owner.clone());
    save_pending(data_dir, &pending)
}

pub fn remove_legacy_pending(data_dir: &Path, legacy_hash: &str) -> Result<(), AppError> {
    let mut pending = load_pending(data_dir);
    pending.items.remove(legacy_hash);
    save_pending(data_dir, &pending)
}

pub fn ignore_legacy_pending(data_dir: &Path, legacy_hash: &str) -> Result<(), AppError> {
    let mut pending = load_pending(data_dir);
    let item = pending.items.entry(legacy_hash.to_string()).or_default();
    item.ignored = true;
    item.reason = "用户选择忽略".to_string();
    save_pending(data_dir, &pending)
}

pub fn is_legacy_ignored(data_dir: &Path, legacy_hash: &str) -> bool {
    load_pending(data_dir)
        .items
        .get(legacy_hash)
        .map(|item| item.ignored)
        .unwrap_or(false)
}

fn path_stats(path: &Path) -> (u64, u64) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return (0, 0);
    };
    if metadata.is_file() {
        return (1, metadata.len());
    }
    let mut entries = 0;
    let mut bytes = 0;
    if let Ok(children) = std::fs::read_dir(path) {
        for child in children.flatten() {
            let (child_entries, child_bytes) = path_stats(&child.path());
            entries += child_entries;
            bytes += child_bytes;
        }
    }
    (entries, bytes)
}

pub fn list_legacy_pending(data_dir: &Path) -> Vec<LegacyPendingItem> {
    let pending = load_pending(data_dir);
    pending
        .items
        .iter()
        .filter(|(_, item)| !item.ignored)
        .map(|(hash, item)| {
            let kinds = legacy_partition_kinds(data_dir, hash);
            let mut entry_count = 0;
            let mut bytes = 0;
            for (source, _, _) in legacy_entries(data_dir, hash, "") {
                let (child_entries, child_bytes) = path_stats(&source);
                entry_count += child_entries;
                bytes += child_bytes;
            }
            let binding = legacy_binding(data_dir, hash);
            let (binding_entries, binding_bytes) = path_stats(&binding);
            entry_count += binding_entries;
            bytes += binding_bytes;
            LegacyPendingItem {
                path_hash: hash.clone(),
                path: item.path.clone(),
                kinds,
                entry_count,
                bytes,
                recorded_owner: item.recorded_owner.clone(),
                reason: item.reason.clone(),
                ignored: item.ignored,
            }
        })
        .collect()
}

fn files_equal(left: &Path, right: &Path) -> bool {
    let (Ok(left_meta), Ok(right_meta)) = (std::fs::metadata(left), std::fs::metadata(right))
    else {
        return false;
    };
    if left_meta.len() != right_meta.len() {
        return false;
    }
    matches!(
        (std::fs::read(left), std::fs::read(right)),
        (Ok(left), Ok(right)) if left == right
    )
}

fn dirs_equal(left: &Path, right: &Path) -> bool {
    let (Ok(left_entries), Ok(right_entries)) = (std::fs::read_dir(left), std::fs::read_dir(right))
    else {
        return false;
    };
    let mut left_names: Vec<String> = left_entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    let mut right_names: Vec<String> = right_entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    left_names.sort();
    right_names.sort();
    if left_names != right_names {
        return false;
    }
    for name in left_names {
        let left_path = left.join(&name);
        let right_path = right.join(&name);
        let left_is_dir = left_path.is_dir();
        if left_is_dir != right_path.is_dir() {
            return false;
        }
        if left_is_dir {
            if !dirs_equal(&left_path, &right_path) {
                return false;
            }
        } else if !files_equal(&left_path, &right_path) {
            return false;
        }
    }
    true
}

fn copy_dir_recursive(source: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(target)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        let path = entry.path();
        let destination = target.join(entry.file_name());
        let metadata = std::fs::symlink_metadata(&path)?;
        if is_link(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "旧版数据记录包含链接或特殊条目",
            ));
        }
        if metadata.is_dir() {
            copy_dir_recursive(&path, &destination)?;
        } else {
            std::fs::copy(&path, &destination)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_owners_within_legacy_collections_are_never_migrated_together() {
        use std::time::{Duration, SystemTime};

        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = workspace_hash_for_path(&root);
        let partition = workspace_partition("workspace-b");
        let old = data.path();
        let cutoff = SystemTime::now() - Duration::from_secs(60);
        let before = cutoff - Duration::from_secs(30);
        let after = cutoff + Duration::from_secs(30);
        let created_at = chrono::DateTime::<chrono::Utc>::from(cutoff)
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);

        let contents = |collection: &str, path: &str, saved: SystemTime| {
            if collection != "recovery" {
                return path.to_string();
            }
            serde_json::json!({
                "version": 1,
                "relativePath": format!("Inbox/{}.md", path.trim_end_matches(".json")),
                "content": path,
                "baseRevision": "abc",
                "savedAt": chrono::DateTime::<chrono::Utc>::from(saved)
                    .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            })
            .to_string()
        };
        let write = |collection: &str, path: &str, modified: SystemTime| {
            let entry = old.join(collection).join(&hash).join(path);
            std::fs::create_dir_all(entry.parent().expect("记录目录")).expect("创建记录目录");
            std::fs::write(&entry, contents(collection, path, modified)).expect("写记录");
            std::fs::File::options()
                .write(true)
                .open(entry)
                .expect("打开记录")
                .set_modified(modified)
                .expect("设置记录时间");
        };
        // 即使集合和其中部分记录更新，其他草稿、回收站和备份也不能被赋予相同归属。
        let unconfirmed = [
            ("recovery", "old.json", before),
            ("recovery", "ambiguous.json", cutoff),
            ("trash", "older/content.md", before),
            ("trash", "older/meta.json", after),
            ("sync/backups", "older/Inbox/a.md", before),
            ("sync/backups", "older/Inbox/recent.md", after),
        ];
        let owned = [
            ("recovery", "new.json", after),
            ("trash", "newer/content.md", after),
            ("trash", "newer/meta.json", after),
            ("sync/backups", "newer/Inbox/b.md", after),
        ];
        for (collection, path, modified) in unconfirmed.into_iter().chain(owned) {
            write(collection, path, modified);
        }

        let evidence = legacy_auto_evidence(data.path(), &hash, Some(&created_at), false)
            .expect("新版资料存在");
        for _ in 0..2 {
            assert!(!migrate_legacy_partitions_evidenced(
                data.path(),
                "workspace-b",
                &root,
                &evidence,
                Some(&created_at),
            )
            .expect("部分迁移，重试不放宽归属"));
            for (kind, path, _) in unconfirmed {
                assert!(data.path().join(kind).join(&hash).join(path).is_file());
                assert!(!data.path().join(kind).join(&partition).join(path).exists());
            }
            for (kind, path, saved) in owned {
                assert!(!data.path().join(kind).join(&hash).join(path).exists());
                assert_eq!(
                    std::fs::read_to_string(data.path().join(kind).join(&partition).join(path))
                        .expect("迁移结果"),
                    contents(kind, path, saved)
                );
            }
        }
        assert_eq!(
            legacy_claim(data.path(), &hash).expect("保留认领").status,
            "pending"
        );

        // 显式认领只补充余下记录，不能因同一集合已有成功迁移的其他记录而冲突。
        assert!(claim_legacy_partitions(data.path(), "workspace-b", &root)
            .expect("显式认领补齐余下记录"));
        for (kind, path, saved) in unconfirmed.into_iter().chain(owned) {
            assert_eq!(
                std::fs::read_to_string(data.path().join(kind).join(&partition).join(path))
                    .expect("记录归属核对"),
                contents(kind, path, saved)
            );
        }
        assert!(!legacy_partition_present(data.path(), &hash));
    }

    #[test]
    fn workspace_partition_is_stable_and_identity_scoped() {
        let first = workspace_partition("workspace-a");
        assert_eq!(first, workspace_partition("workspace-a"));
        assert_ne!(first, workspace_partition("workspace-b"));
        assert!(first.starts_with("ws-"));
        assert!(first.len() <= 40);
    }

    /// F01：旧路径哈希数据只能迁给具有身份的原始工作区；
    /// 同一路径上的另一个工作区不能认领。
    #[test]
    fn legacy_partition_migration_is_identity_scoped() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let legacy_hash = workspace_hash_for_path(&root);
        let partition = workspace_partition("workspace-a");

        std::fs::create_dir_all(data.path().join("trash").join(&legacy_hash)).expect("旧回收站");
        std::fs::write(
            data.path()
                .join("trash")
                .join(&legacy_hash)
                .join("entry.json"),
            "{\"title\":\"旧草稿\"}",
        )
        .expect("旧数据");
        std::fs::create_dir_all(data.path().join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            data.path()
                .join("cloud")
                .join("bindings")
                .join(format!("{legacy_hash}.json")),
            format!("{{\"workspaceHash\":\"{legacy_hash}\",\"remoteUrl\":\"https://example.com/a.git\"}}"),
        )
        .expect("旧绑定");

        assert!(migrate_legacy_partitions(
            data.path(),
            "workspace-a",
            &root,
            Some("test-evidence")
        )
        .expect("迁移"));
        assert!(data
            .path()
            .join("trash")
            .join(&partition)
            .join("entry.json")
            .exists());
        assert!(!data.path().join("trash").join(&legacy_hash).exists());
        let binding = std::fs::read_to_string(
            data.path()
                .join("cloud")
                .join("bindings")
                .join(format!("{partition}.json")),
        )
        .expect("新绑定");
        assert!(binding.contains(&partition));
        assert!(!binding.contains(&legacy_hash));

        // 同一路径的新工作区不能认领旧数据；源数据已迁移时直接不处理。
        assert!(!migrate_legacy_partitions(
            data.path(),
            "workspace-b",
            &root,
            Some("test-evidence"),
        )
        .expect("不同身份不得迁移旧分区"));
        assert!(!data
            .path()
            .join("trash")
            .join(workspace_partition("workspace-b"))
            .exists());
    }

    fn seed_legacy(data_dir: &Path, root: &Path) -> String {
        let hash = workspace_hash_for_path(root);
        std::fs::create_dir_all(data_dir.join("index")).expect("index");
        std::fs::write(
            data_dir.join("index").join(format!("{hash}.json")),
            "{\"root\":\"legacy\"}",
        )
        .expect("索引");
        std::fs::create_dir_all(data_dir.join("workspaces").join(&hash)).expect("元数据");
        std::fs::write(
            data_dir.join("workspaces").join(&hash).join("meta.json"),
            "{\"pinned\":[\"Inbox/a.md\"]}",
        )
        .expect("元数据");
        std::fs::create_dir_all(data_dir.join("recovery").join(&hash)).expect("草稿");
        std::fs::write(
            data_dir.join("recovery").join(&hash).join("draft.json"),
            "{\"relativePath\":\"Inbox/a.md\"}",
        )
        .expect("草稿");
        std::fs::create_dir_all(data_dir.join("trash").join(&hash)).expect("回收站");
        std::fs::write(
            data_dir.join("trash").join(&hash).join("entry.json"),
            "{\"title\":\"旧笔记\"}",
        )
        .expect("回收站");
        std::fs::create_dir_all(data_dir.join("cloud").join("bindings")).expect("绑定");
        std::fs::write(
            data_dir
                .join("cloud")
                .join("bindings")
                .join(format!("{hash}.json")),
            format!("{{\"workspaceHash\":\"{hash}\",\"remoteUrl\":\"https://example.com/a.git\"}}"),
        )
        .expect("绑定");
        hash
    }

    /// F01：已有注册表的升级必须能迁移同一工作区的路径哈希数据；
    /// 无证据时保留源数据并拒绝自动认领。
    #[test]
    fn existing_registry_migration_requires_evidence_and_moves_all_kinds() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = seed_legacy(data.path(), &root);

        let error = migrate_legacy_partitions(data.path(), "workspace-a", &root, None)
            .expect_err("无证据不得自动迁移");
        assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
        assert!(data
            .path()
            .join("index")
            .join(format!("{hash}.json"))
            .exists());
        assert!(data.path().join("trash").join(&hash).exists());

        assert!(migrate_legacy_partitions(
            data.path(),
            "workspace-a",
            &root,
            Some("user-confirmed")
        )
        .expect("显式确认后迁移"));
        let partition = workspace_partition("workspace-a");
        assert!(data
            .path()
            .join("index")
            .join(format!("{partition}.json"))
            .exists());
        assert!(data
            .path()
            .join("workspaces")
            .join(&partition)
            .join("meta.json")
            .exists());
        assert!(data
            .path()
            .join("recovery")
            .join(&partition)
            .join("draft.json")
            .exists());
        assert!(data.path().join("trash").join(&partition).exists());
        let binding = std::fs::read_to_string(
            data.path()
                .join("cloud")
                .join("bindings")
                .join(format!("{partition}.json")),
        )
        .expect("绑定");
        assert!(binding.contains(&partition));
        assert!(!data.path().join("trash").join(&hash).exists());
        assert!(legacy_claim(data.path(), &hash)
            .map(|claim| claim.status == "completed")
            .unwrap_or(false));
    }

    /// F01：迁移中断后重启可继续；目标冲突时所有源数据仍保留。
    #[test]
    fn migration_resumes_after_interruption_and_preserves_sources_on_conflict() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = seed_legacy(data.path(), &root);
        let partition = workspace_partition("workspace-a");
        // 模拟第一次迁移只完成了索引复制就中断。
        std::fs::create_dir_all(data.path().join("index")).expect("index");
        std::fs::copy(
            data.path().join("index").join(format!("{hash}.json")),
            data.path().join("index").join(format!("{partition}.json")),
        )
        .expect("部分迁移");

        assert!(migrate_legacy_partitions(
            data.path(),
            "workspace-a",
            &root,
            Some("registry-before-legacy-data")
        )
        .expect("继续迁移"));
        assert!(!data.path().join("trash").join(&hash).exists());
        assert!(data
            .path()
            .join("recovery")
            .join(&partition)
            .join("draft.json")
            .exists());

        // 冲突场景：目标已存在且内容不同，源数据不得被删除。
        let data2 = tempfile::tempdir().expect("数据目录");
        let root2 = data2.path().join("notes");
        std::fs::create_dir_all(&root2).expect("工作区");
        let hash2 = seed_legacy(data2.path(), &root2);
        let partition2 = workspace_partition("workspace-a");
        let existing_sources: Vec<PathBuf> = legacy_entries(data2.path(), &hash2, "")
            .into_iter()
            .filter(|(source, _, _)| source.exists())
            .map(|(source, _, _)| source)
            .collect();
        std::fs::create_dir_all(data2.path().join("index")).expect("index");
        std::fs::write(
            data2
                .path()
                .join("index")
                .join(format!("{partition2}.json")),
            "{\"root\":\"conflict\"}",
        )
        .expect("冲突目标");
        let conflict =
            migrate_legacy_partitions(data2.path(), "workspace-a", &root2, Some("user-confirmed"))
                .expect_err("冲突必须停止");
        assert_eq!(conflict.code, ErrorCode::WorkspaceInvalid);
        for source in existing_sources {
            assert!(source.exists(), "源数据必须保留：{}", source.display());
        }
        assert!(legacy_binding(data2.path(), &hash2).exists());
        // 清理冲突后可重试。
        std::fs::remove_file(
            data2
                .path()
                .join("index")
                .join(format!("{partition2}.json")),
        )
        .expect("清理冲突");
        assert!(migrate_legacy_partitions(
            data2.path(),
            "workspace-a",
            &root2,
            Some("user-confirmed")
        )
        .expect("重试成功"));
    }

    /// F01：同一路径后来登记的新库不得因时间证据自动继承旧数据；
    /// 待处理入口可见，用户显式认领后才迁移。
    #[test]
    fn new_workspace_same_path_stays_pending_until_explicit_claim() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = seed_legacy(data.path(), &root);

        let later = (chrono::Local::now() + chrono::Duration::seconds(60))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
        assert!(legacy_auto_evidence(data.path(), &hash, Some(&later), false).is_none());
        record_legacy_pending(data.path(), &hash, &root, None, "身份无法可靠确认")
            .expect("登记待处理");
        let pending = list_legacy_pending(data.path());
        assert_eq!(pending.len(), 1);
        assert!(pending[0].kinds.contains(&"trash".to_string()));
        assert!(pending[0].kinds.contains(&"recovery".to_string()));
        assert!(pending[0].entry_count >= 4);

        // 未显式认领前不会写入新工作区身份分区。
        assert!(!data
            .path()
            .join("trash")
            .join(workspace_partition("workspace-b"))
            .exists());
        assert!(claim_legacy_partitions(data.path(), "workspace-b", &root).expect("显式认领"));
        assert!(data
            .path()
            .join("trash")
            .join(workspace_partition("workspace-b"))
            .exists());
        assert!(list_legacy_pending(data.path()).is_empty());

        // 忽略入口不再出现在待处理列表，源数据保持不变。
        let data3 = tempfile::tempdir().expect("数据目录");
        let root3 = data3.path().join("notes");
        std::fs::create_dir_all(&root3).expect("工作区");
        let hash3 = seed_legacy(data3.path(), &root3);
        record_legacy_pending(data3.path(), &hash3, &root3, None, "待确认").expect("登记");
        ignore_legacy_pending(data3.path(), &hash3).expect("忽略");
        assert!(list_legacy_pending(data3.path()).is_empty());
        assert!(data3.path().join("trash").join(&hash3).exists());
    }

    /// F01：整个分区的最新时间不能代表所有条目。
    /// 同路径新库较新的普通元数据可以迁移，但更早的旧绑定/草稿必须留在源位置并等待处理。
    #[test]
    fn mixed_age_partition_only_migrates_entries_with_own_evidence() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = workspace_hash_for_path(&root);

        // 先写入 A 的旧草稿与云绑定。
        std::fs::create_dir_all(data.path().join("recovery").join(&hash)).expect("旧草稿目录");
        std::fs::write(
            data.path().join("recovery").join(&hash).join("draft.json"),
            "{\"relativePath\":\"Inbox/a.md\",\"content\":\"A 的草稿\"}",
        )
        .expect("旧草稿");
        std::fs::create_dir_all(data.path().join("cloud").join("bindings")).expect("绑定目录");
        std::fs::write(
            legacy_binding(data.path(), &hash),
            format!("{{\"workspaceHash\":\"{hash}\",\"remoteUrl\":\"https://example.com/a.git\"}}"),
        )
        .expect("旧绑定");

        // 以 2.2 秒间隔建立“注册记录早于新元数据、但晚于 A 旧数据”的时间关系。
        // 1 秒是文件时间证据的容差，测试间隔必须明显大于它。
        std::thread::sleep(std::time::Duration::from_millis(2200));
        let created_at = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
        std::thread::sleep(std::time::Duration::from_millis(2200));
        std::fs::create_dir_all(data.path().join("workspaces").join(&hash)).expect("元数据目录");
        std::fs::write(
            data.path().join("workspaces").join(&hash).join("meta.json"),
            "{\"pinned\":[\"Inbox/b.md\"]}",
        )
        .expect("B 的新元数据");

        assert_eq!(
            legacy_auto_evidence(data.path(), &hash, Some(&created_at), false).as_deref(),
            Some("registry-before-legacy-data")
        );
        let complete = migrate_legacy_partitions_evidenced(
            data.path(),
            "workspace-b",
            &root,
            "registry-before-legacy-data",
            Some(&created_at),
        )
        .expect("按条目迁移");
        assert!(!complete, "仍有未证实条目时不能宣告完成");

        let partition = workspace_partition("workspace-b");
        assert!(data
            .path()
            .join("workspaces")
            .join(&partition)
            .join("meta.json")
            .exists());
        assert!(!data.path().join("workspaces").join(&hash).exists());
        // A 的旧绑定与草稿不得进入 B 的分区，必须原样保留。
        assert!(data.path().join("recovery").join(&hash).exists());
        assert!(legacy_binding(data.path(), &hash).exists());
        assert!(!data.path().join("recovery").join(&partition).exists());
        assert!(!data
            .path()
            .join("cloud")
            .join("bindings")
            .join(format!("{partition}.json"))
            .exists());
        let claim = legacy_claim(data.path(), &hash).expect("归属记录");
        assert_eq!(claim.status, "pending");
        assert_eq!(claim.created_at.as_deref(), Some(created_at.as_str()));

        // 再次启动重试仍按同一时间证据过滤，旧绑定/草稿不会因重试被迁移。
        assert!(!migrate_legacy_partitions_evidenced(
            data.path(),
            "workspace-b",
            &root,
            "registry-before-legacy-data",
            claim.created_at.as_deref(),
        )
        .expect("重试安全"));
        assert!(legacy_binding(data.path(), &hash).exists());
        assert!(data.path().join("recovery").join(&hash).exists());
    }

    /// F01：显式认领遇到分区冲突时必须保留待处理项与源数据；解决冲突后可重试。
    #[test]
    fn explicit_claim_conflict_keeps_pending_and_retries_after_resolution() {
        let data = tempfile::tempdir().expect("数据目录");
        let root = data.path().join("notes");
        std::fs::create_dir_all(&root).expect("工作区");
        let hash = seed_legacy(data.path(), &root);
        record_legacy_pending(data.path(), &hash, &root, None, "等待用户确认").expect("待处理");
        let partition = workspace_partition("workspace-a");
        std::fs::write(
            data.path().join("index").join(format!("{partition}.json")),
            "{\"root\":\"conflict-target\"}",
        )
        .expect("冲突目标");

        let error =
            claim_legacy_partitions(data.path(), "workspace-a", &root).expect_err("冲突必须报错");
        assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
        assert!(
            list_legacy_pending(data.path())
                .iter()
                .any(|item| item.path_hash == hash),
            "认领失败后待处理项必须仍然可见"
        );
        assert!(data
            .path()
            .join("index")
            .join(format!("{hash}.json"))
            .exists());
        assert!(data.path().join("trash").join(&hash).exists());
        assert!(legacy_binding(data.path(), &hash).exists());

        std::fs::remove_file(data.path().join("index").join(format!("{partition}.json")))
            .expect("解决冲突");
        assert!(claim_legacy_partitions(data.path(), "workspace-a", &root).expect("重试认领"));
        assert!(list_legacy_pending(data.path()).is_empty());
        assert!(data
            .path()
            .join("index")
            .join(format!("{partition}.json"))
            .exists());
        assert!(!data
            .path()
            .join("index")
            .join(format!("{hash}.json"))
            .exists());
        assert!(!data.path().join("trash").join(&hash).exists());
    }
}

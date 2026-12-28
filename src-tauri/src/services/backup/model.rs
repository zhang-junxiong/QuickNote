//! Portable backup models, format limits and summary.

use serde::Deserialize;
use serde::Serialize;

pub const BACKUP_FORMAT_VERSION: u32 = 1;
pub const MANIFEST_NAME: &str = "quicknote-backup.json";
pub const PAYLOAD_PREFIX: &str = "payload/";
/// 应用内部 Git 载荷的归档路径。它位于 `payload/` 之外，
/// 与用户文件路径彻底隔离，避免普通文件 `git/history.bundle` 被误认成历史载荷。
pub const GIT_BUNDLE_PATH: &str = ".quicknote-internal/git-history.bundle";
/// 上一版把 Git 载荷放在 `payload/git/history.bundle`。读取器必须兼容该位置；
/// 只有归档中没有新内部路径时才按旧载荷处理，避免误伤普通用户文件。
pub(super) const LEGACY_GIT_BUNDLE_ARCHIVE_PATH: &str = "payload/git/history.bundle";
/// 清单中声明的相对载荷路径（保持格式兼容）。
pub(super) const GIT_BUNDLE_DECLARED_PATH: &str = "git/history.bundle";

pub(super) const MAX_ENTRIES: usize = 20_000;
pub(super) const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub(super) const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub(super) const MAX_GIT_BUNDLE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub(super) const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
pub(super) const MAX_HISTORY_LINES: usize = 200_000;
/// 工作区内相对路径的产品支持上限，按 UTF-16 码元计数（与 Windows 路径语义一致）。
/// 不能用 UTF-8 字节数判断，否则含中文的合法 Windows 路径会被错误拒绝。
pub(super) const MAX_RELATIVE_PATH_UNITS: usize = 240;
pub(super) const GIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
/// 恢复 Git 历史时的临时引用命名空间，避免与目标仓库已有分支冲突。
pub(super) const GIT_TEMP_REF_PREFIX: &str = "refs/quicknote-backup/";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBackupInfo {
    pub bundle_path: String,
    /// HEAD 指向的分支（短名）。分离 HEAD 时为空。
    pub head: Option<String>,
    /// HEAD 的提交哈希，用于恢复后核对。
    #[serde(default)]
    pub head_commit: Option<String>,
    pub refs: Vec<String>,
    /// Git 载荷字节数与独立 SHA-256，恢复前必须校验。
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: u32,
    #[serde(default)]
    pub workspace_lineage_id: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub include_git: bool,
    pub entries: Vec<BackupEntry>,
    #[serde(default)]
    pub git: Option<GitBackupInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub revision: String,
    pub notes: Vec<String>,
    pub attachments: Vec<String>,
    pub other: Vec<String>,
    pub total_bytes: u64,
    pub draft_count: Option<usize>,
    pub references_incomplete: bool,
    pub skipped_private: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateResult {
    pub path: String,
    pub bytes: u64,
    pub entries: usize,
    pub include_git: bool,
    pub lineage_id: Option<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub path: String,
    pub format_version: u32,
    pub created_at: String,
    pub workspace_lineage_id: Option<String>,
    pub include_git: bool,
    pub entries: usize,
    pub total_bytes: u64,
    pub archive_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub path: String,
    pub entries: usize,
    pub total_bytes: u64,
    pub workspace_lineage_id: Option<String>,
    pub git_restored: bool,
    pub warnings: Vec<String>,
}

/// 生成一个不含本机私有数据的备份清单摘要，供日志与交付记录使用。
pub fn summarize(manifest: &BackupManifest) -> String {
    format!(
        "entries={} git={} lineage={}",
        manifest.entries.len(),
        manifest.include_git,
        manifest
            .workspace_lineage_id
            .as_deref()
            .map(|value| value.chars().take(8).collect::<String>())
            .unwrap_or_else(|| "-".to_string())
    )
}

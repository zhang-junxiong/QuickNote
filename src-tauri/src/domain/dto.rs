use serde::{Deserialize, Serialize};

use crate::domain::shortcut::DEFAULT_QUICK_CAPTURE_SHORTCUT;

pub const CURRENT_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_EDITOR_FONT_SIZE: u32 = 15;
/// 单篇笔记的最大字节数。超过后拒绝读写，避免编辑器与保存链路失控。
pub const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;

fn default_theme() -> String {
    "system".to_string()
}

fn default_editor_font_size() -> u32 {
    DEFAULT_EDITOR_FONT_SIZE
}

fn default_schema_version() -> u32 {
    CURRENT_SCHEMA_VERSION
}

fn default_quick_capture_shortcut() -> String {
    DEFAULT_QUICK_CAPTURE_SHORTCUT.to_string()
}

fn default_sync_branch() -> String {
    "main".to_string()
}

fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Windows-PC".to_string())
}

/// 应用配置。只保存 UI/工作区引用，不保存 Token 或笔记正文。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u32,
    #[serde(default = "default_quick_capture_shortcut")]
    pub quick_capture_shortcut: String,
    #[serde(default)]
    pub gitee_remote_url: Option<String>,
    #[serde(default)]
    pub gitee_username: Option<String>,
    #[serde(default = "default_sync_branch")]
    pub gitee_branch: String,
    #[serde(default = "default_device_name")]
    pub device_name: String,
    #[serde(default)]
    pub last_sync_at: Option<String>,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            workspace_root: None,
            theme: default_theme(),
            sidebar_collapsed: false,
            editor_font_size: DEFAULT_EDITOR_FONT_SIZE,
            quick_capture_shortcut: default_quick_capture_shortcut(),
            gitee_remote_url: None,
            gitee_username: None,
            gitee_branch: default_sync_branch(),
            device_name: default_device_name(),
            last_sync_at: None,
            schema_version: CURRENT_SCHEMA_VERSION,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigPatch {
    pub theme: Option<String>,
    pub sidebar_collapsed: Option<bool>,
    pub editor_font_size: Option<u32>,
    pub quick_capture_shortcut: Option<String>,
    pub gitee_remote_url: Option<String>,
    pub gitee_username: Option<String>,
    pub gitee_branch: Option<String>,
    pub device_name: Option<String>,
}

/// 全局快捷键运行时状态。启动注册失败时 error 会说明原因。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStatus {
    pub configured: bool,
    pub root: Option<String>,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub relative_path: String,
    pub name: String,
    pub is_dir: bool,
    pub modified_at: Option<String>,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceScan {
    pub root: String,
    pub entries: Vec<WorkspaceEntry>,
    pub truncated: bool,
    pub warnings: Vec<String>,
}

/// 选择工作区前的只读预览。确认后才会写入配置。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInspection {
    pub path: String,
    pub name: String,
    pub is_empty: bool,
    pub dir_count: u32,
    pub markdown_count: u32,
    pub other_count: u32,
    pub truncated: bool,
    pub warnings: Vec<String>,
    pub sample_entries: Vec<WorkspaceEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub relative_path: String,
    pub title: String,
    pub modified_at: Option<String>,
    pub size: u64,
    pub pinned: bool,
    pub last_opened_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub relative_path: String,
    pub content: String,
    pub revision: String,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteStat {
    pub relative_path: String,
    pub revision: String,
    pub size: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub trash_id: String,
    pub original_relative_path: String,
    pub title: String,
    pub deleted_at: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDraft {
    pub relative_path: String,
    pub content: String,
    pub base_revision: String,
    pub saved_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetInfo {
    /// 工作区相对路径，例如 `assets/images/image-...png`。
    pub relative_path: String,
    pub markdown: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthInfo {
    pub app_version: String,
    pub tauri_version: String,
    pub os: String,
    pub arch: String,
    pub config_dir: String,
    pub log_dir: String,
    pub git_available: bool,
    pub git_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub dirty_files: u32,
    pub has_untracked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub account: String,
    pub configured: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub relative_path: String,
    pub title: String,
    pub snippet: String,
    pub modified_at: Option<String>,
    pub match_in_title: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub url: String,
    pub default_branch: Option<String>,
    pub branches: Vec<String>,
    pub is_empty: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub configured: bool,
    pub remote_url: Option<String>,
    pub branch: String,
    pub device_name: String,
    pub token_configured: bool,
    pub is_repo: bool,
    pub current_branch: Option<String>,
    pub last_sync_at: Option<String>,
    pub cloud_provider: Option<String>,
    pub cloud_account_login: Option<String>,
    pub cloud_repository: Option<String>,
    pub binding_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncChange {
    pub path: String,
    /// added / modified / deleted / renamed / conflict
    pub kind: String,
    /// local-to-remote / remote-to-local / both
    pub direction: String,
    pub is_binary: bool,
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreview {
    pub configured: bool,
    pub remote_url: Option<String>,
    pub branch: String,
    pub device_name: String,
    pub repo_initialized: bool,
    pub requires_init: bool,
    pub remote_empty: bool,
    pub local_changes: Vec<SyncChange>,
    pub remote_changes: Vec<SyncChange>,
    pub conflicts: Vec<SyncChange>,
    pub blocked_files: Vec<String>,
    pub ahead: u32,
    pub behind: u32,
    pub can_auto_sync: bool,
    pub warnings: Vec<String>,
    pub last_sync_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub success: bool,
    pub initialized: bool,
    pub committed: bool,
    pub merged: bool,
    pub pushed: bool,
    pub pulled: u32,
    pub added: u32,
    pub modified: u32,
    pub deleted: u32,
    pub pushed_files: u32,
    pub message: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRecord {
    pub id: String,
    pub finished_at: String,
    pub device: String,
    pub result: String,
    pub added: u32,
    pub modified: u32,
    pub deleted: u32,
    pub pulled: u32,
    pub pushed: u32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictDetail {
    pub path: String,
    pub local_content: Option<String>,
    pub remote_content: Option<String>,
    pub base_content: Option<String>,
    pub is_binary: bool,
    pub local_label: String,
    pub remote_label: String,
}

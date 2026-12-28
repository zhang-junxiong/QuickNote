use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::domain::shortcut::DEFAULT_QUICK_CAPTURE_SHORTCUT;

pub const CURRENT_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_EDITOR_FONT_SIZE: u32 = 15;
pub const DEFAULT_WINDOW_ZOOM: u32 = 100;
/// 单篇笔记的最大字节数。超过后拒绝读写，避免编辑器与保存链路失控。
pub const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;

fn default_theme() -> String {
    "system".to_string()
}

fn default_editor_font_size() -> u32 {
    DEFAULT_EDITOR_FONT_SIZE
}

fn default_editor_code_wrap_long_lines() -> bool {
    true
}

fn default_window_zoom() -> u32 {
    DEFAULT_WINDOW_ZOOM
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

/// 单个工作区自己的远端配置。不同工作区的远端互不继承、互不覆盖。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRemoteConfig {
    #[serde(default)]
    pub remote_url: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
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
    #[serde(default)]
    pub note_list_collapsed: bool,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u32,
    #[serde(default)]
    pub editor_auto_pair_brackets: bool,
    #[serde(default)]
    pub editor_auto_pair_markdown: bool,
    #[serde(default)]
    pub editor_code_line_numbers: bool,
    #[serde(default = "default_editor_code_wrap_long_lines")]
    pub editor_code_wrap_long_lines: bool,
    #[serde(default)]
    pub editor_heading_numbering: bool,
    #[serde(default)]
    pub editor_chinese_typing_spacing: bool,
    #[serde(default)]
    pub editor_chinese_typing_corner_quotes: bool,
    #[serde(default)]
    pub editor_format_shortcuts: BTreeMap<String, String>,
    #[serde(default = "default_window_zoom")]
    pub window_zoom: u32,
    #[serde(default = "default_quick_capture_shortcut")]
    pub quick_capture_shortcut: String,
    /// 旧版单远端字段。新配置写入 `gitee_workspace_remotes`；
    /// 这两个字段保留用于旧版本回退与旧数据迁移。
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
    /// Gitee 远端所属的工作区（本机 UUID）。旧远端与 PAT 只服务该工作区。
    #[serde(default)]
    pub gitee_owner_workspace: Option<String>,
    /// 按工作区保存的远端配置，键为本机工作区 UUID。
    #[serde(default)]
    pub gitee_workspace_remotes: BTreeMap<String, WorkspaceRemoteConfig>,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            workspace_root: None,
            theme: default_theme(),
            sidebar_collapsed: false,
            note_list_collapsed: true,
            editor_font_size: DEFAULT_EDITOR_FONT_SIZE,
            editor_auto_pair_brackets: false,
            editor_auto_pair_markdown: false,
            editor_code_line_numbers: false,
            editor_code_wrap_long_lines: default_editor_code_wrap_long_lines(),
            editor_heading_numbering: false,
            editor_chinese_typing_spacing: false,
            editor_chinese_typing_corner_quotes: false,
            editor_format_shortcuts: BTreeMap::new(),
            window_zoom: DEFAULT_WINDOW_ZOOM,
            quick_capture_shortcut: default_quick_capture_shortcut(),
            gitee_remote_url: None,
            gitee_username: None,
            gitee_branch: default_sync_branch(),
            device_name: default_device_name(),
            last_sync_at: None,
            gitee_owner_workspace: None,
            gitee_workspace_remotes: BTreeMap::new(),
            schema_version: CURRENT_SCHEMA_VERSION,
        }
    }
}

#[derive(Debug, Clone)]
pub enum EditorFormatShortcutsPatch {
    Replace(BTreeMap<String, String>),
    Invalid,
}

fn present_editor_format_shortcuts<'de, D>(
    deserializer: D,
) -> Result<Option<EditorFormatShortcutsPatch>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // Distinguish a missing field from a supplied null or malformed object.
    let value = serde_json::Value::deserialize(deserializer)?;
    let patch = match serde_json::from_value::<BTreeMap<String, String>>(value) {
        Ok(overrides) => EditorFormatShortcutsPatch::Replace(overrides),
        Err(_) => EditorFormatShortcutsPatch::Invalid,
    };
    Ok(Some(patch))
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigPatch {
    pub theme: Option<String>,
    pub sidebar_collapsed: Option<bool>,
    pub note_list_collapsed: Option<bool>,
    pub editor_font_size: Option<u32>,
    pub editor_auto_pair_brackets: Option<bool>,
    pub editor_auto_pair_markdown: Option<bool>,
    pub editor_code_line_numbers: Option<bool>,
    pub editor_code_wrap_long_lines: Option<bool>,
    pub editor_heading_numbering: Option<bool>,
    pub editor_chinese_typing_spacing: Option<bool>,
    pub editor_chinese_typing_corner_quotes: Option<bool>,
    #[serde(default, deserialize_with = "present_editor_format_shortcuts")]
    pub editor_format_shortcuts: Option<EditorFormatShortcutsPatch>,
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
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
}

/// 工作区注册表中的本机记录。`id` 为本机 UUID，`lineageId` 为跨设备共享身份。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecordDto {
    pub id: String,
    pub root: String,
    pub name: String,
    pub state: String,
    pub lineage_id: Option<String>,
    pub last_opened_at: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    // Internal high precision metadata. Do not expose nanoseconds as a JS number.
    #[serde(skip)]
    pub(crate) modified_ns: Option<u64>,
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
    pub draft_id: String,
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
pub struct ExternalDocument {
    pub id: String,
    pub path: String,
    pub name: String,
    pub content: String,
    pub revision: String,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenResult {
    pub id: String,
    pub path: String,
    pub name: String,
    /// 是否复用了已存在的外部会话（同一文件再次打开时为 true）。
    pub reused: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct ExternalReadingPoint {
    pub id: String,
    pub point: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ReadingTarget {
    External { id: String, point: String },
    Workspace { point: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExternalReadingDirection {
    Back,
    Forward,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ExternalReadingAction {
    Link {
        fragment: Option<String>,
        origin: ReadingTarget,
    },
    Restore {
        point: String,
        direction: ExternalReadingDirection,
        origin: ReadingTarget,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceOpenRequest {
    Link {
        workspace_id: String,
        path: String,
        fragment: Option<String>,
        origin: Option<ExternalReadingPoint>,
    },
    Restore {
        point: String,
        direction: ExternalReadingDirection,
        origin: ExternalReadingPoint,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExternalLinkResult {
    External {
        #[serde(flatten)]
        document: ExternalOpenResult,
    },
    Workspace,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRelativeLinkPreview {
    pub token: String,
    pub path: String,
    pub workspace_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceRelativeLinkResult {
    External,
    Workspace {
        workspace_id: String,
        workspace_root: String,
        relative_path: String,
        fragment: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportExternalResult {
    pub document: NoteDocument,
    pub source_path: String,
    pub copied_attachments: Vec<String>,
    pub warnings: Vec<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_match: Option<SearchContentMatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_match: Option<SearchDisplayMatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet_match: Option<SearchDisplayMatch>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regexp: bool,
    pub body_only: bool,
    pub offset: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchDisplayMatch {
    /// UTF-16 offsets in the displayed title or snippet.
    pub from: usize,
    pub to: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchContentMatch {
    /// UTF-16 offsets in the LF-normalized Markdown editor document.
    pub from: usize,
    pub to: usize,
    pub text: String,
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
    pub sync_mode: WorkspaceSyncMode,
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

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceSyncMode {
    Disabled,
    Enabled,
    Paused,
}

impl WorkspaceSyncMode {
    pub fn require_enabled(self) -> Result<(), crate::domain::error::AppError> {
        use crate::domain::error::{AppError, ErrorCode};
        match self {
            Self::Enabled => Ok(()),
            Self::Disabled => Err(AppError::new(
                ErrorCode::SyncDisabled,
                "此工作区尚未启用同步",
            )),
            Self::Paused => Err(AppError::new(ErrorCode::SyncPaused, "此工作区的同步已暂停")),
        }
    }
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
    pub revision: Option<String>,
    pub configured: bool,
    pub remote_url: Option<String>,
    pub branch: String,
    pub device_name: String,
    pub repo_initialized: bool,
    pub requires_init: bool,
    pub initial_pull: bool,
    pub available_folders: Vec<String>,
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
    pub revision: Option<String>,
    pub path: String,
    pub local_content: Option<String>,
    pub remote_content: Option<String>,
    pub base_content: Option<String>,
    pub is_binary: bool,
    pub local_label: String,
    pub remote_label: String,
}

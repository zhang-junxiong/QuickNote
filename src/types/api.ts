import type { EditorFormatShortcuts } from "@/features/editor/format-shortcuts";

export const ERROR_CODES = [
  "WORKSPACE_NOT_CONFIGURED",
  "WORKSPACE_INVALID",
  "WORKSPACE_NOT_FOUND",
  "INVALID_ARGUMENT",
  "INVALID_PATH",
  "PATH_OUTSIDE_WORKSPACE",
  "NOTE_NOT_FOUND",
  "NOTE_ALREADY_EXISTS",
  "EXTERNAL_MODIFICATION_CONFLICT",
  "UNSAVED_CHANGES",
  "NOT_IMPLEMENTED",
  "OCR_ENGINE_UNAVAILABLE",
  "GIT_NOT_INSTALLED",
  "GIT_NOT_A_REPOSITORY",
  "GIT_AUTHENTICATION_FAILED",
  "GIT_PERMISSION_DENIED",
  "GIT_NETWORK_ERROR",
  "GIT_MERGE_CONFLICT",
  "GIT_REPOSITORY_BUSY",
  "GIT_TIMEOUT",
  "CREDENTIAL_STORE_UNAVAILABLE",
  "VAULT_LOCKED",
  "VAULT_CHANGED",
  "CLIPBOARD_UNAVAILABLE",
  "CLIPBOARD_NO_IMAGE",
  "UNSUPPORTED_FILE_TYPE",
  "ASSET_NOT_FOUND",
  "SHORTCUT_CONFLICT",
  "SYNC_NOT_CONFIGURED",
  "CLOUD_PROVIDER_NOT_CONFIGURED",
  "CLOUD_AUTH_REQUIRED",
  "CLOUD_AUTH_STATE_MISMATCH",
  "CLOUD_REPO_PERMISSION_DENIED",
  "CLOUD_REPO_CREATE_FAILED",
  "CLOUD_RATE_LIMITED",
  "CLOUD_NETWORK_ERROR",
  "CLOUD_UNSUPPORTED",
  "CLOUD_ACCOUNT_HAS_BINDINGS",
  "AI_DISABLED",
  "AI_SCOPE_DENIED",
  "AI_CREDENTIAL_MISSING",
  "AI_AUTHENTICATION_FAILED",
  "AI_BUDGET_EXCEEDED",
  "AI_RATE_LIMITED",
  "AI_QUOTA_EXCEEDED",
  "AI_NETWORK_ERROR",
  "AI_TIMEOUT",
  "AI_PROVIDER_ERROR",
  "AI_INVALID_RESPONSE",
  "OPERATION_CANCELLED",
  "IO_ERROR",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number] | "UNKNOWN";

export interface ApiErrorPayload {
  code: ErrorCode;
  message: string;
  details?: string;
  retryable: boolean;
}

export type ThemeMode = "light" | "dark" | "system";

export interface AppConfig {
  workspaceRoot: string | null;
  theme: string;
  sidebarCollapsed: boolean;
  noteListCollapsed?: boolean;
  editorFontSize: number;
  editorAutoPairBrackets?: boolean;
  editorAutoPairMarkdown?: boolean;
  editorChineseTypingSpacing?: boolean;
  editorChineseTypingCornerQuotes?: boolean;
  editorCodeLineNumbers?: boolean;
  editorCodeWrapLongLines?: boolean;
  editorHeadingNumbering?: boolean;
  editorFormatShortcuts?: EditorFormatShortcuts;
  windowZoom?: number;
  quickCaptureShortcut: string;
  giteeRemoteUrl: string | null;
  giteeUsername: string | null;
  giteeBranch: string;
  deviceName: string;
  lastSyncAt: string | null;
  schemaVersion: number;
}

export interface ConfigPatch {
  theme?: ThemeMode;
  sidebarCollapsed?: boolean;
  noteListCollapsed?: boolean;
  editorFontSize?: number;
  editorAutoPairBrackets?: boolean;
  editorAutoPairMarkdown?: boolean;
  editorChineseTypingSpacing?: boolean;
  editorChineseTypingCornerQuotes?: boolean;
  editorCodeLineNumbers?: boolean;
  editorCodeWrapLongLines?: boolean;
  editorHeadingNumbering?: boolean;
  editorFormatShortcuts?: EditorFormatShortcuts;
  quickCaptureShortcut?: string;
  giteeRemoteUrl?: string;
  giteeUsername?: string;
  giteeBranch?: string;
  deviceName?: string;
}

export interface ShortcutStatus {
  accelerator: string;
  registered: boolean;
  error: string | null;
}

export interface WorkspaceStatus {
  configured: boolean;
  root: string | null;
  exists: boolean;
  id?: string | null;
  name?: string | null;
  state?: string | null;
}

export type WorkspaceState = "active" | "missing";

/** 工作区注册记录：`id` 为本机 UUID，`lineageId` 为跨设备共享身份。 */
export interface WorkspaceRecord {
  id: string;
  root: string;
  name: string;
  state: WorkspaceState;
  lineageId: string | null;
  lastOpenedAt: string | null;
  isCurrent: boolean;
}

export interface LegacyPendingItem {
  pathHash: string;
  path: string;
  kinds: string[];
  entryCount: number;
  bytes: number;
  recordedOwner: string | null;
  reason: string;
  ignored: boolean;
}

export interface WorkspaceDeletePreview {
  id: string;
  root: string;
  name: string;
  markdownCount: number;
  entryCount: number;
  totalBytes: number;
  /** 绑定目录身份与删除范围的确认令牌，删除时必须原样回传。 */
  deleteToken: string;
  canDelete: boolean;
  warnings: string[];
}

export interface WorkspaceDeleteResult {
  id: string;
  root: string;
  deleted: boolean;
  warnings: string[];
}

export interface WorkspaceFileRoute {
  kind: "workspace" | "external";
  absolutePath: string;
  workspaceId: string | null;
  workspaceName: string | null;
  relativePath: string | null;
}

export interface ExternalDocument {
  id: string;
  path: string;
  name: string;
  content: string;
  revision: string;
  modifiedAt: string | null;
}

export interface ExternalOpenResult {
  id: string;
  path: string;
  name: string;
  /** 是否复用了已存在的外部会话。 */
  reused: boolean;
}

export type ExternalLinkResult =
  ({ kind: "external" } & ExternalOpenResult) | { kind: "workspace" };

export interface ExternalReadingPoint {
  id: string;
  point: string;
}

export type ReadingTarget =
  ({ kind: "external" } & ExternalReadingPoint) | { kind: "workspace"; point: string };

export type ExternalReadingAction =
  | { kind: "link"; fragment: string | null; origin: ReadingTarget }
  | {
      kind: "restore";
      point: string;
      origin: ReadingTarget;
      direction: "back" | "forward";
    };

export type WorkspaceOpenRequest =
  | {
      kind: "link";
      path: string;
      workspaceId: string;
      fragment: string | null;
      origin: ExternalReadingPoint | null;
    }
  | {
      kind: "restore";
      point: string;
      direction: "back" | "forward";
      origin: ExternalReadingPoint;
    };

export interface WorkspaceRelativeLinkPreview {
  token: string;
  path: string;
  workspaceName: string | null;
}

export type WorkspaceRelativeLinkResult =
  | { kind: "external" }
  | {
      kind: "workspace";
      workspaceId: string;
      workspaceRoot: string;
      relativePath: string;
      fragment: string | null;
    };

export interface ImportExternalResult {
  document: NoteDocument;
  sourcePath: string;
  copiedAttachments: string[];
  warnings: string[];
}

export interface ImportAttachmentPreview {
  source: string;
  target: string;
  link: string;
  /** 目标附件名因重名自动追加了后缀。 */
  renamed: boolean;
}

export interface ImportPreview {
  workspaceId: string;
  workspaceName: string;
  targetParent: string;
  targetDirectory: string;
  title: string;
  plannedRelativePath: string;
  /** 目标笔记因重名自动追加了后缀。 */
  renamed: boolean;
  attachments: ImportAttachmentPreview[];
  warnings: string[];
  /** 确认时必须原样回传；目标、来源或附件变化会使预览失效。 */
  previewToken: string;
}

export interface BackupPreview {
  revision: string;
  notes: string[];
  attachments: string[];
  other: string[];
  totalBytes: number;
  draftCount: number | null;
  referencesIncomplete: boolean;
  skippedPrivate: number;
  warnings: string[];
}

export interface BackupCreateResult {
  path: string;
  bytes: number;
  entries: number;
  includeGit: boolean;
  lineageId: string | null;
  warnings: string[];
}

export interface BackupInspection {
  path: string;
  formatVersion: number;
  createdAt: string;
  workspaceLineageId: string | null;
  includeGit: boolean;
  entries: number;
  totalBytes: number;
  archiveBytes: number;
  warnings: string[];
}

export interface BackupRestoreResult {
  path: string;
  entries: number;
  totalBytes: number;
  workspaceLineageId: string | null;
  gitRestored: boolean;
  warnings: string[];
}

export interface WorkspaceEntry {
  relativePath: string;
  name: string;
  isDir: boolean;
  modifiedAt: string | null;
  size: number;
}

export interface WorkspaceScan {
  root: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
  warnings: string[];
}

export interface WorkspaceInspection {
  path: string;
  name: string;
  isEmpty: boolean;
  dirCount: number;
  markdownCount: number;
  otherCount: number;
  truncated: boolean;
  warnings: string[];
  sampleEntries: WorkspaceEntry[];
}

export interface NoteSummary {
  relativePath: string;
  title: string;
  modifiedAt: string | null;
  size: number;
  pinned: boolean;
  lastOpenedAt: string | null;
}

export interface NoteDocument {
  relativePath: string;
  content: string;
  revision: string;
  modifiedAt: string | null;
}

export interface NoteStat {
  relativePath: string;
  revision: string;
  size: number;
  modifiedAt: string | null;
}

export interface TrashItem {
  trashId: string;
  originalRelativePath: string;
  title: string;
  deletedAt: string;
  size: number;
}

export interface RecoveryDraft {
  draftId?: string;
  relativePath: string;
  content: string;
  baseRevision: string;
  savedAt: string;
}

export interface AssetInfo {
  relativePath: string;
  markdown: string;
  width: number;
  height: number;
  bytes: number;
}

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}

export interface SearchTextRange {
  from: number;
  to: number;
}

export interface SearchContentMatch extends SearchTextRange {
  text: string;
}

export interface SearchHit {
  relativePath: string;
  title: string;
  snippet: string;
  modifiedAt: string | null;
  matchInTitle: boolean;
  contentMatch?: SearchContentMatch;
  titleMatch?: SearchTextRange;
  snippetMatch?: SearchTextRange;
}

export interface HealthInfo {
  appVersion: string;
  tauriVersion: string;
  os: string;
  arch: string;
  configDir: string;
  logDir: string;
  gitAvailable: boolean;
  gitVersion: string | null;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  dirtyFiles: number;
  hasUntracked: boolean;
}

export interface CredentialStatus {
  account: string;
  configured: boolean;
}

export interface CreateNoteInput {
  parentRelativePath?: string | null;
  title: string;
  content: string;
}

export interface WriteNoteInput {
  relativePath: string;
  content: string;
  expectedRevision: string;
  /** 会话打开时所属的工作区根目录；Rust 写入口据此拒绝重定位后的迟到保存。 */
  expectedWorkspaceRoot?: string | null;
}

export type SyncChangeKind =
  "added" | "modified" | "deleted" | "renamed" | "conflict" | "delete-modify";
export type SyncDirection = "local-to-remote" | "remote-to-local" | "both";

export interface RemoteInfo {
  url: string;
  defaultBranch: string | null;
  branches: string[];
  isEmpty: boolean;
}

export type SyncMode = "disabled" | "enabled" | "paused";

export interface SyncStatus {
  syncMode: SyncMode;
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  tokenConfigured: boolean;
  isRepo: boolean;
  currentBranch: string | null;
  lastSyncAt: string | null;
  cloudProvider: string | null;
  cloudAccountLogin: string | null;
  cloudRepository: string | null;
  bindingMode: string | null;
}

export interface CloudProviderInfo {
  id: string;
  name: string;
  configured: boolean;
  deviceFlow: boolean;
  createPersonalRepo: boolean;
  createOrgRepo: boolean;
  installUrl: string | null;
  message: string | null;
}

export interface CloudAccount {
  id: string;
  provider: string;
  providerUserId: string;
  login: string;
  displayName: string | null;
  avatarUrl: string | null;
  status: "active" | "needs_reauth" | "revoked";
  tokenExpiresAt: string | null;
  refreshExpiresAt: string | null;
  bindingCount: number;
  lastUsedAt: string | null;
}

export interface CloudLoginStart {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface CloudLoginPoll {
  status: "pending" | "success" | "expired" | "denied" | "error";
  account: CloudAccount | null;
  message: string | null;
  interval: number | null;
}

export interface RepositoryPermissions {
  admin: boolean;
  push: boolean;
  pull: boolean;
}

export interface CloudRepository {
  provider: string;
  providerRepoId: string;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  cloneUrlHttps: string;
  htmlUrl: string;
  private: boolean;
  visibility: string;
  defaultBranch: string;
  ownerType: string;
  permissions: RepositoryPermissions | null;
  isEmpty: boolean | null;
  updatedAt: string | null;
}

export interface CloudRepositoryPage {
  items: CloudRepository[];
  page: number;
  perPage: number;
  total: number | null;
  hasMore: boolean;
  warnings: string[];
}

export interface CloudOrganization {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface CreateCloudRepositoryRequest {
  ownerType: "user" | "organization";
  organization?: string | null;
  name: string;
  description?: string | null;
  private?: boolean;
  defaultBranch?: string | null;
}

export interface CloudBinding {
  workspaceHash: string;
  mode: "pat" | "oauth";
  provider: string;
  accountId: string | null;
  accountLogin: string | null;
  repository: CloudRepository | null;
  remoteUrl: string;
  branch: string;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CloudBindingResult {
  binding: CloudBinding;
  warnings: string[];
  remoteEmpty: boolean;
  isRepo: boolean;
  hasHead: boolean;
}

export interface CloudSyncStatus {
  accountStatus: CloudAccount["status"] | null;
  bindingMode: string | null;
  accountLogin: string | null;
  repositoryFullName: string | null;
  provider: string | null;
  remoteUrl: string | null;
  branch: string | null;
}

export interface SyncChange {
  path: string;
  kind: SyncChangeKind;
  direction: SyncDirection;
  isBinary: boolean;
  oldPath: string | null;
}

export interface TeamBinding {
  id: string;
  accountId: string;
  accountLogin: string;
  repositoryId: string;
  owner: string;
  repository: string;
  branch: string;
  remoteDirectory: string;
  remoteUrl: string;
}

export type TeamChoice = "local" | "remote" | "both";
export interface TeamDecisions {
  originalRevision: string;
  choices: { path: string; choice: TeamChoice }[];
}

export interface TeamConflict {
  path: string;
  localId: string | null;
  remoteId: string | null;
  localText: string | null;
  remoteText: string | null;
  protected: boolean;
}
export interface TeamPreview {
  details?: TeamConflict[];
  resolutions?: { path: string; choice: TeamChoice; copy: string | null }[];
  revision: string;
  localChanges: SyncChange[];
  remoteChanges: SyncChange[];
  conflicts: SyncChange[];
  canExecute: boolean;
  remoteHead: string;
}

export interface TeamResult {
  uploaded: number;
  downloaded: number;
  message: string;
}

export interface SyncPreview {
  revision: string | null;
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  repoInitialized: boolean;
  requiresInit: boolean;
  initialPull?: boolean;
  availableFolders?: string[];
  remoteEmpty: boolean;
  localChanges: SyncChange[];
  remoteChanges: SyncChange[];
  conflicts: SyncChange[];
  blockedFiles: string[];
  ahead: number;
  behind: number;
  canAutoSync: boolean;
  warnings: string[];
  lastSyncAt: string | null;
}

export type SyncFolderScope = string[] | null;

export interface SyncResult {
  success: boolean;
  initialized: boolean;
  committed: boolean;
  merged: boolean;
  pushed: boolean;
  pulled: number;
  added: number;
  modified: number;
  deleted: number;
  pushedFiles: number;
  message: string;
  warnings: string[];
}

export interface SyncRecord {
  id: string;
  finishedAt: string;
  device: string;
  result: string;
  added: number;
  modified: number;
  deleted: number;
  pulled: number;
  pushed: number;
  message: string;
}

export interface ConflictDetail {
  revision: string | null;
  path: string;
  localContent: string | null;
  remoteContent: string | null;
  baseContent: string | null;
  isBinary: boolean;
  localLabel: string;
  remoteLabel: string;
}

export type ConflictAction = "keep-local" | "keep-remote" | "save-both" | "save-merged";

export interface AsyncState {
  pending: boolean;
  error: string | null;
}

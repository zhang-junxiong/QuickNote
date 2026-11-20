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
  "GIT_NOT_INSTALLED",
  "GIT_NOT_A_REPOSITORY",
  "GIT_AUTHENTICATION_FAILED",
  "GIT_PERMISSION_DENIED",
  "GIT_NETWORK_ERROR",
  "GIT_MERGE_CONFLICT",
  "GIT_REPOSITORY_BUSY",
  "GIT_TIMEOUT",
  "CREDENTIAL_STORE_UNAVAILABLE",
  "CLIPBOARD_UNAVAILABLE",
  "CLIPBOARD_NO_IMAGE",
  "UNSUPPORTED_FILE_TYPE",
  "ASSET_NOT_FOUND",
  "SHORTCUT_CONFLICT",
  "SYNC_NOT_CONFIGURED",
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
  editorFontSize: number;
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
  editorFontSize?: number;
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

export interface SearchHit {
  relativePath: string;
  title: string;
  snippet: string;
  modifiedAt: string | null;
  matchInTitle: boolean;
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
}

export type SyncChangeKind = "added" | "modified" | "deleted" | "renamed" | "conflict";
export type SyncDirection = "local-to-remote" | "remote-to-local" | "both";

export interface RemoteInfo {
  url: string;
  defaultBranch: string | null;
  branches: string[];
  isEmpty: boolean;
}

export interface SyncStatus {
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  tokenConfigured: boolean;
  isRepo: boolean;
  currentBranch: string | null;
  lastSyncAt: string | null;
}

export interface SyncChange {
  path: string;
  kind: SyncChangeKind;
  direction: SyncDirection;
  isBinary: boolean;
  oldPath: string | null;
}

export interface SyncPreview {
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  repoInitialized: boolean;
  requiresInit: boolean;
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

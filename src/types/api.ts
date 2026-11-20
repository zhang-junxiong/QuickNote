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
  schemaVersion: number;
}

export interface ConfigPatch {
  theme?: ThemeMode;
  sidebarCollapsed?: boolean;
  editorFontSize?: number;
  quickCaptureShortcut?: string;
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

export interface SyncPreview {
  canAutoSync: boolean;
  warnings: string[];
}

export interface AsyncState {
  pending: boolean;
  error: string | null;
}

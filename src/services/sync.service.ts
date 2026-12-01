import { invokeCommand } from "./ipc";
import type {
  ConflictAction,
  ConflictDetail,
  SyncFolderScope,
  SyncMode,
  SyncPreview,
  SyncRecord,
  SyncResult,
  SyncStatus,
} from "@/types/api";

export const syncService = {
  getStatus: (workspaceId?: string) =>
    invokeCommand<SyncStatus>("sync_get_status", { workspaceId }),
  setMode: (mode: SyncMode, workspaceId: string) =>
    invokeCommand<SyncMode>("sync_set_mode", { mode, workspaceId }),
  getScope: (workspaceId: string) =>
    invokeCommand<SyncFolderScope>("sync_get_scope", { workspaceId }),
  setScope: (folders: SyncFolderScope, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<SyncFolderScope>("sync_set_scope", {
      folders,
      workspaceId,
      expectedWorkspaceRoot,
    }),
  preview: (workspaceId: string) => invokeCommand<SyncPreview>("sync_preview", { workspaceId }),
  execute: (expectedRevision: string, workspaceId: string) =>
    invokeCommand<SyncResult>("sync_execute", { expectedRevision, workspaceId }),
  cancel: (workspaceId: string) => invokeCommand<void>("sync_cancel", { workspaceId }),
  history: (workspaceId: string) =>
    invokeCommand<SyncRecord[]>("sync_get_history", { workspaceId }),
  conflictDetail: (path: string, workspaceId: string) =>
    invokeCommand<ConflictDetail>("sync_conflict_detail", { path, workspaceId }),
  resolveConflict: (
    path: string,
    action: ConflictAction,
    expectedRevision: string,
    workspaceId: string,
    mergedContent?: string,
  ) =>
    invokeCommand<number>("sync_resolve_conflict", {
      path,
      action,
      expectedRevision,
      workspaceId,
      mergedContent: mergedContent ?? null,
    }),
  clearResolutions: (workspaceId: string) =>
    invokeCommand<void>("sync_clear_resolutions", { workspaceId }),
};

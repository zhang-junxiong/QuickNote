import { invokeCommand } from "./ipc";
import type {
  ConflictAction,
  ConflictDetail,
  SyncPreview,
  SyncRecord,
  SyncResult,
  SyncStatus,
} from "@/types/api";

export const syncService = {
  getStatus: () => invokeCommand<SyncStatus>("sync_get_status"),
  preview: () => invokeCommand<SyncPreview>("sync_preview"),
  execute: () => invokeCommand<SyncResult>("sync_execute"),
  cancel: () => invokeCommand<void>("sync_cancel"),
  history: () => invokeCommand<SyncRecord[]>("sync_get_history"),
  conflictDetail: (path: string) => invokeCommand<ConflictDetail>("sync_conflict_detail", { path }),
  resolveConflict: (path: string, action: ConflictAction, mergedContent?: string) =>
    invokeCommand<number>("sync_resolve_conflict", {
      path,
      action,
      mergedContent: mergedContent ?? null,
    }),
  clearResolutions: () => invokeCommand<void>("sync_clear_resolutions"),
};

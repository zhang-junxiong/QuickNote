import { invokeCommand } from "./ipc";
import type { RecoveryDraft } from "@/types/api";

export const recoveryService = {
  put: (relativePath: string, content: string, baseRevision: string, workspaceId?: string | null) =>
    invokeCommand<void>("recovery_put", {
      relativePath,
      content,
      baseRevision,
      workspaceId: workspaceId ?? null,
    }),
  get: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<RecoveryDraft | null>("recovery_get", {
      relativePath,
      workspaceId: workspaceId ?? null,
    }),
  list: (workspaceId?: string | null) =>
    invokeCommand<RecoveryDraft[]>("recovery_list", { workspaceId: workspaceId ?? null }),
  remove: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<void>("recovery_delete", { relativePath, workspaceId: workspaceId ?? null }),
};

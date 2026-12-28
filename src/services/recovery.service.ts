import { invokeCommand } from "./ipc";
import type { RecoveryDraft } from "@/types/api";

// Serialize requests from this window so a delayed snapshot cannot win a later edit.
let tail: Promise<void> = Promise.resolve();
function enqueue(write: () => Promise<void>) {
  const result = tail.then(write, write);
  tail = result;
  return result;
}

export const recoveryService = {
  put: (
    relativePath: string,
    content: string,
    baseRevision: string,
    workspaceId?: string | null,
    writer?: string,
  ) =>
    enqueue(() =>
      invokeCommand<void>("recovery_put", {
        writer,
        relativePath,
        content,
        baseRevision,
        workspaceId: workspaceId ?? null,
      }),
    ),
  get: (relativePath: string, workspaceId?: string | null) =>
    invokeCommand<RecoveryDraft | null>("recovery_get", {
      relativePath,
      workspaceId: workspaceId ?? null,
    }),
  list: (workspaceId?: string | null) =>
    invokeCommand<RecoveryDraft[]>("recovery_list", { workspaceId: workspaceId ?? null }),
  remove: (draft: RecoveryDraft, workspaceId?: string | null) => {
    if (!draft.draftId) return Promise.reject(new Error("请重新加载待处理草稿"));
    return enqueue(() =>
      invokeCommand<void>("recovery_delete", {
        relativePath: draft.relativePath,
        draftId: draft.draftId,
        workspaceId: workspaceId ?? null,
      }),
    );
  },
};

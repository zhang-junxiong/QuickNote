import { invokeCommand } from "./ipc";
import type { RecoveryDraft } from "@/types/api";

export const recoveryService = {
  put: (relativePath: string, content: string, baseRevision: string) =>
    invokeCommand<void>("recovery_put", { relativePath, content, baseRevision }),
  get: (relativePath: string) =>
    invokeCommand<RecoveryDraft | null>("recovery_get", { relativePath }),
  list: () => invokeCommand<RecoveryDraft[]>("recovery_list"),
  remove: (relativePath: string) => invokeCommand<void>("recovery_delete", { relativePath }),
};

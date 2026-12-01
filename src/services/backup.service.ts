import { invokeCommand } from "./ipc";
import type { BackupCreateResult, BackupInspection, BackupRestoreResult } from "@/types/api";

export const backupService = {
  pickOutput: () => invokeCommand<string | null>("backup_pick_output"),
  pickArchive: () => invokeCommand<string | null>("backup_pick_archive"),
  pickTarget: () => invokeCommand<string | null>("backup_pick_target"),
  create: (outputPath: string, includeGit: boolean, workspaceId?: string | null) =>
    invokeCommand<BackupCreateResult>("backup_create", {
      outputPath,
      includeGit,
      workspaceId: workspaceId ?? null,
    }),
  inspect: (path: string) => invokeCommand<BackupInspection>("backup_inspect", { path }),
  restore: (path: string, targetParent: string, directoryName?: string | null) =>
    invokeCommand<BackupRestoreResult>("backup_restore", {
      path,
      targetParent,
      directoryName: directoryName ?? null,
    }),
};

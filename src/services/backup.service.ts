import { invokeCommand } from "./ipc";
import type {
  BackupPreview,
  BackupCreateResult,
  BackupInspection,
  BackupRestoreResult,
} from "@/types/api";

export const backupService = {
  pickOutput: () => invokeCommand<string | null>("backup_pick_output"),
  pickArchive: () => invokeCommand<string | null>("backup_pick_archive"),
  pickTarget: () => invokeCommand<string | null>("backup_pick_target"),
  preview: (workspaceId: string, expectedWorkspaceRoot: string, includeGit: boolean) =>
    invokeCommand<BackupPreview>("backup_preview", {
      workspaceId,
      expectedWorkspaceRoot,
      includeGit,
    }),
  create: (
    outputPath: string,
    includeGit: boolean,
    workspaceId: string,
    expectedRevision: string,
  ) =>
    invokeCommand<BackupCreateResult>("backup_create", {
      outputPath,
      includeGit,
      workspaceId,
      expectedRevision,
    }),
  inspect: (path: string) => invokeCommand<BackupInspection>("backup_inspect", { path }),
  restore: (path: string, targetParent: string, directoryName?: string | null) =>
    invokeCommand<BackupRestoreResult>("backup_restore", {
      path,
      targetParent,
      directoryName: directoryName ?? null,
    }),
};

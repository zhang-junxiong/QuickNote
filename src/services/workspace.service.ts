import { invokeCommand } from "./ipc";
import type {
  LegacyPendingItem,
  WorkspaceDeletePreview,
  WorkspaceDeleteResult,
  WorkspaceFileRoute,
  WorkspaceInspection,
  WorkspaceRecord,
  WorkspaceScan,
  WorkspaceStatus,
} from "@/types/api";

export interface FolderRecyclePreview {
  token: string;
  files: number;
  bytes: number;
}
export const workspaceService = {
  showFolder: (relativePath: string, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<void>("folder_show", { relativePath, workspaceId, expectedWorkspaceRoot }),
  recyclePreview: (relativePath: string, workspaceId: string, expectedWorkspaceRoot: string) =>
    invokeCommand<FolderRecyclePreview>("folder_recycle_preview", {
      relativePath,
      workspaceId,
      expectedWorkspaceRoot,
    }),
  recycleFolder: (
    relativePath: string,
    workspaceId: string,
    expectedWorkspaceRoot: string,
    token: string,
  ) =>
    invokeCommand<void>("folder_recycle", {
      relativePath,
      workspaceId,
      expectedWorkspaceRoot,
      token,
      confirm: true,
    }),
  getStatus: () => invokeCommand<WorkspaceStatus>("workspace_get_status"),
  list: () => invokeCommand<WorkspaceRecord[]>("workspace_list"),
  inspectRoot: (path: string) =>
    invokeCommand<WorkspaceInspection>("workspace_inspect_root", { path }),
  selectRoot: () => invokeCommand<WorkspaceInspection | null>("workspace_select_root"),
  setRoot: (path: string) => invokeCommand<WorkspaceStatus>("workspace_set_root", { path }),
  addRoot: (path: string) => invokeCommand<WorkspaceStatus>("workspace_add_root", { path }),
  switchTo: (workspaceId: string) =>
    invokeCommand<WorkspaceStatus>("workspace_switch", { workspaceId }),
  relocate: (workspaceId: string, path: string) =>
    invokeCommand<WorkspaceStatus>("workspace_relocate", { workspaceId, path }),
  remove: (workspaceId: string) =>
    invokeCommand<WorkspaceStatus>("workspace_remove", { workspaceId }),
  deletePreview: (workspaceId: string) =>
    invokeCommand<WorkspaceDeletePreview>("workspace_delete_preview", { workspaceId }),
  deletePermanently: (workspaceId: string, expectedRoot: string, expectedToken: string) =>
    invokeCommand<WorkspaceDeleteResult>("workspace_delete_permanently", {
      workspaceId,
      expectedRoot,
      expectedToken,
      confirm: true,
    }),
  scan: (workspaceId?: string | null) =>
    invokeCommand<WorkspaceScan>("workspace_scan", { workspaceId: workspaceId ?? null }),
  createFolder: (
    name: string,
    parent: string | null,
    workspaceId: string,
    expectedWorkspaceRoot: string,
  ) => invokeCommand<string>("folder_create", { name, parent, workspaceId, expectedWorkspaceRoot }),
  resolveFile: (path: string, inferMarkdownExtension = false) =>
    invokeCommand<WorkspaceFileRoute>("workspace_resolve_file", {
      path,
      ...(inferMarkdownExtension ? { inferMarkdownExtension } : {}),
    }),
  legacyPending: () => invokeCommand<LegacyPendingItem[]>("workspace_legacy_pending"),
  claimLegacy: (pathHash: string, workspaceId: string) =>
    invokeCommand<WorkspaceStatus>("workspace_legacy_claim", {
      pathHash,
      workspaceId,
      confirm: true,
    }),
  ignoreLegacy: (pathHash: string) => invokeCommand<void>("workspace_legacy_ignore", { pathHash }),
};

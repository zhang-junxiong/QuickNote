import { invokeCommand } from "./ipc";
import type { WorkspaceInspection, WorkspaceScan, WorkspaceStatus } from "@/types/api";

export const workspaceService = {
  getStatus: () => invokeCommand<WorkspaceStatus>("workspace_get_status"),
  inspectRoot: (path: string) =>
    invokeCommand<WorkspaceInspection>("workspace_inspect_root", { path }),
  selectRoot: () => invokeCommand<WorkspaceInspection | null>("workspace_select_root"),
  setRoot: (path: string) => invokeCommand<WorkspaceStatus>("workspace_set_root", { path }),
  scan: () => invokeCommand<WorkspaceScan>("workspace_scan"),
};

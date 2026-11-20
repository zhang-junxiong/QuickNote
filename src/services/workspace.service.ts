import { invokeCommand } from "./ipc";
import type { WorkspaceScan, WorkspaceStatus } from "@/types/api";

export const workspaceService = {
  getStatus: () => invokeCommand<WorkspaceStatus>("workspace_get_status"),
  selectRoot: () => invokeCommand<WorkspaceStatus | null>("workspace_select_root"),
  setRoot: (path: string) => invokeCommand<WorkspaceStatus>("workspace_set_root", { path }),
  scan: () => invokeCommand<WorkspaceScan>("workspace_scan"),
};

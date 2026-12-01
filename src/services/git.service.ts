import { invokeCommand } from "./ipc";
import type { AppConfig, GitStatus, RemoteInfo, WorkspaceInspection } from "@/types/api";

export const gitService = {
  status: () => invokeCommand<GitStatus>("git_get_status"),
  configureRemote: (input: {
    remoteUrl: string;
    username?: string;
    branch?: string;
    deviceName?: string;
    /** 显式目标工作区；缺省为当前工作区。 */
    workspaceId?: string;
  }) =>
    invokeCommand<AppConfig>("git_configure_remote", {
      remoteUrl: input.remoteUrl,
      username: input.username ?? null,
      branch: input.branch ?? null,
      deviceName: input.deviceName ?? null,
      workspaceId: input.workspaceId ?? null,
    }),
  testRemote: (workspaceId: string) =>
    invokeCommand<RemoteInfo>("git_test_remote", { workspaceId }),
  disconnectRemote: (workspaceId: string) =>
    invokeCommand<AppConfig>("git_disconnect_remote", { workspaceId }),
  cloneRepository: (input: {
    targetPath: string;
    branch?: string;
    /** 发起克隆时确认的来源工作区；等待期间切换当前工作区不得改变它。 */
    workspaceId?: string;
    expectedRemoteUrl?: string;
    expectedAccountId?: string;
  }) =>
    invokeCommand<WorkspaceInspection>("sync_clone_repository", {
      targetPath: input.targetPath,
      branch: input.branch ?? null,
      workspaceId: input.workspaceId ?? null,
      expectedRemoteUrl: input.expectedRemoteUrl ?? null,
      expectedAccountId: input.expectedAccountId ?? null,
    }),
};

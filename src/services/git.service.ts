import { invokeCommand } from "./ipc";
import type { AppConfig, GitStatus, RemoteInfo, WorkspaceInspection } from "@/types/api";

export const gitService = {
  status: () => invokeCommand<GitStatus>("git_get_status"),
  configureRemote: (input: {
    remoteUrl: string;
    username?: string;
    branch?: string;
    deviceName?: string;
  }) =>
    invokeCommand<AppConfig>("git_configure_remote", {
      remoteUrl: input.remoteUrl,
      username: input.username ?? null,
      branch: input.branch ?? null,
      deviceName: input.deviceName ?? null,
    }),
  testRemote: () => invokeCommand<RemoteInfo>("git_test_remote"),
  disconnectRemote: () => invokeCommand<AppConfig>("git_disconnect_remote"),
  cloneRepository: (targetPath: string, branch?: string) =>
    invokeCommand<WorkspaceInspection>("sync_clone_repository", {
      targetPath,
      branch: branch ?? null,
    }),
};

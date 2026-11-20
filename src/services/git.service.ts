import { invokeCommand } from "./ipc";
import type { GitStatus, SyncPreview } from "@/types/api";

export const gitService = {
  getStatus: () => invokeCommand<GitStatus>("git_get_status"),

  // M5 接口契约；当前后端返回 NOT_IMPLEMENTED。
  configureRemote: (remoteUrl: string) =>
    invokeCommand<void>("git_configure_remote", { remoteUrl }),
  testRemote: () => invokeCommand<void>("git_test_remote"),
  preview: () => invokeCommand<SyncPreview>("sync_preview"),
  execute: () => invokeCommand<void>("sync_execute"),
  cancel: () => invokeCommand<void>("sync_cancel"),
};

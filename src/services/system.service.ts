import { invokeCommand } from "./ipc";
import type { HealthInfo, ShortcutStatus } from "@/types/api";

interface WorkspaceAttachmentScope {
  workspaceId: string;
  expectedWorkspaceRoot: string;
  sourceRelativePath: string;
}

export const systemService = {
  healthCheck: () => invokeCommand<HealthInfo>("system_health_check"),
  showMainWindow: () => invokeCommand<void>("system_show_main_window"),
  hideMainWindow: () => invokeCommand<void>("system_hide_main_window"),
  showQuickWindow: () => invokeCommand<void>("system_show_quick_window"),
  closeQuickWindow: () => invokeCommand<void>("system_close_quick_window"),
  shortcutStatus: () => invokeCommand<ShortcutStatus>("system_shortcut_status"),
  registerShortcut: (accelerator: string) =>
    invokeCommand<ShortcutStatus>("system_register_shortcut", { accelerator }),
  unregisterShortcut: () => invokeCommand<void>("system_unregister_shortcut"),
  openUrl: (url: string) => invokeCommand<void>("system_open_url", { url }),
  openWorkspaceAttachment: (input: WorkspaceAttachmentScope & { relativePath: string }) =>
    invokeCommand<void>("system_open_workspace_attachment", { input }),
  pickWorkspaceAttachment: (input: WorkspaceAttachmentScope) =>
    invokeCommand<string | null>("system_pick_workspace_attachment", { input }),
  openDefaultApps: () => invokeCommand<void>("system_open_default_apps"),
  defaultAppsPrompt: () => invokeCommand<boolean>("system_default_apps_prompt"),
  dismissDefaultAppsPrompt: () => invokeCommand<void>("system_dismiss_default_apps_prompt"),
  setZoom: (factor: number, persist = false) =>
    invokeCommand<void>("system_set_zoom", { factor, persist }),
  quit: () => invokeCommand<void>("system_quit"),
  requestQuit: () => invokeCommand<void>("system_request_quit"),
  quitReady: (generation: number, success: boolean, message?: string) =>
    invokeCommand<void>("system_quit_ready", {
      generation,
      success,
      message: message ?? null,
    }),
  flushQuickWindow: (workspaceId?: string) =>
    invokeCommand<boolean>("system_flush_quick_window", { workspaceId }),
  syncFlushReady: (generation: number, success: boolean, message?: string) =>
    invokeCommand<void>("system_sync_flush_ready", {
      generation,
      success,
      message: message ?? null,
    }),
};

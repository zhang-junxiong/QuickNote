import { invokeCommand } from "./ipc";
import type { HealthInfo, ShortcutStatus } from "@/types/api";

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
  setZoom: (factor: number) => invokeCommand<void>("system_set_zoom", { factor }),
  quit: () => invokeCommand<void>("system_quit"),
  requestQuit: () => invokeCommand<void>("system_request_quit"),
  quitReady: (label: string, success: boolean, message?: string) =>
    invokeCommand<void>("system_quit_ready", {
      label,
      success,
      message: message ?? null,
    }),
  flushQuickWindow: () => invokeCommand<boolean>("system_flush_quick_window"),
  syncFlushReady: (generation: number, success: boolean, message?: string) =>
    invokeCommand<void>("system_sync_flush_ready", {
      generation,
      success,
      message: message ?? null,
    }),
};

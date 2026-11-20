import { invokeCommand } from "./ipc";
import type { HealthInfo } from "@/types/api";

export const systemService = {
  healthCheck: () => invokeCommand<HealthInfo>("system_health_check"),
  showMainWindow: () => invokeCommand<void>("system_show_main_window"),
  openUrl: (url: string) => invokeCommand<void>("system_open_url", { url }),
  setZoom: (factor: number) => invokeCommand<void>("system_set_zoom", { factor }),
  quit: () => invokeCommand<void>("system_quit"),

  // M4 接口契约；当前后端返回 NOT_IMPLEMENTED。
  registerShortcut: (accelerator: string) =>
    invokeCommand<void>("system_register_shortcut", { accelerator }),
  unregisterShortcut: () => invokeCommand<void>("system_unregister_shortcut"),
  showQuickWindow: () => invokeCommand<void>("system_show_quick_window"),
};

import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { configService } from "@/services/config.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useToastStore } from "./toast";
import type { ConfigPatch, ShortcutStatus, ThemeMode } from "@/types/api";

export const DEFAULT_QUICK_CAPTURE_SHORTCUT = "Ctrl+Shift+N";

function isThemeMode(value: string): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

function systemPrefersDark(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

export const useAppStore = defineStore("app", () => {
  const theme = ref<ThemeMode>("system");
  const editorFontSize = ref(15);
  const sidebarCollapsed = ref(false);
  const quickCaptureShortcut = ref(DEFAULT_QUICK_CAPTURE_SHORTCUT);
  const initialized = ref(false);
  const version = __APP_VERSION__;
  const toast = useToastStore();

  const effectiveTheme = computed<"light" | "dark">(() =>
    theme.value === "system" ? (systemPrefersDark() ? "dark" : "light") : theme.value,
  );

  function applyTheme() {
    document.documentElement.dataset.theme = effectiveTheme.value;
  }

  async function initialize() {
    try {
      const config = await configService.get();
      theme.value = isThemeMode(config.theme) ? config.theme : "system";
      editorFontSize.value = config.editorFontSize;
      sidebarCollapsed.value = config.sidebarCollapsed;
      quickCaptureShortcut.value = config.quickCaptureShortcut || DEFAULT_QUICK_CAPTURE_SHORTCUT;
    } catch (error) {
      const apiError = normalizeApiError(error);
      toast.error(`读取应用配置失败：${apiError.message}`);
    } finally {
      applyTheme();
      initialized.value = true;
    }
  }

  async function updateConfig(patch: ConfigPatch) {
    try {
      const config = await configService.update(patch);
      theme.value = isThemeMode(config.theme) ? config.theme : theme.value;
      editorFontSize.value = config.editorFontSize;
      sidebarCollapsed.value = config.sidebarCollapsed;
      quickCaptureShortcut.value = config.quickCaptureShortcut || DEFAULT_QUICK_CAPTURE_SHORTCUT;
      applyTheme();
    } catch (error) {
      const apiError = normalizeApiError(error);
      toast.error(`保存配置失败：${apiError.message}`);
    }
  }

  async function setTheme(next: ThemeMode) {
    theme.value = next;
    applyTheme();
    await updateConfig({ theme: next });
  }

  async function cycleTheme() {
    const order: ThemeMode[] = ["light", "dark", "system"];
    const index = order.indexOf(theme.value);
    const next = order[(index + 1) % order.length] ?? "system";
    await setTheme(next);
  }

  async function toggleSidebar() {
    sidebarCollapsed.value = !sidebarCollapsed.value;
    await updateConfig({ sidebarCollapsed: sidebarCollapsed.value });
  }

  /** 注册全局快捷键；失败时显示冲突原因并保留旧快捷键。 */
  async function setQuickCaptureShortcut(accelerator: string): Promise<boolean> {
    try {
      const status = await systemService.registerShortcut(accelerator);
      quickCaptureShortcut.value = status.accelerator;
      toast.success(`快速记录快捷键已更新为 ${status.accelerator}`);
      return true;
    } catch (error) {
      const apiError = normalizeApiError(error);
      toast.error(`快捷键设置失败：${apiError.message}`);
      return false;
    }
  }

  /** 查询启动注册结果；被占用时向用户显示明确提示。 */
  async function refreshShortcutStatus(): Promise<ShortcutStatus | null> {
    try {
      const status = await systemService.shortcutStatus();
      quickCaptureShortcut.value = status.accelerator;
      if (!status.registered) {
        toast.error(status.error ?? `快捷键 ${status.accelerator} 未注册成功`);
      }
      return status;
    } catch {
      return null;
    }
  }

  if (typeof window.matchMedia === "function") {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (theme.value === "system") applyTheme();
    });
  }

  return {
    theme,
    effectiveTheme,
    editorFontSize,
    sidebarCollapsed,
    quickCaptureShortcut,
    initialized,
    version,
    initialize,
    setTheme,
    cycleTheme,
    toggleSidebar,
    setQuickCaptureShortcut,
    refreshShortcutStatus,
  };
});

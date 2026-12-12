import { defineStore } from "pinia";
import { computed, reactive, ref, toRefs } from "vue";
import { configService } from "@/services/config.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import {
  formatShortcutEntries,
  normalizeEditorFormatShortcuts,
  validateEditorFormatShortcuts,
  type EditorFormatShortcuts,
} from "@/features/editor/format-shortcuts";
import {
  isWindowZoom,
  steppedWindowZoom,
  WINDOW_ZOOM_DEFAULT,
} from "@/features/settings/window-zoom";
import { useToastStore } from "./toast";
import type { AppConfig, ConfigPatch, ShortcutStatus, ThemeMode } from "@/types/api";

export const DEFAULT_QUICK_CAPTURE_SHORTCUT = "Ctrl+Shift+N";

export type EditorAutoPairField = "editorAutoPairBrackets" | "editorAutoPairMarkdown";
export type EditorChineseTypingField =
  "editorChineseTypingSpacing" | "editorChineseTypingCornerQuotes";
const editorDisplayDefaults = {
  editorCodeLineNumbers: false,
  editorCodeWrapLongLines: true,
  editorHeadingNumbering: false,
};
export type EditorDisplayField = keyof typeof editorDisplayDefaults;
const editorDisplayFields = Object.keys(editorDisplayDefaults) as EditorDisplayField[];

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
  const editorAutoPairBrackets = ref(false);
  const editorAutoPairMarkdown = ref(false);
  const editorAutoPairBusy = ref(false);
  const editorAutoPairFields = { editorAutoPairBrackets, editorAutoPairMarkdown };
  const editorChineseTyping = toRefs(
    reactive({
      editorChineseTypingSpacing: false,
      editorChineseTypingCornerQuotes: false,
    }),
  );
  const editorChineseTypingBusy = ref(false);
  let chineseTypingRevision = 0;
  const editorDisplay = toRefs(reactive({ ...editorDisplayDefaults }));
  const editorDisplayBusy = reactive({
    editorCodeLineNumbers: false,
    editorCodeWrapLongLines: false,
    editorHeadingNumbering: false,
  });
  const editorDisplayWrites = {
    editorCodeLineNumbers: 0,
    editorCodeWrapLongLines: 0,
    editorHeadingNumbering: 0,
  };
  const windowZoom = ref(WINDOW_ZOOM_DEFAULT);
  const pendingZoom = ref(0);
  let requestedZoom = WINDOW_ZOOM_DEFAULT;
  let zoomQueue = Promise.resolve();
  let latestZoomRequest = 0;
  const sidebarCollapsed = ref(false);
  const noteListCollapsed = ref(false);
  let noteListWrites = Promise.resolve();
  let noteListRevision = 0;
  const quickCaptureShortcut = ref(DEFAULT_QUICK_CAPTURE_SHORTCUT);
  const editorFormatShortcuts = ref<EditorFormatShortcuts>({});
  const shortcutSettingsBusy = ref(false);
  let shortcutSettingsRevision = 0;
  let editorPreferencesRead = 0;
  let editorPreferencesRefresh: Promise<void> | undefined;
  const initialized = ref(false);
  const version = __APP_VERSION__;
  const toast = useToastStore();

  const effectiveTheme = computed<"light" | "dark">(() =>
    theme.value === "system" ? (systemPrefersDark() ? "dark" : "light") : theme.value,
  );

  function applyTheme() {
    document.documentElement.dataset.theme = effectiveTheme.value;
  }

  /** 字号写入 CSS 变量，主窗口、快速记录与外部文档共用同一设置。 */
  function applyEditorFontSize() {
    document.documentElement.style.setProperty("--editor-font-size", `${editorFontSize.value}px`);
  }

  function shortcutsChanged(overrides: EditorFormatShortcuts): boolean {
    return formatShortcutEntries.some(
      ({ action }) => editorFormatShortcuts.value[action] !== overrides[action],
    );
  }

  function applyShortcutSettings(config: AppConfig) {
    const globalShortcut = config.quickCaptureShortcut || DEFAULT_QUICK_CAPTURE_SHORTCUT;
    quickCaptureShortcut.value = globalShortcut;
    const overrides = normalizeEditorFormatShortcuts(config.editorFormatShortcuts, globalShortcut);
    if (shortcutsChanged(overrides)) editorFormatShortcuts.value = overrides;
  }

  function applyChineseTyping(config: AppConfig) {
    editorChineseTyping.editorChineseTypingSpacing.value =
      config.editorChineseTypingSpacing === true;
    editorChineseTyping.editorChineseTypingCornerQuotes.value =
      config.editorChineseTypingCornerQuotes === true;
  }

  /** Focus refresh shares saved preferences with separately opened editor windows. */
  function refreshEditorPreferences(): Promise<void> {
    if (!initialized.value) return Promise.resolve();
    if (editorPreferencesRefresh) return editorPreferencesRefresh;
    const revision = shortcutSettingsBusy.value ? null : shortcutSettingsRevision;
    const typingRevision = editorChineseTypingBusy.value ? null : chineseTypingRevision;
    const request = ++editorPreferencesRead;
    editorPreferencesRefresh = configService
      .get()
      .then((config) => {
        if (request !== editorPreferencesRead) return;
        if (revision === shortcutSettingsRevision && !shortcutSettingsBusy.value) {
          applyShortcutSettings(config);
        }
        if (typingRevision === chineseTypingRevision && !editorChineseTypingBusy.value) {
          applyChineseTyping(config);
        }
      })
      .catch(() => {
        // Keep the last known preferences if a background refresh is unavailable.
      })
      .finally(() => {
        editorPreferencesRefresh = undefined;
      });
    return editorPreferencesRefresh;
  }

  async function initialize() {
    // The sync screen also refreshes config. Its GET may have taken a snapshot
    // before a settings PATCH completed, even if the GET's reply arrives last.
    const displayRevisions = new Map<EditorDisplayField, number>();
    for (const field of editorDisplayFields) {
      if (!editorDisplayBusy[field]) displayRevisions.set(field, editorDisplayWrites[field]);
    }
    const shortcutRevision = shortcutSettingsBusy.value ? null : shortcutSettingsRevision;
    const typingRevision = editorChineseTypingBusy.value ? null : chineseTypingRevision;
    const request = ++editorPreferencesRead;
    try {
      const config = await configService.get();
      theme.value = isThemeMode(config.theme) ? config.theme : "system";
      editorFontSize.value = config.editorFontSize;
      editorAutoPairBrackets.value = config.editorAutoPairBrackets === true;
      editorAutoPairMarkdown.value = config.editorAutoPairMarkdown === true;
      for (const [field, revision] of displayRevisions) {
        if (revision === editorDisplayWrites[field]) {
          editorDisplay[field].value = config[field] ?? editorDisplayDefaults[field];
        }
      }
      if (!initialized.value) {
        requestedZoom = isWindowZoom(config.windowZoom) ? config.windowZoom : WINDOW_ZOOM_DEFAULT;
      }
      sidebarCollapsed.value = config.sidebarCollapsed;
      // 同步页面会再次读取配置，不覆盖本次运行中用户刚选的布局。
      if (!noteListRevision) noteListCollapsed.value = config.noteListCollapsed === true;
      if (
        shortcutRevision === shortcutSettingsRevision &&
        request === editorPreferencesRead &&
        !shortcutSettingsBusy.value
      ) {
        applyShortcutSettings(config);
      }
      if (
        typingRevision === chineseTypingRevision &&
        request === editorPreferencesRead &&
        !editorChineseTypingBusy.value
      ) {
        applyChineseTyping(config);
      }
    } catch (error) {
      const apiError = normalizeApiError(error);
      toast.error(`读取应用配置失败：${apiError.message}`);
    } finally {
      applyTheme();
      applyEditorFontSize();
      initialized.value = true;
    }
  }

  async function updateConfig(patch: ConfigPatch) {
    const shortcutRevision = shortcutSettingsRevision;
    try {
      const config = await configService.update(patch);
      theme.value = isThemeMode(config.theme) ? config.theme : theme.value;
      editorFontSize.value = config.editorFontSize;
      sidebarCollapsed.value = config.sidebarCollapsed;
      if (shortcutRevision === shortcutSettingsRevision && !shortcutSettingsBusy.value) {
        quickCaptureShortcut.value = config.quickCaptureShortcut || DEFAULT_QUICK_CAPTURE_SHORTCUT;
      }
      applyTheme();
      applyEditorFontSize();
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

  function toggleNoteList(): Promise<void> {
    const collapsed = !noteListCollapsed.value;
    noteListCollapsed.value = collapsed;
    const revision = ++noteListRevision;
    // 立即响应点击，但按顺序保存，避免快速开合后旧值最后落盘。
    noteListWrites = noteListWrites.then(async () => {
      try {
        await configService.update({ noteListCollapsed: collapsed });
      } catch (error) {
        if (revision === noteListRevision) {
          toast.error(`未能保存笔记列表布局，本次仍有效（${normalizeApiError(error).message}）`);
        }
      }
    });
    return noteListWrites;
  }

  async function setEditorFontSize(size: number) {
    editorFontSize.value = size;
    applyEditorFontSize();
    await updateConfig({ editorFontSize: size });
  }

  async function setEditorAutoPair(field: EditorAutoPairField, enabled: boolean) {
    const preference = editorAutoPairFields[field];
    if (!initialized.value || editorAutoPairBusy.value || preference.value === enabled) return;

    editorAutoPairBusy.value = true;
    try {
      const config = await configService.update({ [field]: enabled });
      preference.value = config[field] === true;
    } catch (error) {
      toast.error(`未能保存自动配对设置（${normalizeApiError(error).message}）`);
    } finally {
      editorAutoPairBusy.value = false;
    }
  }

  async function setEditorChineseTyping(field: EditorChineseTypingField, enabled: boolean) {
    if (
      !initialized.value ||
      editorChineseTypingBusy.value ||
      editorChineseTyping[field].value === enabled
    )
      return;
    chineseTypingRevision += 1;
    editorChineseTypingBusy.value = true;
    try {
      const config = await configService.update({ [field]: enabled });
      applyChineseTyping(config);
    } catch (cause) {
      toast.error(`未能保存中文输入设置（${normalizeApiError(cause).message}）`);
    } finally {
      editorChineseTypingBusy.value = false;
    }
  }

  async function setEditorDisplay(field: EditorDisplayField, enabled: boolean) {
    const preference = editorDisplay[field];
    if (!initialized.value || editorDisplayBusy[field] || preference.value === enabled) return;

    editorDisplayWrites[field] += 1;
    editorDisplayBusy[field] = true;
    try {
      const config = await configService.update({ [field]: enabled });
      preference.value = config[field] ?? editorDisplayDefaults[field];
    } catch (error) {
      toast.error(`未能保存编辑器显示设置（${normalizeApiError(error).message}）`);
    } finally {
      editorDisplayBusy[field] = false;
    }
  }

  /** Replacing the sparse map keeps reset and rebinding atomic in the config store. */
  async function setEditorFormatShortcuts(
    overrides: EditorFormatShortcuts,
  ): Promise<string | null> {
    if (!initialized.value || shortcutSettingsBusy.value) return "请等待快捷键设置加载或保存完成。";
    const error = validateEditorFormatShortcuts(overrides, quickCaptureShortcut.value);
    if (error) return error;
    const normalized = normalizeEditorFormatShortcuts(overrides, quickCaptureShortcut.value);
    if (!shortcutsChanged(normalized)) return null;
    shortcutSettingsRevision += 1;
    shortcutSettingsBusy.value = true;
    try {
      const config = await configService.update({
        editorFormatShortcuts: normalized,
      });
      applyShortcutSettings(config);
      return null;
    } catch (cause) {
      return `未能保存格式快捷键（${normalizeApiError(cause).message}）`;
    } finally {
      shortcutSettingsBusy.value = false;
    }
  }

  function queueWindowZoom(percent: number, persist: boolean): Promise<void> {
    const requestId = ++latestZoomRequest;
    pendingZoom.value += 1;
    zoomQueue = zoomQueue.then(async () => {
      try {
        await systemService.setZoom(percent / 100, persist);
        windowZoom.value = percent;
      } catch (error) {
        if (requestId === latestZoomRequest) requestedZoom = windowZoom.value;
        toast.error(`无法调整界面缩放：${normalizeApiError(error).message}`);
      } finally {
        pendingZoom.value -= 1;
      }
    });
    return zoomQueue;
  }

  function restoreWindowZoom(): Promise<void> {
    if (requestedZoom !== WINDOW_ZOOM_DEFAULT) return queueWindowZoom(requestedZoom, false);
    return Promise.resolve();
  }

  function setWindowZoom(percent: number): Promise<void> {
    if (!initialized.value || !isWindowZoom(percent) || percent === requestedZoom) {
      return Promise.resolve();
    }
    requestedZoom = percent;
    return queueWindowZoom(percent, true);
  }

  function stepWindowZoom(direction: -1 | 1): Promise<void> {
    return setWindowZoom(steppedWindowZoom(requestedZoom, direction));
  }

  /** 注册全局快捷键；失败时显示冲突原因并保留旧快捷键。 */
  async function setQuickCaptureShortcut(accelerator: string): Promise<boolean> {
    if (shortcutSettingsBusy.value) return false;
    const conflict = validateEditorFormatShortcuts(editorFormatShortcuts.value, accelerator);
    if (conflict) {
      toast.error(conflict);
      return false;
    }
    shortcutSettingsRevision += 1;
    shortcutSettingsBusy.value = true;
    try {
      const status = await systemService.registerShortcut(accelerator);
      quickCaptureShortcut.value = status.accelerator;
      toast.success(`快速记录快捷键已更新为 ${status.accelerator}`);
      return true;
    } catch (error) {
      const apiError = normalizeApiError(error);
      toast.error(`快捷键设置失败：${apiError.message}`);
      return false;
    } finally {
      shortcutSettingsBusy.value = false;
    }
  }

  /** 查询启动注册结果；被占用时向用户显示明确提示。 */
  async function refreshShortcutStatus(): Promise<ShortcutStatus | null> {
    const revision = shortcutSettingsRevision;
    try {
      const status = await systemService.shortcutStatus();
      if (revision === shortcutSettingsRevision && !shortcutSettingsBusy.value) {
        quickCaptureShortcut.value = status.accelerator;
      }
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
    editorAutoPairBrackets,
    editorAutoPairMarkdown,
    editorAutoPairBusy,
    ...editorChineseTyping,
    editorChineseTypingBusy,
    ...editorDisplay,
    editorDisplayBusy,
    windowZoom,
    windowZoomBusy: computed(() => pendingZoom.value > 0),
    sidebarCollapsed,
    noteListCollapsed,
    quickCaptureShortcut,
    editorFormatShortcuts,
    shortcutSettingsBusy,
    initialized,
    version,
    initialize,
    setTheme,
    cycleTheme,
    toggleSidebar,
    toggleNoteList,
    setEditorFontSize,
    setEditorAutoPair,
    setEditorChineseTyping,
    setEditorDisplay,
    setEditorFormatShortcuts,
    refreshEditorPreferences,
    restoreWindowZoom,
    setWindowZoom,
    stepWindowZoom,
    setQuickCaptureShortcut,
    refreshShortcutStatus,
  };
});

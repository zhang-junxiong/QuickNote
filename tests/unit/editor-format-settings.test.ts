import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "@/stores/app";
import type { AppConfig, ConfigPatch, ShortcutStatus } from "@/types/api";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<AppConfig>>(),
  update: vi.fn<(patch: ConfigPatch) => Promise<AppConfig>>(),
  registerShortcut: vi.fn<(shortcut: string) => Promise<ShortcutStatus>>(),
}));
vi.mock("@/services/config.service", () => ({ configService: mocks }));
vi.mock("@/services/system.service", () => ({ systemService: mocks }));

const legacy: AppConfig = {
  workspaceRoot: null,
  theme: "dark",
  editorFontSize: 19,
  sidebarCollapsed: false,
  quickCaptureShortcut: "Ctrl+Shift+N",
  giteeRemoteUrl: null,
  giteeUsername: null,
  giteeBranch: "main",
  deviceName: "TEST-PC",
  lastSyncAt: null,
  schemaVersion: 1,
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(legacy);
});

it("persists sparse overrides, hydrates another window, and resets with an empty map", async () => {
  let persisted = legacy;
  mocks.get.mockImplementation(async () => persisted);
  mocks.update.mockImplementation(async (patch) => (persisted = { ...persisted, ...patch }));
  const app = useAppStore();
  await app.initialize();
  expect(app.editorFormatShortcuts).toEqual({});
  expect(await app.setEditorFormatShortcuts({ bold: "Ctrl+B" })).toBeNull();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(await app.setEditorFormatShortcuts({ bold: "Ctrl+Alt+B" })).toBeNull();
  expect(app.editorFormatShortcuts).toEqual({ bold: "Ctrl+Alt+B" });

  setActivePinia(createPinia());
  const anotherWindow = useAppStore();
  await anotherWindow.initialize();
  expect(anotherWindow.editorFormatShortcuts).toEqual({ bold: "Ctrl+Alt+B" });
  expect(await app.setEditorFormatShortcuts({})).toBeNull();
  await anotherWindow.refreshEditorPreferences();
  expect(anotherWindow.editorFormatShortcuts).toEqual({});
  expect(mocks.update.mock.calls).toEqual([
    [{ editorFormatShortcuts: { bold: "Ctrl+Alt+B" } }],
    [{ editorFormatShortcuts: {} }],
  ]);
});

it("rejects collisions in both directions before sending a write", async () => {
  mocks.get.mockResolvedValue({
    ...legacy,
    editorFormatShortcuts: { bold: "Ctrl+Alt+B" },
  });
  const app = useAppStore();
  await app.initialize();
  expect(await app.setEditorFormatShortcuts({ italic: "Ctrl+Shift+N" })).toContain("冲突");
  expect(await app.setQuickCaptureShortcut("Ctrl+Alt+B")).toBe(false);
  expect(await app.setQuickCaptureShortcut("Ctrl+I")).toBe(false);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.registerShortcut).not.toHaveBeenCalled();
  expect(app.quickCaptureShortcut).toBe("Ctrl+Shift+N");
  expect(app.editorFormatShortcuts).toEqual({ bold: "Ctrl+Alt+B" });
});

it("ignores an older focus read after saving and retains the value on write failure", async () => {
  const app = useAppStore();
  await app.initialize();
  let answerRead!: (value: AppConfig) => void;
  mocks.get.mockReturnValueOnce(new Promise((resolve) => (answerRead = resolve)));
  const read = app.refreshEditorPreferences();
  expect(app.refreshEditorPreferences()).toBeInstanceOf(Promise);
  mocks.update.mockResolvedValueOnce({
    ...legacy,
    editorFormatShortcuts: { bold: "Ctrl+Alt+B" },
  });
  expect(await app.setEditorFormatShortcuts({ bold: "Ctrl+Alt+B" })).toBeNull();
  answerRead(legacy);
  await read;
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(app.editorFormatShortcuts).toEqual({ bold: "Ctrl+Alt+B" });

  mocks.update.mockRejectedValueOnce(new Error("测试写入失败"));
  expect(await app.setEditorFormatShortcuts({})).toContain("测试写入失败");
  expect(app.editorFormatShortcuts).toEqual({ bold: "Ctrl+Alt+B" });
  expect(app.shortcutSettingsBusy).toBe(false);
});

it("loads opt-in Chinese typing settings independently and refreshes another window", async () => {
  let persisted = legacy;
  mocks.get.mockImplementation(async () => persisted);
  mocks.update.mockImplementation(async (patch) => (persisted = { ...persisted, ...patch }));
  const app = useAppStore();
  await app.initialize();
  expect([app.editorChineseTypingSpacing, app.editorChineseTypingCornerQuotes]).toEqual([
    false,
    false,
  ]);
  await app.setEditorChineseTyping("editorChineseTypingSpacing", true);
  expect([app.editorChineseTypingSpacing, app.editorChineseTypingCornerQuotes]).toEqual([
    true,
    false,
  ]);

  setActivePinia(createPinia());
  const standalone = useAppStore();
  await standalone.initialize();
  expect(standalone.editorChineseTypingSpacing).toBe(true);
  await app.setEditorChineseTyping("editorChineseTypingCornerQuotes", true);
  await standalone.refreshEditorPreferences();
  expect([
    standalone.editorChineseTypingSpacing,
    standalone.editorChineseTypingCornerQuotes,
  ]).toEqual([true, true]);
  expect(mocks.update.mock.calls).toEqual([
    [{ editorChineseTypingSpacing: true }],
    [{ editorChineseTypingCornerQuotes: true }],
  ]);
});

it.each(["initialize", "refreshEditorPreferences"] as const)(
  "discards stale input preference reads begun during a save (%s)",
  async (readConfig) => {
    const app = useAppStore();
    await app.initialize();
    let confirmSave!: (config: AppConfig) => void;
    let finishRead!: (config: AppConfig) => void;
    mocks.update.mockReturnValueOnce(new Promise((resolve) => (confirmSave = resolve)));
    mocks.get.mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)));
    const setting = app.setEditorChineseTyping("editorChineseTypingCornerQuotes", true);
    const pendingRead = app[readConfig]();
    confirmSave({ ...legacy, editorChineseTypingCornerQuotes: true });
    await setting;
    finishRead(legacy);
    await pendingRead;
    expect(app.editorChineseTypingCornerQuotes).toBe(true);

    mocks.update.mockRejectedValueOnce(new Error("测试写入失败"));
    await app.setEditorChineseTyping("editorChineseTypingCornerQuotes", false);
    expect(app.editorChineseTypingCornerQuotes).toBe(true);
    expect(app.editorChineseTypingBusy).toBe(false);
  },
);

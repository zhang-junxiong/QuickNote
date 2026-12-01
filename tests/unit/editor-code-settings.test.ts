import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import type { AppConfig, ConfigPatch } from "@/types/api";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<AppConfig>>(),
  update: vi.fn<(patch: ConfigPatch) => Promise<AppConfig>>(),
}));
vi.mock("@/services/config.service", () => ({ configService: mocks }));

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

it("hydrates legacy display defaults and a new window's saved opposite values", async () => {
  let persisted = legacy;
  mocks.get.mockImplementation(async () => persisted);
  mocks.update.mockImplementation(async (patch) => (persisted = { ...persisted, ...patch }));
  const app = useAppStore();
  await app.setEditorDisplay("editorHeadingNumbering", true);
  expect(mocks.update).not.toHaveBeenCalled();
  await app.initialize();
  expect([
    app.editorCodeLineNumbers,
    app.editorCodeWrapLongLines,
    app.editorHeadingNumbering,
  ]).toEqual([false, true, false]);
  await app.setEditorDisplay("editorCodeLineNumbers", true);
  await app.setEditorDisplay("editorCodeWrapLongLines", false);
  await app.setEditorDisplay("editorHeadingNumbering", true);
  expect(mocks.update.mock.calls).toEqual([
    [{ editorCodeLineNumbers: true }],
    [{ editorCodeWrapLongLines: false }],
    [{ editorHeadingNumbering: true }],
  ]);

  setActivePinia(createPinia());
  const reopened = useAppStore();
  await reopened.initialize();
  expect([
    reopened.editorCodeLineNumbers,
    reopened.editorCodeWrapLongLines,
    reopened.editorHeadingNumbering,
  ]).toEqual([true, false, true]);
  expect(reopened.editorFontSize).toBe(19);
  expect(reopened.theme).toBe("dark");
  expect(mocks.update).toHaveBeenCalledTimes(3);
});

it("handles independent settings when their IPC responses arrive out of order", async () => {
  let sendLineNumbers!: (response: AppConfig) => void;
  mocks.update.mockReturnValueOnce(new Promise((resolve) => (sendLineNumbers = resolve)));
  mocks.update.mockResolvedValueOnce({
    ...legacy,
    editorCodeLineNumbers: true,
    editorCodeWrapLongLines: false,
  });
  const app = useAppStore();
  await app.initialize();

  const lineSave = app.setEditorDisplay("editorCodeLineNumbers", true);
  expect(app.editorDisplayBusy).toEqual({
    editorCodeLineNumbers: true,
    editorCodeWrapLongLines: false,
    editorHeadingNumbering: false,
  });
  await app.setEditorDisplay("editorCodeWrapLongLines", false);
  expect([app.editorCodeLineNumbers, app.editorCodeWrapLongLines]).toEqual([false, false]);
  sendLineNumbers({ ...legacy, editorCodeLineNumbers: true, editorCodeWrapLongLines: true });
  await lineSave;
  expect([app.editorCodeLineNumbers, app.editorCodeWrapLongLines]).toEqual([true, false]);
  expect(app.editorDisplayBusy).toEqual({
    editorCodeLineNumbers: false,
    editorCodeWrapLongLines: false,
    editorHeadingNumbering: false,
  });
});

it.each([
  ["editorCodeLineNumbers", "before"],
  ["editorCodeLineNumbers", "during"],
  ["editorHeadingNumbering", "before"],
  ["editorHeadingNumbering", "during"],
] as const)(
  "keeps saved %s when a config refresh started %s the write gets a stale snapshot",
  async (field, when) => {
    const app = useAppStore();
    await app.initialize();
    let sendConfig!: (response: AppConfig) => void;
    mocks.get.mockReturnValueOnce(new Promise((resolve) => (sendConfig = resolve)));
    let confirmSave!: (response: AppConfig) => void;
    mocks.update.mockReturnValueOnce(new Promise((resolve) => (confirmSave = resolve)));

    let refresh: Promise<void> | undefined;
    if (when === "before") refresh = app.initialize();
    const write = app.setEditorDisplay(field, true);
    refresh ??= app.initialize();
    confirmSave({ ...legacy, [field]: true, editorCodeWrapLongLines: false });
    await write;
    sendConfig({ ...legacy, [field]: false, editorCodeWrapLongLines: false });
    await refresh;

    expect([app[field], app.editorCodeWrapLongLines]).toEqual([true, false]);
  },
);

it.each([
  ["editorCodeWrapLongLines", false],
  ["editorHeadingNumbering", true],
] as const)("retains saved %s on IPC failure and allows retry", async (field, enabled) => {
  const app = useAppStore();
  await app.initialize();
  mocks.update.mockRejectedValueOnce(new Error("测试写入失败"));
  await app.setEditorDisplay(field, enabled);
  expect(app[field]).toBe(!enabled);
  expect(app.editorDisplayBusy[field]).toBe(false);
  expect(useToastStore().items).toContainEqual(
    expect.objectContaining({ kind: "error", message: expect.stringContaining("测试写入失败") }),
  );
  mocks.update.mockResolvedValueOnce({ ...legacy, [field]: enabled });
  await app.setEditorDisplay(field, enabled);
  expect([app.editorCodeLineNumbers, app[field]]).toEqual([false, enabled]);
});

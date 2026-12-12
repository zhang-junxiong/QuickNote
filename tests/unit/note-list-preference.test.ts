import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";

const mocks = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock("@/services/config.service", () => ({ configService: mocks }));

const legacy = {
  theme: "light",
  sidebarCollapsed: true,
  quickCaptureShortcut: "Ctrl+Shift+N",
  editorFontSize: 15,
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(legacy);
});

it("旧版配置默认展开笔记列表，重启后分别恢复目录树和列表布局", async () => {
  const app = useAppStore();
  await app.initialize();
  expect(app.noteListCollapsed).toBe(false);
  expect(app.sidebarCollapsed).toBe(true);
  await app.toggleNoteList();
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ noteListCollapsed: true });
  expect(app.sidebarCollapsed).toBe(true);
  mocks.update.mockResolvedValueOnce({ ...legacy, sidebarCollapsed: false });
  await app.toggleSidebar();
  expect(app.sidebarCollapsed).toBe(false);
  expect(app.noteListCollapsed).toBe(true);

  mocks.get.mockResolvedValueOnce({ ...legacy, noteListCollapsed: true, sidebarCollapsed: false });
  const restarted = useAppStore(createPinia());
  await restarted.initialize();
  expect(restarted.noteListCollapsed).toBe(true);
  expect(restarted.sidebarCollapsed).toBe(false);
});

it("快速折叠和展开按顺序保存，重读配置不会撤销较新的选择", async () => {
  const app = useAppStore();
  await app.initialize();
  let complete!: () => void;
  mocks.update.mockReturnValueOnce(new Promise<void>((resolve) => (complete = resolve)));
  const first = app.toggleNoteList();
  expect(app.noteListCollapsed).toBe(true);
  const second = app.toggleNoteList();
  expect(app.noteListCollapsed).toBe(false);
  mocks.get.mockResolvedValueOnce({ ...legacy, noteListCollapsed: true });
  await app.initialize();
  expect(app.noteListCollapsed).toBe(false);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ noteListCollapsed: true });
  complete();
  await Promise.all([first, second]);
  expect(mocks.update).toHaveBeenLastCalledWith({ noteListCollapsed: false });
  expect(app.noteListCollapsed).toBe(false);
});

it("偏好保存失败仍可访问笔记列表，提示后能够再次保存", async () => {
  const app = useAppStore();
  mocks.get.mockResolvedValue({ ...legacy, noteListCollapsed: true });
  await app.initialize();
  mocks.update.mockRejectedValueOnce(new Error("写入失败"));
  await app.toggleNoteList();
  await app.initialize();
  expect(app.noteListCollapsed).toBe(false);
  expect(useToastStore().items.at(-1)?.message).toContain("未能保存笔记列表布局");
  await app.toggleNoteList();
  expect(mocks.update).toHaveBeenLastCalledWith({ noteListCollapsed: true });
  expect(app.noteListCollapsed).toBe(true);
});

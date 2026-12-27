import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import { noteService } from "@/services/note.service";
import { workspaceService } from "@/services/workspace.service";
import { systemService } from "@/services/system.service";
import { openDaily, saveDailyPreferences } from "@/features/notes/daily-note";
import QuickCaptureView from "@/features/quick-capture/QuickCaptureView.vue";

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => ({ query: { workspaceId: "ws" } }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
  emit: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: vi.fn(async () => () => undefined) }),
}));
vi.mock("@/features/notes/daily-note", async (original) => ({
  ...(await original<typeof import("@/features/notes/daily-note")>()),
  openDaily: vi.fn(),
}));

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  localStorage.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("shows the configured shortcut and follows preference updates without registering it", async () => {
  const pinia = createPinia();
  const preferences = useAppStore(pinia);
  const register = vi.spyOn(systemService, "registerShortcut").mockRejectedValue(new Error());
  vi.spyOn(workspaceService, "getStatus").mockResolvedValue({
    configured: false,
    root: null,
    exists: false,
  });
  app = createApp(QuickCaptureView).use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  expect(document.querySelector(".quick-shortcut")).toBeNull();
  preferences.quickCaptureShortcut = "Ctrl+Alt+Shift+F6";
  preferences.initialized = true;
  await nextTick();
  const hint = document.querySelector<HTMLElement>(".quick-shortcut")!;
  expect(hint.textContent?.trim()).toBe("Ctrl+Alt+Shift+F6");
  expect(hint.title).toBe("Ctrl+Alt+Shift+F6");
  preferences.quickCaptureShortcut = "Ctrl+Alt+Q";
  await nextTick();
  expect(hint.textContent?.trim()).toBe("Ctrl+Alt+Q");
  expect(hint.title).toBe("Ctrl+Alt+Q");
  expect(register).not.toHaveBeenCalled();
});

it("quick capture's append mode keeps a rejected entry on screen and closes only after retrying the same entry successfully", async () => {
  const pinia = createPinia();
  saveDailyPreferences("ws", { capture: true, folder: "记录" });
  vi.spyOn(workspaceService, "getStatus").mockResolvedValue({
    configured: true,
    id: "ws",
    root: "C:\\notes",
    exists: true,
  });
  const create = vi.spyOn(noteService, "create");
  const close = vi.spyOn(systemService, "closeQuickWindow").mockResolvedValue();
  vi.mocked(openDaily).mockRejectedValueOnce(new Error("每日笔记有草稿")).mockResolvedValueOnce({
    relativePath: "记录/日期.md",
    content: "快记",
    revision: "v1",
    modifiedAt: null,
  });
  app = createApp(QuickCaptureView);
  app.use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelector("#daily-capture-input")).toBeTruthy());
  const text = document.querySelector<HTMLTextAreaElement>("#daily-capture-input")!;
  text.value = "合成记录";
  text.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  const button = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "保存并关闭",
  )!;
  button.click();
  await vi.waitFor(() => expect(useToastStore(pinia).items.at(-1)?.message).toContain("草稿"));
  expect(close).not.toHaveBeenCalled();
  expect(text.value).toBe("合成记录");
  expect(create).not.toHaveBeenCalled();
  button.click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(openDaily).toHaveBeenCalledTimes(2);
  expect(vi.mocked(openDaily).mock.calls[0]).toEqual(vi.mocked(openDaily).mock.calls[1]);
});

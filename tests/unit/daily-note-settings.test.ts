import { createPinia } from "pinia";
import { createApp, nextTick, type App } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DailyNoteActions from "@/features/notes/DailyNoteActions.vue";
import { dailyPreferences } from "@/features/notes/daily-note";
import { useWorkspaceStore } from "@/stores/workspace";

let app: App | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 11, 12));
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
});

it.each([
  ["D:\\笔记", "D:\\笔记"],
  ["C:/笔记/", "C:\\笔记"],
  ["\\\\server\\笔记", "\\\\server\\笔记"],
])("显示 %s 根目录和子目录的实际路径，并保存所选相对目录", async (root, displayedRoot) => {
  const pinia = createPinia();
  const workspace = useWorkspaceStore(pinia);
  workspace.status = { configured: true, exists: true, root, id: "daily-a" };
  workspace.scan = {
    root,
    truncated: false,
    warnings: [],
    entries: [
      { relativePath: "Inbox/每日记录", name: "每日记录", isDir: true, size: 0, modifiedAt: null },
    ],
  };
  app = createApp(DailyNoteActions, { finishEditing: () => true }).use(pinia);
  const actions = app.mount(document.body.appendChild(document.createElement("div")));
  (actions as unknown as { settings: () => void }).settings();
  await nextTick();
  const path = () => document.querySelector("#daily-note-path span")!.textContent;
  expect(path()).toBe(`${displayedRoot}\\2026-12-11.md`);

  const folder = document.querySelector<HTMLSelectElement>("select")!;
  folder.value = "Inbox/每日记录";
  folder.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  expect(path()).toBe(`${displayedRoot}\\Inbox\\每日记录\\2026-12-11.md`);

  const save = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "保存",
  )!;
  save.click();
  await nextTick();
  expect(dailyPreferences("daily-a").folder).toBe("Inbox/每日记录");
  await vi.advanceTimersByTimeAsync(500);
  expect(document.querySelector("#daily-note-path")).toBeNull();
});

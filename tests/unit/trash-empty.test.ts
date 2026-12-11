import { createPinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import NoteListPane from "@/features/notes/NoteListPane.vue";
import { noteService } from "@/services/note.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type { TrashItem } from "@/types/api";

let app: App;
let workspace: ReturnType<typeof useWorkspaceStore>;
let session: ReturnType<typeof useNoteSessionStore>;
let toast: ReturnType<typeof useToastStore>;
const root = "C:/隔离笔记";
const workspaceId = "workspace-a";
const item = (id: string): TrashItem => ({
  trashId: id,
  originalRelativePath: `${id}.md`,
  title: id,
  deletedAt: "2026-12-11",
  size: 12,
});
const initial = [item("first"), item("second")];

beforeEach(() => {
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  toast = useToastStore(pinia);
  workspace.status = { configured: true, exists: true, root, id: workspaceId };
  workspace.viewMode = "trash";
  workspace.trashItems = [...initial];
  session.content = "未保存的正文";
  vi.spyOn(noteService, "listTrash").mockResolvedValue([...initial]);
  vi.spyOn(noteService, "emptyTrash").mockResolvedValue(2);
  vi.spyOn(toast, "success");
  vi.spyOn(toast, "error");
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(NoteListPane).use(pinia);
  app.mount(host);
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent?.trim() === label,
  )!;
it.each(["trash", "recovery"] as const)(
  "hides screenshot search in %s and dismisses it when leaving the note list",
  async (mode) => {
    workspace.viewMode = mode;
    await nextTick();
    expect(button("搜索截图文字")).toBeUndefined();
    workspace.viewMode = "folder";
    await nextTick();
    button("搜索截图文字").click();
    await nextTick();
    expect(document.querySelector('[aria-label="截图关键词"]')).not.toBeNull();
    workspace.viewMode = mode;
    await nextTick();
    expect(button("搜索截图文字")).toBeUndefined();
    expect(document.querySelector('[aria-label="截图关键词"]')).toBeNull();
    workspace.viewMode = "folder";
    await nextTick();
    expect(button("搜索截图文字")).toBeDefined();
    expect(document.querySelector('[aria-label="截图关键词"]')).toBeNull();
  },
);
it("closes screenshot search when switching workspaces", async () => {
  workspace.viewMode = "folder";
  await nextTick();
  button("搜索截图文字").click();
  await nextTick();
  expect(document.querySelector('[aria-label="截图关键词"]')).not.toBeNull();
  workspace.status = { configured: true, exists: true, root: "C:/Other", id: "workspace-b" };
  await nextTick();
  expect(document.querySelector('[aria-label="截图关键词"]')).toBeNull();
});
async function prepare() {
  button("清空回收站").click();
  await vi.waitFor(() => expect(button("确认永久清空")).toBeDefined());
  await nextTick();
}
it("shows workspace and snapshot count, cancel never deletes anything", async () => {
  await prepare();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(root);
  expect(dialog.textContent).toContain("2");
  expect(dialog.textContent).toContain("无法从回收站恢复");
  expect(noteService.listTrash).toHaveBeenCalledWith(workspaceId);
  button("取消").click();
  await nextTick();
  expect(noteService.emptyTrash).not.toHaveBeenCalled();
  expect(workspace.trashItems).toHaveLength(2);
});
it("passes only confirmed ids and preserves new arrivals and unsaved editor content", async () => {
  await prepare();
  const newer = item("newer");
  workspace.trashItems.push(newer);
  vi.mocked(noteService.listTrash).mockResolvedValue([newer]);
  button("确认永久清空").click();
  await vi.waitFor(() => expect(workspace.trashItems).toEqual([newer]));
  expect(noteService.emptyTrash).toHaveBeenCalledExactlyOnceWith(
    ["first", "second"],
    workspaceId,
    root,
  );
  expect(session.content).toBe("未保存的正文");
  expect(toast.success).toHaveBeenCalledWith("已永久清理 2 条回收站笔记");
});
it("disables empty trash when there are no entries", async () => {
  workspace.trashItems = [];
  await nextTick();
  expect(button("清空回收站").disabled).toBe(true);
  button("清空回收站").click();
  expect(noteService.listTrash).not.toHaveBeenCalled();
  expect(noteService.emptyTrash).not.toHaveBeenCalled();
});
it.each([
  { root, id: "workspace-b" },
  { root: "C:/重新定位", id: workspaceId },
])("invalidates a stale confirmation %s", async (status) => {
  await prepare();
  const confirm = button("确认永久清空");
  workspace.status = { configured: true, exists: true, ...status };
  confirm.click();
  await nextTick();
  expect(noteService.emptyTrash).not.toHaveBeenCalled();
});
it("blocks duplicate confirmations and never writes an old response into the new workspace", async () => {
  let finish!: (count: number) => void;
  vi.mocked(noteService.emptyTrash).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await prepare();
  const confirm = button("确认永久清空");
  confirm.click();
  confirm.click();
  await nextTick();
  expect(noteService.emptyTrash).toHaveBeenCalledTimes(1);
  expect(confirm.disabled).toBe(true);
  workspace.status = { configured: true, exists: true, root: "C:/Other", id: "workspace-b" };
  workspace.trashItems = [item("other-workspace")];
  finish(2);
  await vi.waitFor(() => expect(noteService.listTrash).toHaveBeenCalledTimes(2));
  await nextTick();
  expect(workspace.trashItems).toEqual([item("other-workspace")]);
});
it("refreshes and displays partial failure rather than claiming success or clearing the list", async () => {
  await prepare();
  vi.mocked(noteService.emptyTrash).mockRejectedValue({
    code: "IO_ERROR",
    message: "已清理 1 条，其他条目未清理",
  });
  vi.mocked(noteService.listTrash).mockResolvedValue([initial[1]!]);
  button("确认永久清空").click();
  await vi.waitFor(() => expect(workspace.trashItems).toEqual([initial[1]!]));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("已清理 1 条");
  expect(toast.success).not.toHaveBeenCalled();
});
it("does not offer a destructive confirmation if the fresh list fails", async () => {
  vi.mocked(noteService.listTrash).mockRejectedValue(new Error("不可读"));
  button("清空回收站").click();
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
  expect(button("确认永久清空")).toBeUndefined();
  expect(noteService.emptyTrash).not.toHaveBeenCalled();
  expect(workspace.trashItems).toHaveLength(2);
});
it("ignores a late prepare error after switching workspaces", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(noteService.listTrash).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  button("清空回收站").click();
  workspace.status = { configured: true, exists: true, root: "C:/Other", id: "workspace-b" };
  workspace.trashItems = [item("other")];
  await nextTick();
  fail(new Error("旧工作区不可读"));
  await vi.waitFor(() => expect(button("清空回收站")).toBeDefined());
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(workspace.trashItems).toEqual([item("other")]);
});

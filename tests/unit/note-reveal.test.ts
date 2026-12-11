import { createPinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import NoteListPane from "@/features/notes/NoteListPane.vue";
import { noteService } from "@/services/note.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";

let app: App;
let workspace: ReturnType<typeof useWorkspaceStore>;
let session: ReturnType<typeof useNoteSessionStore>;
let toast: ReturnType<typeof useToastStore>;
const root = "C:/隔离笔记";
const workspaceId = "workspace-a";
const target = "子目录/中文 空格,笔记.markdown";

beforeEach(() => {
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  toast = useToastStore(pinia);
  workspace.status = { configured: true, exists: true, root, id: workspaceId };
  workspace.notes = ["正在编辑.md", target].map((relativePath) => ({
    relativePath,
    title: relativePath,
    modifiedAt: null,
    size: 1,
    pinned: false,
    lastOpenedAt: null,
  }));
  session.path = "正在编辑.md";
  session.content = "尚未保存的内容";
  vi.spyOn(noteService, "reveal").mockResolvedValue();
  vi.spyOn(session, "open");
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

async function showMenu() {
  const note = [...document.querySelectorAll<HTMLButtonElement>(".note-item")].find((item) =>
    item.textContent?.includes(target),
  );
  expect(note).toBeDefined();
  note!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await nextTick();
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === "在资源管理器中显示",
  );
  expect(item).toBeDefined();
  return item!;
}

it("reveals the right-clicked file without opening it or changing the editor buffer", async () => {
  (await showMenu()).click();
  await nextTick();
  expect(noteService.reveal).toHaveBeenCalledExactlyOnceWith(target, workspaceId, root);
  expect(session.open).not.toHaveBeenCalled();
  expect(session.path).toBe("正在编辑.md");
  expect(session.content).toBe("尚未保存的内容");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it.each([
  { root, id: "workspace-b" },
  { root: "C:/已迁移", id: workspaceId },
])("rejects a stale menu after a workspace change: %s", async (status) => {
  const button = await showMenu();
  workspace.status = { configured: true, exists: true, ...status };
  // Trigger before Vue's menu-clearing watcher; the command must still be blocked.
  button.click();
  await nextTick();
  expect(noteService.reveal).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("工作区已变化，请重新右击笔记");
});

it("reports a deleted file instead of silently revealing another location", async () => {
  vi.mocked(noteService.reveal).mockRejectedValueOnce({
    code: "NOTE_NOT_FOUND",
    message: "笔记不存在：" + target,
  });
  (await showMenu()).click();
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toContain("笔记不存在");
  expect(session.open).not.toHaveBeenCalled();
});

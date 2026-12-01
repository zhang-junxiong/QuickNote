import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import MainWindow from "@/features/notes/MainWindow.vue";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/features/editor/EditorPane.vue", () => ({ default: { template: "<div />" } }));
vi.mock("@/features/notes/NoteListPane.vue", () => ({ default: { template: "<div />" } }));
vi.mock("@/features/notes/SidebarNav.vue", () => ({ default: { template: "<div />" } }));

let app: App | undefined;
let session: ReturnType<typeof useNoteSessionStore> | undefined;

afterEach(() => {
  session?.reset();
  app?.unmount();
  document.body.replaceChildren();
});

it("可以关闭目录重叠提示，保留编辑内容，后续失败会再次提示", async () => {
  const root = "C:/notes";
  const relativePath = "Inbox/test.md";
  const note = { relativePath, content: "原文", revision: "rev1", modifiedAt: "" };
  const message = "该目录与已注册工作区相同、互为别名或存在父子重叠";
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "workspace_get_status":
        return { configured: true, root, id: "ws-a", exists: true };
      case "workspace_list":
      case "note_list":
      case "trash_list":
      case "recovery_list":
        return [];
      case "workspace_set_root":
        throw { code: "WORKSPACE_INVALID", message, retryable: false };
      case "note_read":
        return note;
      case "note_write":
        return { ...note, content: (args as { content: string }).content, revision: "rev2" };
      default:
        return undefined;
    }
  });

  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: MainWindow }],
  });
  await router.push("/");
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(MainWindow).use(pinia).use(router);
  app.mount(host);

  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("recovery_list", { workspaceId: "ws-a" }),
  );
  const workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  expect(await session.open(relativePath)).toBe(true);
  workspace.selectNote(relativePath);
  expect(await workspace.setRoot(`${root}/Inbox`)).toBe(false);
  const priorError = workspace.error;
  session.updateContent("未保存的编辑");
  await nextTick();

  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>(".app-error button")];
  expect(buttons.map((button) => button.textContent?.trim())).toEqual(["关闭"]);
  vi.mocked(invoke).mockClear();
  buttons[0]!.click();
  await nextTick();

  expect(host.querySelector(".app-error")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(workspace.error).toBe(priorError);
  expect(workspace.currentWorkspaceId).toBe("ws-a");
  expect(workspace.selectedPath).toBe(relativePath);
  expect(session.content).toBe("未保存的编辑");
  expect(session.dirty).toBe(true);
  session.updateContent("关闭提示后的编辑");
  expect(await session.flush()).toBe(true);
  expect(invoke).toHaveBeenCalledWith(
    "note_write",
    expect.objectContaining({ content: "关闭提示后的编辑", relativePath, workspaceId: "ws-a" }),
  );

  expect(await workspace.setRoot(`${root}/Inbox`)).toBe(false);
  await nextTick();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
});

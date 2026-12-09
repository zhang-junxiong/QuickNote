import { createApp, h, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceTasksDialog from "@/features/notes/WorkspaceTasksDialog.vue";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";

let app: App | undefined;
let store: ReturnType<typeof useNoteSessionStore> | undefined;
afterEach(() => {
  app?.unmount();
  store?.reset();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
async function fixture(buffered = false) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const workspace = useWorkspaceStore(),
    session = useNoteSessionStore();
  store = session;
  const id = "ws-a",
    root = "C:\\notes",
    path = "工作/任务.md";
  workspace.status = { configured: true, exists: true, id, root };
  let disk = {
    relativePath: path,
    content: "# 来源\r\n\r\n- [ ] 检查设备",
    revision: "v1",
    modifiedAt: null,
  };
  vi.spyOn(noteService, "list").mockResolvedValue([
    {
      relativePath: path,
      title: "任务",
      modifiedAt: null,
      size: 20,
      pinned: false,
      lastOpenedAt: null,
    },
  ]);
  vi.spyOn(noteService, "read").mockImplementation(async () => ({ ...disk }));
  vi.spyOn(noteService, "markOpened").mockResolvedValue();
  vi.spyOn(recoveryService, "get").mockResolvedValue(null);
  vi.spyOn(recoveryService, "remove").mockResolvedValue();
  vi.spyOn(recoveryService, "put").mockResolvedValue();
  const write = vi.spyOn(noteService, "write").mockImplementation(async (input, owner) => {
    expect(owner).toBe(id);
    expect(input.expectedWorkspaceRoot).toBe(root);
    expect(input.expectedRevision).toBe(disk.revision);
    disk = { ...disk, content: input.content, revision: "v2" };
    return disk;
  });
  if (buffered) {
    await session.open(path, id);
    session.updateContent(disk.content + "\r\n未保存的备注");
  }
  const reveal = vi.fn(),
    close = vi.fn();
  app = createApp({
    render: () =>
      h(WorkspaceTasksDialog, {
        target: { id, root },
        finishEditing: () => true,
        onReveal: reveal,
        onClose: close,
      }),
  });
  app.use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  const button = () => document.querySelector<HTMLButtonElement>(".task-check");
  await vi.waitFor(() => expect(button()).toBeTruthy());
  return {
    button,
    write,
    close,
    reveal,
    path,
    workspace,
    changeDisk: () => {
      disk = { ...disk, content: "- [ ] 完全不同", revision: "external" };
    },
  };
}
it("clicking a task navigates to its source with a CodeMirror LF position", async () => {
  const f = await fixture();
  document.querySelector<HTMLButtonElement>(".task-link")!.click();
  await vi.waitFor(() => expect(f.reveal).toHaveBeenCalledWith(f.path, "# 来源\n\n- ".length));
  expect(f.close).toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});
it("checking a live task preserves the unsaved editor buffer and uses the captured workspace root and revision", async () => {
  const f = await fixture(true);
  f.button()!.click();
  await vi.waitFor(() => expect(f.write).toHaveBeenCalled());
  expect(f.write.mock.calls[0]![0].content).toBe("# 来源\r\n\r\n- [x] 检查设备\r\n未保存的备注");
  await vi.waitFor(() => expect(f.button()).toBeNull());
});
it("only enables the close button when the task write has finished", async () => {
  const f = await fixture();
  const original = f.write.getMockImplementation()!;
  let finish!: () => void;
  const wait = new Promise<void>((done) => {
    finish = done;
  });
  f.write.mockImplementationOnce(async (...args) => {
    await wait;
    return original(...args);
  });
  f.button()!.click();
  await vi.waitFor(() => expect(f.write).toHaveBeenCalled());
  const closeButton = document.querySelector<HTMLButtonElement>(
    '[role="dialog"] button[aria-label="关闭"]',
  )!;
  expect(closeButton.disabled).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(f.close).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(closeButton.disabled).toBe(false));
  closeButton.click();
  expect(f.close).toHaveBeenCalled();
});
it("refuses to mark a different task after a source revision changes", async () => {
  const f = await fixture();
  f.changeDisk();
  f.button()!.click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("刷新"),
  );
  expect(f.write).not.toHaveBeenCalled();
});

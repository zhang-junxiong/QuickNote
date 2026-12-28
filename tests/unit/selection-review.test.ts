import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { createApp, nextTick, type App } from "vue";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import SelectionReview from "@/features/export/SelectionReview.vue";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const source = { workspaceId: "ws", workspaceRoot: "D:/QA", paths: ["a.md", "b.md"] };
const result = {
  revision: "plan",
  notes: source.paths,
  attachments: ["images/a.png"],
  sameNames: [],
  unavailable: [],
  unselected: [],
  externalSources: [],
  totalBytes: 70,
};
const finish = vi.fn();
const call = vi.mocked(invoke);
let app: App;
let workspace: ReturnType<typeof useWorkspaceStore>;
let session: ReturnType<typeof useNoteSessionStore>;
function mount(dirty = false) {
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  workspace.status = { configured: true, exists: true, id: "ws", root: source.workspaceRoot };
  if (dirty)
    session.openSessions = [
      { workspaceId: "ws", title: "a", key: "ws::a.md", path: "a.md", dirty: true, active: false },
    ];
  app = createApp(SelectionReview, { source, onDone: finish }).use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
}
function button(text: string) {
  return [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
}
const submit = () => button("确认另存 ZIP…");
beforeEach(() => {
  finish.mockClear();
  call.mockReset().mockResolvedValueOnce(result);
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});
it("only saves the approved selection after explicit confirmation and handles picker cancellation", async () => {
  mount();
  await vi.waitFor(() => expect(submit()).toBeDefined());
  expect(call).toHaveBeenCalledExactlyOnceWith("portable_selection_preview", { source });
  let cancel!: (value: null) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        cancel = resolve;
      }),
  );
  submit()!.click();
  await nextTick();
  expect(submit()?.disabled).toBe(true);
  submit()!.click();
  expect(call).toHaveBeenCalledTimes(2);
  cancel(null);
  await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
  expect(call).toHaveBeenLastCalledWith("portable_selection_save", { source, revision: "plan" });
  expect(finish).not.toHaveBeenCalled();
  call.mockResolvedValueOnce("D:/output.zip");
  submit()!.click();
  await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce());
});
it("requires a fresh review after file changes and rejects workspace changes", async () => {
  mount();
  await vi.waitFor(() => expect(submit()).toBeDefined());
  call.mockRejectedValueOnce("文件已变化");
  submit()!.click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("文件已变化"),
  );
  expect(submit()).toBeUndefined();
  call.mockResolvedValueOnce({ ...result, revision: "new" });
  button("重新预览")!.click();
  await vi.waitFor(() => expect(submit()).toBeDefined());
  workspace.status = { ...workspace.status!, id: "other" };
  submit()!.click();
  await nextTick();
  expect(call).toHaveBeenCalledTimes(3);
  expect(finish).not.toHaveBeenCalled();
});
it("does not flush or export unsaved inactive notes", async () => {
  mount(true);
  await nextTick();
  expect(call).not.toHaveBeenCalled();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("未保存");
  expect(submit()).toBeUndefined();
});

import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import BacklinksButton from "@/features/notes/BacklinksButton.vue";
import OrganizeDialog from "@/features/notes/OrganizeDialog.vue";
import * as organize from "@/features/notes/organization";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});
function setup(mode: "links" | "rename") {
  const pinia = createPinia();
  setActivePinia(pinia);
  const workspace = useWorkspaceStore();
  workspace.status = { configured: true, exists: true, id: "acme", root: "D:\\synthetic" };
  const snapshot = {
    token: "disk",
    files: ["a.md", "b.md"],
    folders: [],
    notes: ["a.md", "b.md"].map((relativePath, i) => ({
      relativePath,
      content: i === 0 ? "目标" : "[旧](a.md#段落)",
      revision: "rev",
      modifiedAt: null,
    })),
  };
  vi.spyOn(organize, "readOrganization").mockResolvedValue(snapshot);
  app = createApp({
    render: () =>
      mode === "links"
        ? h(BacklinksButton, { path: "a.md" })
        : h(OrganizeDialog, { request: { mode: "rename", paths: ["a.md"] } }),
  });
  app.use(pinia);
  app.mount(document.body.appendChild(document.createElement("div")));
  return useNoteSessionStore();
}
const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (node) => node.textContent?.trim() === label,
  );
it("opens the document header's backlinks and follows a source Markdown note", async () => {
  const session = setup("links");
  const open = vi.spyOn(session, "open").mockResolvedValue(true);
  button("反向链接")!.click();
  await vi.waitFor(() => expect(button("b.md")).toBeDefined());
  button("b.md")!.click();
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith("b.md", "acme"));
  expect(useWorkspaceStore().selectedPath).toBe("b.md");
});
it("previews old/new link text before confirmation and invalidates the preview on another rename", async () => {
  const session = setup("rename");
  const apply = vi.spyOn(session, "commitOrganization").mockResolvedValue(undefined);
  const input = document.querySelector("input")!;
  input.value = "new";
  input.dispatchEvent(new Event("input"));
  button("预览变更")!.click();
  await vi.waitFor(() => expect(button("确认应用")).toBeDefined());
  expect(document.querySelector("del")?.textContent).toBe("[旧](a.md#段落)");
  expect(document.querySelector("ins")?.textContent).toBe("[旧](new.md#段落)");
  expect(apply).not.toHaveBeenCalled();
  input.value = "final";
  input.dispatchEvent(new Event("input"));
  await nextTick();
  expect(button("确认应用")).toBeUndefined();
  button("预览变更")!.click();
  await vi.waitFor(() => expect(button("确认应用")).toBeDefined());
  button("确认应用")!.click();
  await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls[0]![2].moves).toEqual([{ from: "a.md", to: "final.md" }]);
});

import { createPinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import NoteListPane from "@/features/notes/NoteListPane.vue";
import { noteTemplateService } from "@/features/notes/note-templates";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";

const root = "C:/隔离笔记";
const workspaceId = "workspace-a";
const customPath = "自定义模板.md";
const created = vi.fn();
const opened = vi.fn();
let app: App;
let list: InstanceType<typeof NoteListPane>;
let workspace: ReturnType<typeof useWorkspaceStore>;
let session: ReturnType<typeof useNoteSessionStore>;
let diskTemplate: string;
let persistedContent: string;

beforeEach(() => {
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  session = useNoteSessionStore(pinia);
  workspace.status = { configured: true, exists: true, root, id: workspaceId };
  diskTemplate = "# {{title}}\n\n**本地模板**\n\n{{cursor}}\n";
  vi.spyOn(noteTemplateService, "list").mockResolvedValue([
    { path: customPath, title: "我的模板" },
  ]);
  vi.spyOn(noteTemplateService, "read").mockImplementation(async () => diskTemplate);
  vi.spyOn(noteTemplateService, "openFolder").mockResolvedValue();
  vi.spyOn(session, "close").mockResolvedValue(true);
  vi.spyOn(workspace, "createNote").mockImplementation(async (_parent, title, content) => {
    persistedContent = content ?? `# ${title}\n\n`;
    return {
      relativePath: `项目/${title}-2.md`,
      content: persistedContent,
      revision: "v1",
      modifiedAt: null,
    };
  });
  vi.spyOn(session, "open").mockImplementation(async (path, id) => {
    session.path = path;
    session.workspaceId = id ?? null;
    session.workspaceRoot = root;
    session.content = persistedContent;
    return true;
  });
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(NoteListPane, { onCreatedFromTemplate: created, onOpenedNote: opened }).use(
    pinia,
  );
  list = app.mount(host) as InstanceType<typeof NoteListPane>;
});

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

function form() {
  const element = document.querySelector<HTMLFormElement>("#create-note-form");
  if (!element) throw new Error("新建笔记表单不可见");
  return element;
}

function choice() {
  const element = form().querySelectorAll("select")[1];
  if (!element) throw new Error("模板选择不可见");
  return element;
}

function preview() {
  return form().querySelector<HTMLElement>(".template-preview")?.shadowRoot;
}

async function show() {
  await list.promptCreate();
  const title = form().querySelector("input")!;
  title.value = "测试会议";
  title.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

async function choose(value: string) {
  choice().value = value;
  choice().dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
}

function submit() {
  form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

it("retains blank create when the template library fails", async () => {
  vi.mocked(noteTemplateService.list).mockRejectedValueOnce(new Error("读取失败"));
  await show();
  await vi.waitFor(() => expect(form().textContent).toContain("无法加载本地模板"));
  expect(choice().selectedOptions[0]?.textContent).toBe("空白笔记");
  expect(preview()).toBeUndefined();
  submit();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  expect(workspace.createNote).toHaveBeenCalledExactlyOnceWith(null, "测试会议", undefined);
  expect(created).toHaveBeenCalledExactlyOnceWith({
    path: "项目/测试会议-2.md",
    workspaceId,
    root,
    markdown: "# 测试会议\n\n",
    cursor: "# 测试会议\n\n".length,
  });
});

it("renders safe built-in Markdown, creates in the chosen location and reports the actual suffixed file", async () => {
  workspace.scan = {
    root,
    entries: [{ relativePath: "项目", name: "项目", isDir: true, size: 0, modifiedAt: null }],
    truncated: false,
    warnings: [],
  };
  workspace.selectedFolder = "项目";
  await show();
  await choose("builtin:meeting-minutes");
  expect(preview()?.querySelector("h1")?.textContent).toBe("测试会议");
  expect(preview()?.querySelector("h2")?.textContent).toBe("议题");
  expect(preview()?.querySelector("table")).not.toBeNull();
  submit();
  await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(workspace.createNote).toHaveBeenCalledExactlyOnceWith(
    "项目",
    "测试会议",
    persistedContent,
  );
  expect(persistedContent).toContain("## 议题\n\n- ");
  expect(persistedContent).not.toContain("{{cursor}}");
  expect(created).toHaveBeenCalledWith({
    path: "项目/测试会议-2.md",
    workspaceId,
    root,
    markdown: persistedContent,
    cursor: persistedContent.indexOf("- ") + 2,
  });
});

it("requires renewed confirmation for a modified local file, with inert links and no image loading", async () => {
  await show();
  await choose(`local:${customPath}`);
  await vi.waitFor(() => expect(preview()?.querySelector("strong")?.textContent).toBe("本地模板"));
  diskTemplate =
    "# {{title}}\n\n新模板正文 [链接](https://example.com/)\n\n![图片](https://example.com/a.png)\n{{cursor}}";
  submit();
  await vi.waitFor(() => expect(form().textContent).toContain("模板文件已更新"));
  expect(session.close).not.toHaveBeenCalled();
  expect(workspace.createNote).not.toHaveBeenCalled();
  expect(preview()?.querySelector("a")?.hasAttribute("href")).toBe(false);
  expect(preview()?.querySelector("img")).toBeNull();
  submit();
  await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(noteTemplateService.read).toHaveBeenCalledTimes(3);
  expect(persistedContent).toBe(
    diskTemplate.replace("{{title}}", "测试会议").replace("{{cursor}}", ""),
  );
});

it("protects the existing note while a template disappears or the workspace changes during validation", async () => {
  await show();
  await choose(`local:${customPath}`);
  await vi.waitFor(() => expect(preview()?.querySelector("strong")).not.toBeNull());
  vi.mocked(noteTemplateService.read).mockRejectedValueOnce(new Error("文件已删除"));
  submit();
  await vi.waitFor(() => expect(form().textContent).toContain("文件已删除"));
  expect(session.close).not.toHaveBeenCalled();

  await choose("");
  await choose(`local:${customPath}`);
  await vi.waitFor(() => expect(preview()?.querySelector("strong")).not.toBeNull());
  let finishRead!: (text: string) => void;
  const pending = new Promise<string>((resolve) => (finishRead = resolve));
  vi.mocked(noteTemplateService.read).mockReturnValueOnce(pending);
  submit();
  workspace.status = { configured: true, exists: true, root: "C:/其他", id: "workspace-b" };
  finishRead(diskTemplate);
  await vi.waitFor(() => expect(document.querySelector("#create-note-form")).toBeNull());
  expect(session.close).not.toHaveBeenCalled();
  expect(workspace.createNote).not.toHaveBeenCalled();
  expect(created).not.toHaveBeenCalled();
});

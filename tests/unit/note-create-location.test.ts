import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "vue";
import NoteListPane from "@/features/notes/NoteListPane.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteDocument } from "@/types/api";

const session = vi.hoisted(() => ({
  close: vi.fn<() => Promise<boolean>>(),
  open: vi.fn<() => Promise<boolean>>(),
  exitLocked: false,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/stores/note-session", () => ({ useNoteSessionStore: () => session }));

const root = "C:/notes-a";
const nested = "会议/例会";
let list: InstanceType<typeof NoteListPane>;

function createDialogField<T extends HTMLElement>(selector: string): T {
  const field = document.querySelector<T>(`[aria-label="新建笔记"] ${selector}`);
  if (!field) throw new Error(`缺少新建笔记控件 ${selector}`);
  return field;
}

async function openCreateDialog() {
  await list.promptCreate();
  return createDialogField<HTMLSelectElement>("select");
}

function submit() {
  createDialogField<HTMLButtonElement>('button[type="submit"]').click();
}

function created(relativePath: string): NoteDocument {
  return {
    relativePath,
    content: "# 未命名笔记\n\n",
    revision: "new-revision",
    modifiedAt: null,
  };
}

describe("新建笔记的保存位置", () => {
  let app: App;
  let workspace: ReturnType<typeof useWorkspaceStore>;

  beforeEach(() => {
    session.close.mockResolvedValue(true);
    session.open.mockResolvedValue(true);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "note_templates_list") return [];
      if (command === "note_list") return [];
      if (command === "workspace_scan") return workspace.scan;
      if (command === "note_create") {
        const parent =
          args && "parentRelativePath" in args ? (args.parentRelativePath ?? "Inbox") : "Inbox";
        return created(parent ? `${parent}/未命名笔记.md` : "未命名笔记.md");
      }
      throw new Error(`未预期的命令 ${command}`);
    });
    const pinia = createPinia();
    workspace = useWorkspaceStore(pinia);
    workspace.status = { id: "workspace-a", root, exists: true, configured: true };
    workspace.scan = {
      root,
      entries: ["会议", nested].map((relativePath) => ({
        relativePath,
        name: relativePath.split("/").at(-1) ?? relativePath,
        isDir: true,
        modifiedAt: null,
        size: 0,
      })),
      truncated: false,
      warnings: [],
    };
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp(NoteListPane);
    app.use(pinia);
    list = app.mount(host) as InstanceType<typeof NoteListPane>;
  });

  afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  it("默认使用当前子文件夹，同时可以显式选中根目录", async () => {
    workspace.selectFolder(nested);
    const folder = await openCreateDialog();
    expect(folder.value).toBe(nested);
    expect([...folder.options].map((option) => option.value)).toEqual([
      "",
      "会议",
      nested,
      "Inbox",
    ]);
    folder.value = "";
    folder.dispatchEvent(new Event("change", { bubbles: true }));
    submit();
    await vi.waitFor(() =>
      expect(session.open).toHaveBeenCalledWith("未命名笔记.md", "workspace-a"),
    );
    expect(invoke).toHaveBeenCalledWith("note_create", {
      parentRelativePath: "",
      title: "未命名笔记",
      content: "# 未命名笔记\n\n",
      workspaceId: "workspace-a",
      expectedWorkspaceRoot: root,
    });
    expect(workspace.selectedFolder).toBeNull();
  });

  it("未选中文件夹时保留按需创建 Inbox 的默认行为", async () => {
    const folder = await openCreateDialog();
    expect(folder.value).toBe("Inbox");
    submit();
    await vi.waitFor(() =>
      expect(session.open).toHaveBeenCalledWith("Inbox/未命名笔记.md", "workspace-a"),
    );
    expect(invoke).toHaveBeenCalledWith(
      "note_create",
      expect.objectContaining({ parentRelativePath: null, workspaceId: "workspace-a" }),
    );
    expect(workspace.selectedFolder).toBe("Inbox");
  });

  it("保存旧笔记期间切换工作区时，中止旧对话框的新建请求", async () => {
    let finishSave: (saved: boolean) => void = () => {};
    session.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        }),
    );
    await openCreateDialog();
    submit();
    expect(session.close).toHaveBeenCalledOnce();
    workspace.status = { id: "workspace-b", root: "C:/notes-b", exists: true, configured: true };
    finishSave(true);
    await vi.waitFor(() => expect(document.querySelector('[aria-label="新建笔记"]')).toBeNull());
    expect(vi.mocked(invoke).mock.calls).toEqual([["note_templates_list", undefined]]);
  });
});

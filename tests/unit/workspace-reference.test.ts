import { createPinia, setActivePinia } from "pinia";
import { effectScope, type EffectScope } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorkspaceReference } from "@/features/editor/use-workspace-reference";
import { noteService } from "@/services/note.service";
import { workspaceService } from "@/services/workspace.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteDocument, WorkspaceFileRoute } from "@/types/api";

const root = "D:\\参考库";
const active = "Inbox/正在编辑.md";
const companion = "Inbox/被引用.md";
let view: EffectScope;

function route(relativePath: string, workspaceId = "ws-a"): WorkspaceFileRoute {
  return {
    kind: "workspace",
    workspaceId,
    workspaceName: null,
    absolutePath: `${root}/${relativePath}`,
    relativePath,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  view = effectScope();
  const workspace = useWorkspaceStore();
  workspace.status = { root, configured: true, exists: true, id: "ws-a" };
  workspace.selectedPath = active;
  const editor = useNoteSessionStore();
  editor.path = active;
  editor.workspaceId = "ws-a";
  editor.workspaceRoot = root;
  editor.content = "# 原有编辑内容";
});

afterEach(() => {
  view.stop();
  vi.restoreAllMocks();
});

function openReference() {
  const reference = view.run(useWorkspaceReference)!;
  reference.open.value = true;
  return reference;
}

it("从同一编辑缓冲区实时读取原文，可更新参考而不读取或写入磁盘", () => {
  const read = vi.spyOn(noteService, "read");
  const write = vi.spyOn(noteService, "write");
  const editor = useNoteSessionStore();
  const reference = openReference();
  const identity = reference.document.value!.key;
  editor.content = "# 新的未保存内容";
  expect(reference.document.value).toMatchObject({ key: identity, markdown: editor.content });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("省略扩展名的链接只更新对照笔记和章节，保留原编辑标签", async () => {
  const resolveFile = vi.spyOn(workspaceService, "resolveFile").mockResolvedValue(route(companion));
  vi.spyOn(noteService, "read").mockResolvedValue({
    relativePath: companion,
    content: "## 目标章节",
    modifiedAt: null,
    revision: "v1",
  });
  const reference = openReference();
  const editor = useNoteSessionStore();
  await reference.openLink("被引用#目标章节");
  expect(resolveFile).toHaveBeenCalledWith(`${root}/Inbox/被引用`, true);
  expect(reference.document.value).toMatchObject({ notePath: companion, markdown: "## 目标章节" });
  expect(reference.fragment.value).toBe("目标章节");
  expect(editor.path).toBe(active);
  expect(editor.content).toBe("# 原有编辑内容");
  expect(useWorkspaceStore().selectedPath).toBe(active);
});

it("忽略重新定位后返回的旧工作区读请求", async () => {
  vi.spyOn(workspaceService, "resolveFile").mockResolvedValue(route(companion));
  let complete!: (document: NoteDocument) => void;
  const read = vi.spyOn(noteService, "read").mockReturnValue(
    new Promise<NoteDocument>((resolve) => {
      complete = resolve;
    }),
  );
  const reference = openReference();
  const loading = reference.select(companion);
  await Promise.resolve();
  expect(read).toHaveBeenCalledWith(companion, "ws-a");
  const workspace = useWorkspaceStore();
  workspace.status = { root: "D:\\新目录", configured: true, exists: true, id: "ws-a" };
  complete({ relativePath: companion, content: "旧内容", modifiedAt: null, revision: "v1" });
  await loading;
  expect(reference.open.value).toBe(false);
  expect(reference.selectedPath.value).toBe("");
  expect(reference.document.value).toBeNull();
  expect(reference.loading.value).toBe(false);
});

it("不读取最终解析到另一工作区的目标路径", async () => {
  vi.spyOn(workspaceService, "resolveFile").mockResolvedValue(route(companion, "ws-b"));
  const read = vi.spyOn(noteService, "read");
  const reference = openReference();
  await reference.select(companion);
  expect(reference.error.value).toContain("不在当前工作区");
  expect(reference.document.value).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("参考读取保留未保存标签，已保存标签重新从磁盘取内容", async () => {
  vi.spyOn(workspaceService, "resolveFile").mockResolvedValue(route(companion));
  const editor = useNoteSessionStore();
  vi.spyOn(editor, "bufferedMarkdownFor").mockReturnValue("# 内存草稿");
  editor.openSessions = [
    {
      key: "reference",
      workspaceId: "ws-a",
      path: companion,
      title: "被引用",
      dirty: true,
      active: false,
    },
  ];
  const read = vi.spyOn(noteService, "read").mockResolvedValue({
    relativePath: companion,
    content: "# 磁盘新版",
    modifiedAt: null,
    revision: "v2",
  });
  const reference = openReference();
  await reference.select(companion);
  expect(reference.document.value?.markdown).toBe("# 内存草稿");
  expect(read).not.toHaveBeenCalled();
  editor.openSessions = editor.openSessions.map((tab) => ({ ...tab, dirty: false }));
  await reference.select(companion);
  expect(reference.document.value?.markdown).toBe("# 磁盘新版");
  expect(read).toHaveBeenCalledWith(companion, "ws-a");
});

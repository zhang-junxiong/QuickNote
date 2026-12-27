import { EditorSelection, StateEffect } from "@codemirror/state";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNoteSessionStore, type TabEditorView } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteDocument, WorkspaceRecord, WorkspaceStatus } from "@/types/api";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  stat: vi.fn(),
  write: vi.fn(),
  getStatus: vi.fn(),
  switchTo: vi.fn(),
  listWorkspaces: vi.fn(),
  getDraft: vi.fn(),
}));

vi.mock("@/services/note.service", () => ({
  noteService: {
    read: mocks.read,
    stat: mocks.stat,
    write: mocks.write,
    markOpened: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
    listTrash: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/services/recovery.service", () => ({
  recoveryService: {
    get: mocks.getDraft,
    put: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/services/workspace.service", () => ({
  workspaceService: {
    getStatus: mocks.getStatus,
    switchTo: mocks.switchTo,
    list: mocks.listWorkspaces,
    scan: vi.fn().mockResolvedValue(null),
  },
}));

const a = { id: "workspace-a", root: "C:\\temp\\synthetic-a" };
const b = { id: "workspace-b", root: "C:\\temp\\synthetic-b" };
const sameName = "Inbox/same.md";
const second = "Inbox/second.md";
const scroll = StateEffect.define<null>().of(null);
const savedView: TabEditorView = {
  mode: "source",
  writingView: { focus: true, typewriter: true },
  position: { selection: EditorSelection.single(5, 2), scroll, history: { undo: "original" } },
};
const alternateView: TabEditorView = {
  mode: "inline",
  writingView: { focus: false, typewriter: false },
  position: { selection: EditorSelection.single(4), scroll },
};

function status({ id, root }: typeof a): WorkspaceStatus {
  return { configured: true, exists: true, id, root };
}

function registration(identity: typeof a): WorkspaceRecord {
  return {
    ...identity,
    name: identity.id,
    isCurrent: false,
    lineageId: null,
    lastOpenedAt: null,
    state: "active",
  };
}

function document(relativePath: string, content: string): NoteDocument {
  return {
    relativePath,
    content,
    revision: `revision:${content}`,
    modifiedAt: "2026-11-30T00:00:00Z",
  };
}

let disk: Map<string, NoteDocument>;
let session: ReturnType<typeof useNoteSessionStore>;
let workspace: ReturnType<typeof useWorkspaceStore>;

function addNote(id: string, path: string, content: string) {
  disk.set(`${id}:${path}`, document(path, content));
}

beforeEach(async () => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  setActivePinia(createPinia());
  session = useNoteSessionStore();
  workspace = useWorkspaceStore();
  disk = new Map();
  let current = a;
  addNote(a.id, sameName, "A synthetic note");
  addNote(a.id, second, "A second note");
  addNote(b.id, sameName, "B synthetic note");
  mocks.getStatus.mockImplementation(async () => status(current));
  mocks.listWorkspaces.mockResolvedValue([registration(a), registration(b)]);
  mocks.switchTo.mockImplementation(async (id: string) => {
    current = id === a.id ? a : b;
    return status(current);
  });
  mocks.read.mockImplementation(async (path: string, id: string) => {
    const note = disk.get(`${id}:${path}`);
    if (!note) throw { code: "NOTE_NOT_FOUND", message: "文件已删除" };
    return note;
  });
  mocks.getDraft.mockResolvedValue(null);
  await workspace.refreshAll();
});

afterEach(() => session.reset());

it.each([true, false])(
  "retains an externally moved editor across a refresh (poll first: %s)",
  async (pollFirst) => {
    await session.open(sameName, a.id);
    workspace.selectNote(sameName);
    disk.delete(`${a.id}:${sameName}`);
    mocks.stat.mockRejectedValue({ code: "NOTE_NOT_FOUND", message: "文件已删除" });
    if (pollFirst) await session.pollExternal();
    await workspace.refreshNotes();
    if (!pollFirst) await session.pollExternal();
    expect(workspace.selectedPath).toBe(sameName);
    expect(workspace.notes).toEqual([]);
    expect(session.content).toBe("A synthetic note");
    expect(session.conflict?.reason).toBe("deleted");
    expect(mocks.write).not.toHaveBeenCalled();
  },
);

it("clears a missing selection without a matching active session, root and workspace", async () => {
  workspace.selectNote(sameName);
  await workspace.refreshNotes();
  expect(workspace.selectedPath).toBeNull();
  await session.open(sameName, a.id);
  for (const target of [
    { ...a, root: b.root },
    { ...a, id: b.id },
  ]) {
    workspace.status = status(target);
    workspace.selectNote(sameName);
    await workspace.refreshNotes();
    expect(workspace.selectedPath).toBeNull();
  }
});

it("reads a tab's heading source only for its original workspace and root", async () => {
  await session.open(sameName, a.id);
  session.updateContent("# 尚未保存的标题");
  expect(session.bufferedMarkdownFor(sameName, a.id, a.root)).toBe("# 尚未保存的标题");
  expect(session.bufferedMarkdownFor(sameName, b.id, b.root)).toBeNull();
  expect(session.bufferedMarkdownFor(sameName, a.id, b.root)).toBeNull();
  session.updateContent("A synthetic note");

  await session.open(second, a.id);
  expect(session.bufferedMarkdownFor(sameName, a.id, a.root + "\\")).toBe("A synthetic note");
  expect(session.path).toBe(second);
  expect(session.bufferedMarkdownFor(sameName, a.id, b.root)).toBeNull();
});

describe("open tab views", () => {
  const identity = () => ({
    documentKey: session.editorDocumentKey,
    notePath: session.path!,
    workspaceId: session.workspaceId,
  });

  it("remembers the outgoing view using the mounted document identity", async () => {
    await session.open(sameName, a.id);
    const first = identity();
    await session.open(second, a.id);
    session.rememberTabView(first, "A synthetic note", savedView);
    expect(session.readTabView()).toBeNull();
    session.rememberTabView(identity(), session.content, alternateView);

    await session.open(sameName, a.id);
    expect(session.readTabView()).toEqual(savedView);
    await session.open(second, a.id);
    expect(session.readTabView()).toEqual(alternateView);
    session.reset();
    await session.open(second, a.id);
    expect(session.readTabView()).toEqual(alternateView);
  });

  it("isolates identically named tabs and rejects positions after root or text changes", async () => {
    await session.open(sameName, a.id);
    const first = identity();
    session.rememberTabView(first, "obsolete text", savedView);
    expect(session.readTabView()).toEqual({ ...savedView, position: null });

    await workspace.switchWorkspace(b.id);
    await session.open(sameName, b.id);
    expect(session.readTabView()).toBeNull();
    session.rememberTabView(identity(), session.content, alternateView);
    await workspace.switchWorkspace(a.id);
    workspace.status = status({ ...a, root: "C:\\temp\\replaced-a" });
    await session.open(sameName, a.id);
    session.rememberTabView(first, "A synthetic note", savedView);
    expect(session.readTabView()).toBeNull();
  });

  it("discards stale history even when the same bytes return after a disk replacement", async () => {
    await session.open(sameName, a.id);
    const first = identity();
    const original = session.content;
    session.rememberTabView(first, original, savedView);
    expect(session.readTabView()).toEqual(savedView);

    addNote(a.id, sameName, "Replaced by an external editor");
    expect(await session.useDiskVersion()).toBe(true);
    expect(session.readTabView()).toEqual({ ...savedView, position: null });

    // A hidden editor's older capture can arrive after the model replacement.
    session.rememberTabView(first, original, savedView);
    addNote(a.id, sameName, original);
    expect(await session.useDiskVersion()).toBe(true);
    expect(session.readTabView()).toEqual({ ...savedView, position: null });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("discards saved undo metadata on a disk change of only the line endings", async () => {
    const original = "第一行\r\n第二行";
    const replacement = "第一行\n第二行";
    addNote(a.id, sameName, original);
    await session.open(sameName, a.id);
    session.rememberTabView(identity(), original, savedView);
    expect(session.readTabView()).toEqual(savedView);
    addNote(a.id, sameName, replacement);
    expect(await session.useDiskVersion()).toBe(true);
    expect(session.content).toBe(replacement);
    expect(session.readTabView()).toEqual({ ...savedView, position: null });
    expect(mocks.write).not.toHaveBeenCalled();
  });
});

describe("reopen closed workspace tabs", () => {
  it("saves and closes a background tab while keeping the current editor on its own draft", async () => {
    await session.open(sameName, a.id);
    session.updateContent("Background draft");
    await session.open(second, a.id);
    session.updateContent("Current draft");
    const saved = document(sameName, "Background draft");
    mocks.write.mockImplementationOnce(async () => {
      disk.set(`${a.id}:${sameName}`, saved);
      return saved;
    });

    expect(await session.closeInactiveTab(sameName, a.id, savedView)).toBeNull();
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      {
        relativePath: sameName,
        content: "Background draft",
        expectedRevision: "revision:A synthetic note",
        expectedWorkspaceRoot: a.root,
      },
      a.id,
    );
    expect(session.path).toBe(second);
    expect(session.content).toBe("Current draft");
    expect(session.dirty).toBe(true);
    expect(session.openSessions).toMatchObject([{ path: second, active: true }]);
    expect(await session.reopenClosedTab()).toEqual({ path: sameName, view: savedView });
    expect(session.content).toBe("Background draft");
  });

  it("keeps the background tab and its editable draft when its write fails", async () => {
    await session.open(sameName, a.id);
    session.updateContent("Keep this draft");
    await session.open(second, a.id);
    mocks.write.mockRejectedValueOnce({ code: "IO_ERROR", message: "writer blocked" });

    expect(await session.closeInactiveTab(sameName, a.id, savedView)).toBe("writer blocked");
    expect(session.path).toBe(second);
    expect(session.openSessions).toMatchObject([
      { path: sameName, active: false, dirty: true },
      { path: second, active: true },
    ]);
    expect(session.canReopenTab).toBe(false);
    expect(await session.open(sameName, a.id)).toBe(true);
    expect(session.content).toBe("Keep this draft");
  });

  it("reopens LIFO across workspaces with same paths and keeps each view and active selection", async () => {
    await session.open(sameName, a.id);
    expect(await session.close(savedView)).toBe(true);
    await workspace.switchWorkspace(b.id);
    await session.open(sameName, b.id);
    expect(await session.close(alternateView)).toBe(true);

    expect(await session.reopenClosedTab()).toEqual({ path: sameName, view: alternateView });
    expect(session.workspaceId).toBe(b.id);
    expect(session.content).toBe("B synthetic note");
    expect(session.readTabView()).toEqual(alternateView);
    expect(await session.reopenClosedTab()).toEqual({ path: sameName, view: savedView });
    expect(workspace.currentWorkspaceId).toBe(a.id);
    expect(session.workspaceId).toBe(a.id);
    expect(session.content).toBe("A synthetic note");
    expect(session.readTabView()).toEqual(savedView);
    expect(session.openSessions.filter(({ active }) => active)).toMatchObject([
      { workspaceId: a.id },
    ]);
    expect(session.canReopenTab).toBe(false);
  });

  it("reads current disk text after closing, leaving only obsolete text ranges behind", async () => {
    await session.open(sameName, a.id);
    await session.close(savedView);
    addNote(a.id, sameName, "Disk edited while closed");

    expect(await session.reopenClosedTab()).toEqual({
      path: sameName,
      view: { ...savedView, position: null },
    });
    expect(session.content).toBe("Disk edited while closed");
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("skips a deleted note and rejects a workspace entry from before relocation", async () => {
    await session.open(second, a.id);
    await session.close(savedView);
    await session.open(sameName, a.id);
    await session.close(alternateView);
    await workspace.switchWorkspace(b.id);
    await session.open(sameName, b.id);
    await session.close(alternateView);
    workspace.status = status({ ...b, root: "C:\\temp\\relocated" });
    disk.delete(`${a.id}:${sameName}`);
    mocks.read.mockClear();
    expect(await session.reopenClosedTab()).toEqual({ path: second, view: savedView });
    expect(mocks.read.mock.calls).toEqual([
      [sameName, a.id],
      [second, a.id],
    ]);
    expect(session.canReopenTab).toBe(false);
  });

  it("keeps active draft and retryable history when cross-workspace save fails", async () => {
    await session.open(sameName, a.id);
    await session.close(savedView);
    await workspace.switchWorkspace(b.id);
    await session.open(sameName, b.id);
    session.updateContent("B unsaved draft");
    mocks.switchTo.mockClear();
    mocks.write.mockRejectedValue({ code: "IO_ERROR", message: "writer blocked" });

    expect(await session.reopenClosedTab()).toEqual({ error: "存在未保存内容，已取消切换工作区" });
    expect(mocks.switchTo).not.toHaveBeenCalled();
    expect(session.workspaceId).toBe(b.id);
    expect(session.content).toBe("B unsaved draft");
    expect(session.dirty).toBe(true);
    expect(session.canReopenTab).toBe(true);
    expect(await session.close(savedView)).toBe(false);
    expect(session.path).toBe(sameName);
  });

  it("keeps same-workspace drafts buffered and remembers only explicit tab closure", async () => {
    await session.open(sameName, a.id);
    await session.close(savedView);
    await session.open(second, a.id);
    session.updateContent("Current unsaved draft");
    expect(await session.reopenClosedTab()).toEqual({ path: sameName, view: savedView });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(await session.close()).toBe(true);
    expect(session.canReopenTab).toBe(false);
    await session.open(second, a.id);
    expect(session.content).toBe("Current unsaved draft");
    expect(session.dirty).toBe(true);
  });

  it("retains the current tab when a preflight is overtaken by a newer open", async () => {
    await session.open(sameName, a.id);
    await session.close(savedView);
    let finishRead!: (document: NoteDocument) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise<NoteDocument>((resolve) => {
          finishRead = resolve;
        }),
    );
    const reopening = session.reopenClosedTab();
    await session.open(second, a.id);
    finishRead(document(sameName, "Late preflight result"));

    expect(await reopening).toBeNull();
    expect(session.path).toBe(second);
    expect(session.canReopenTab).toBe(true);
  });

  it("does not apply the prepared document when another workspace remains active", async () => {
    await session.open(sameName, a.id);
    await session.close(savedView);
    await workspace.switchWorkspace(b.id);
    await session.open(sameName, b.id);
    vi.spyOn(workspace, "switchWorkspace").mockResolvedValueOnce(true);

    expect(await session.reopenClosedTab()).toEqual({ error: "无法重新打开关闭的笔记" });
    expect(workspace.currentWorkspaceId).toBe(b.id);
    expect(session.workspaceId).toBe(b.id);
    expect(session.content).toBe("B synthetic note");
    expect(session.canReopenTab).toBe(true);
  });
});

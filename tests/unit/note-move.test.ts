import * as organize from "@/features/notes/organization";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNoteSessionStore, type MoveNoteSource } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteDocument, RecoveryDraft } from "@/types/api";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  move: vi.fn(),
  write: vi.fn(),
  getDraft: vi.fn(),
}));

vi.mock("@/services/note.service", () => ({
  noteService: {
    read: mocks.read,
    move: mocks.move,
    write: mocks.write,
    list: vi.fn().mockResolvedValue([]),
    markOpened: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/services/recovery.service", () => ({
  recoveryService: {
    get: mocks.getDraft,
    put: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/services/workspace.service", () => ({
  workspaceService: { scan: vi.fn().mockResolvedValue(null) },
}));

const originalPath = "Inbox/说明.markdown";
const targetParent = "Archive/项目";
const movedPath = `${targetParent}/说明.markdown`;
const secondPath = "Inbox/另一篇.md";
const source: MoveNoteSource = {
  relativePath: originalPath,
  workspaceId: "workspace-a",
  workspaceRoot: "D:\\Synthetic-A",
};

function document(relativePath: string, content: string, revision: string): NoteDocument {
  return { relativePath, content, revision, modifiedAt: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>((done) => (resolve = done)), resolve };
}

function recovery(content: string): RecoveryDraft {
  return { relativePath: originalPath, content, baseRevision: "original", savedAt: "" };
}

const saved = document(originalPath, "[材料](ref.md)\n", "original");
const buffer = "[材料](ref.md)\n\n![图](assets/图.png)\n";
const moved = document(
  movedPath,
  "[材料](../../Inbox/ref.md)\n\n![图](../../Inbox/assets/%E5%9B%BE.png)\n",
  "moved",
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const mock of Object.values(mocks)) mock.mockReset();
  setActivePinia(createPinia());
  useWorkspaceStore().status = {
    configured: true,
    exists: true,
    id: source.workspaceId,
    root: source.workspaceRoot,
  };
  mocks.read.mockResolvedValue(saved);
  mocks.getDraft.mockResolvedValue(null);
  mocks.move.mockResolvedValue(moved);
});

afterEach(() => {
  useNoteSessionStore().reset();
  vi.useRealTimers();
});

async function openDirty() {
  const session = useNoteSessionStore();
  expect(await session.open(originalPath)).toBe(true);
  session.updateContent(buffer);
  return session;
}

it("moves the latest active edit and its matching recovery draft in a single operation", async () => {
  const session = await openDirty();
  mocks.getDraft.mockImplementation((path: string) =>
    Promise.resolve(path === originalPath ? recovery(buffer) : null),
  );
  await expect(session.moveNote(source, targetParent)).resolves.toEqual(moved);
  expect(mocks.move).toHaveBeenCalledWith(originalPath, targetParent, source.workspaceId, {
    expectedWorkspaceRoot: source.workspaceRoot,
    expectedRevision: saved.revision,
    content: moved.content,
    expectedRecovery: { content: buffer, baseRevision: saved.revision },
  });
  expect(mocks.write).not.toHaveBeenCalled();
  expect(session.path).toBe(movedPath);
  expect(session.content).toBe(moved.content);
  expect(session.baseRevision).toBe(moved.revision);
  expect(session.dirty).toBe(false);
  expect(session.openSessions.map(({ path }) => path)).toEqual([movedPath]);
});

it("让原生移动命令核对无扩展名的自链接", async () => {
  const session = useNoteSessionStore();
  const markdown = "[本篇](./说明#验证)\n";
  const adjusted = "[本篇](%E8%AF%B4%E6%98%8E.markdown#验证)\n";
  mocks.read.mockResolvedValue(document(originalPath, markdown, "original"));
  mocks.move.mockResolvedValue(document(movedPath, adjusted, "moved"));

  await session.moveNote(source, targetParent);
  expect(mocks.move).toHaveBeenCalledWith(originalPath, targetParent, source.workspaceId, {
    expectedWorkspaceRoot: source.workspaceRoot,
    expectedRevision: "original",
    content: adjusted,
    rewriteExtensionlessSelfLinks: true,
  });
});

it("moves a buffered dirty tab without taking focus from the current tab", async () => {
  const session = await openDirty();
  mocks.read.mockResolvedValueOnce(document(secondPath, "第二篇", "second"));
  expect(await session.open(secondPath)).toBe(true);
  await session.moveNote(source, targetParent);
  expect(mocks.move).toHaveBeenCalledWith(
    originalPath,
    targetParent,
    source.workspaceId,
    expect.objectContaining({ content: moved.content }),
  );
  expect(session.path).toBe(secondPath);
  expect(session.openSessions.map(({ path, dirty }) => [path, dirty])).toEqual([
    [movedPath, false],
    [secondPath, false],
  ]);
  expect(await session.open(movedPath)).toBe(true);
  expect(session.content).toBe(moved.content);
  expect(mocks.read).not.toHaveBeenCalledWith(movedPath, source.workspaceId);
  expect(mocks.write).not.toHaveBeenCalled();
});

it("keeps moving paths locked and does not replace another workspace's active tab on late success", async () => {
  const session = await openDirty();
  const started = deferred<void>();
  const result = deferred<NoteDocument>();
  mocks.move.mockImplementationOnce(() => {
    started.resolve();
    return result.promise;
  });
  const pending = session.moveNote(source, targetParent);
  await started.promise;
  expect(session.moveLocked).toBe(true);
  expect(await session.open(movedPath)).toBe(false);
  expect(await session.open(originalPath)).toBe(false);
  expect(await session.flush()).toBe(false);
  expect((await session.prepareExit()).ok).toBe(false);

  const workspace = useWorkspaceStore();
  workspace.status = { configured: true, exists: true, id: "workspace-b", root: "D:\\Synthetic-B" };
  mocks.read.mockResolvedValueOnce(document(originalPath, "同名笔记在 B 库", "other-workspace"));
  expect(await session.open(originalPath)).toBe(true);
  workspace.selectedPath = originalPath;
  result.resolve(moved);
  await pending;
  expect(session.moveLocked).toBe(false);
  expect(session.workspaceId).toBe("workspace-b");
  expect(session.content).toBe("同名笔记在 B 库");
  expect(workspace.selectedPath).toBe(originalPath);
  expect(session.openSessions.map(({ workspaceId, path }) => [workspaceId, path])).toEqual([
    [source.workspaceId, movedPath],
    ["workspace-b", originalPath],
  ]);
});

it("preserves the dirty active tab and unlocks editing when the native command rejects a collision", async () => {
  const session = await openDirty();
  mocks.move.mockRejectedValueOnce(new Error("目标位置已存在同名笔记"));
  await expect(session.moveNote(source, targetParent)).rejects.toThrow("同名笔记");
  expect(session.path).toBe(originalPath);
  expect(session.content).toBe(buffer);
  expect(session.persistedContent).toBe(saved.content);
  expect(session.moveLocked).toBe(false);
  expect(mocks.write).not.toHaveBeenCalled();
  session.updateContent("继续编辑");
  expect(session.content).toBe("继续编辑");
});

it("does not move dirty content over an externally changed revision", async () => {
  const session = await openDirty();
  mocks.read.mockResolvedValueOnce(document(originalPath, "磁盘的新内容", "external"));
  await expect(session.moveNote(source, targetParent)).rejects.toMatchObject({
    code: "EXTERNAL_MODIFICATION_CONFLICT",
  });
  expect(session.content).toBe(buffer);
  expect(mocks.move).not.toHaveBeenCalled();
});

it.each([originalPath, movedPath])(
  "preserves an unresolved recovery draft for %s",
  async (path) => {
    const session = await openDirty();
    mocks.getDraft.mockImplementation((candidate: string) =>
      Promise.resolve(candidate === path ? recovery("另一份未保存的内容") : null),
    );
    await expect(session.moveNote(source, targetParent)).rejects.toMatchObject({
      code: "UNSAVED_CHANGES",
    });
    expect(session.content).toBe(buffer);
    expect(mocks.move).not.toHaveBeenCalled();
  },
);

it("rejects a relocated workspace before sending a plan from a pending read", async () => {
  const session = await openDirty();
  const reading = deferred<void>();
  const disk = deferred<NoteDocument>();
  mocks.read.mockImplementationOnce(() => {
    reading.resolve();
    return disk.promise;
  });
  const pending = session.moveNote(source, targetParent);
  await reading.promise;
  const workspace = useWorkspaceStore();
  workspace.status = { ...workspace.status!, root: "D:\\Relocated" };
  disk.resolve(saved);
  await expect(pending).rejects.toMatchObject({ code: "WORKSPACE_INVALID" });
  expect(mocks.move).not.toHaveBeenCalled();
  expect(session.path).toBe(originalPath);
  expect(session.content).toBe(buffer);
});

it("waits for an already running save and uses its new revision for the move", async () => {
  const session = await openDirty();
  const write = deferred<NoteDocument>();
  mocks.write.mockReturnValueOnce(write.promise);
  const saving = session.flush();
  const nextBuffer = `${buffer}最后一行\n`;
  session.updateContent(nextBuffer);
  const written = document(originalPath, buffer, "pending-save");
  mocks.read.mockResolvedValueOnce(written);
  const destination = document(movedPath, `${moved.content}最后一行\n`, "latest-move");
  mocks.move.mockResolvedValueOnce(destination);
  const pending = session.moveNote(source, targetParent);
  await Promise.resolve();
  expect(mocks.move).not.toHaveBeenCalled();
  write.resolve(written);
  await expect(saving).resolves.toBe(true);
  await expect(pending).resolves.toEqual(destination);
  expect(mocks.move).toHaveBeenCalledWith(originalPath, targetParent, source.workspaceId, {
    expectedWorkspaceRoot: source.workspaceRoot,
    expectedRevision: written.revision,
    content: destination.content,
  });
  expect(session.content).toBe(destination.content);
  expect(mocks.write).toHaveBeenCalledTimes(1);
});

it("reopens a previously closed tab at its new path", async () => {
  const session = useNoteSessionStore();
  await session.open(originalPath);
  const view = {
    mode: "source" as const,
    writingView: { focus: false, typewriter: true },
    position: null,
  };
  await expect(session.close(view)).resolves.toBe(true);
  await session.moveNote(source, targetParent);
  expect(session.path).toBeNull();
  mocks.read.mockResolvedValueOnce(moved);
  await expect(session.reopenClosedTab()).resolves.toEqual({ path: movedPath, view });
  expect(mocks.read).toHaveBeenLastCalledWith(movedPath, source.workspaceId);
  expect(session.path).toBe(movedPath);
});

it("organizes a buffered dirty note and an active backlink without dropping either tab", async () => {
  const session = await openDirty();
  const incoming = document(secondPath, "[link](说明.markdown)", "incoming");
  mocks.read.mockResolvedValueOnce(incoming);
  expect(await session.open(secondPath)).toBe(true);
  const scope = { workspaceId: source.workspaceId, expectedWorkspaceRoot: source.workspaceRoot };
  const initial = session.previewBufferedOrganization(scope, {
    token: "token",
    notes: [saved, incoming],
    files: [originalPath, secondPath],
    folders: [targetParent],
  });
  const plan = organize.planOrganization(
    initial,
    { mode: "move", paths: [originalPath] },
    targetParent,
  );
  expect(plan.buffers).toEqual([{ from: originalPath, content: buffer }]);
  const rewritten = document(
    secondPath,
    plan.edits.find((e) => e.from === secondPath)!.content,
    "new-reference",
  );
  const native = vi.spyOn(organize, "applyOrganization").mockResolvedValue([moved, rewritten]);
  try {
    await session.commitOrganization(scope, initial, plan);
    expect(native).toHaveBeenCalledTimes(1);
    expect(session.openSessions.map((t) => t.path)).toEqual([movedPath, secondPath]);
    expect(session.path).toBe(secondPath);
    expect(session.content).toBe(rewritten.content);
    expect(await session.open(movedPath)).toBe(true);
    expect(session.content).toBe(moved.content);
  } finally {
    native.mockRestore();
  }
});

it("refuses a stale organization preview and preserves the newer dirty buffer", async () => {
  const session = await openDirty();
  const scope = { workspaceId: source.workspaceId, expectedWorkspaceRoot: source.workspaceRoot };
  const initial = session.previewBufferedOrganization(scope, {
    token: "token",
    notes: [saved],
    files: [originalPath],
    folders: [targetParent],
  });
  const plan = organize.planOrganization(
    initial,
    { mode: "move", paths: [originalPath] },
    targetParent,
  );
  session.updateContent(buffer + "newer");
  const native = vi.spyOn(organize, "applyOrganization");
  try {
    await expect(session.commitOrganization(scope, initial, plan)).rejects.toThrow(
      "编辑内容已变化",
    );
    expect(native).not.toHaveBeenCalled();
    expect(session.path).toBe(originalPath);
    expect(session.content).toBe(buffer + "newer");
    expect(session.dirty).toBe(true);
  } finally {
    native.mockRestore();
  }
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import type { NoteDocument } from "@/types/api";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  markOpened: vi.fn(),
  create: vi.fn(),
  stat: vi.fn(),
  recoveryPut: vi.fn(),
  recoveryGet: vi.fn(),
  recoveryRemove: vi.fn(),
  recoveryList: vi.fn(),
}));

vi.mock("@/services/note.service", () => ({
  noteService: {
    read: mocks.read,
    write: mocks.write,
    markOpened: mocks.markOpened,
    create: mocks.create,
    stat: mocks.stat,
  },
}));

vi.mock("@/services/recovery.service", () => ({
  recoveryService: {
    put: mocks.recoveryPut,
    get: mocks.recoveryGet,
    remove: mocks.recoveryRemove,
    list: mocks.recoveryList,
  },
}));

import { useNoteSessionStore } from "@/stores/note-session";

function documentOf(content: string, revision = `rev-${content}`): NoteDocument {
  return {
    relativePath: "Inbox/a.md",
    content,
    revision,
    modifiedAt: "2026-11-20T10:00:00+08:00",
  };
}

let store: ReturnType<typeof useNoteSessionStore> | null = null;
let tableEditor: EditorAdapter | undefined;
let tableHost: HTMLElement | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.recoveryGet.mockResolvedValue(null);
  mocks.recoveryPut.mockResolvedValue(undefined);
  mocks.recoveryRemove.mockResolvedValue(undefined);
  mocks.recoveryList.mockResolvedValue([]);
  mocks.markOpened.mockResolvedValue(undefined);
  mocks.write.mockImplementation(async ({ content }: { content: string }) => documentOf(content));
});

afterEach(() => {
  tableEditor?.destroy();
  tableHost?.remove();
  tableEditor = undefined;
  tableHost = undefined;
  store?.reset();
  store = null;
});

async function openTableNote() {
  const source = "| 名称 | 备注 |\n| --- | --- |\n| 原文 | 备注 |";
  const session = useNoteSessionStore();
  store = session;
  mocks.read.mockResolvedValueOnce(documentOf(source, "rev-table"));
  await session.open("Inbox/a.md");
  const host = document.body.appendChild(document.createElement("div"));
  tableHost = host;
  tableEditor = createCodeMirrorAdapter({
    parent: host,
    initial: session.content,
    onChange: session.updateContent,
  });
  const cell = await vi.waitFor(() => {
    const input = host.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  const edit = () => {
    cell.value = "本地待提交单元格";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
  };
  mocks.stat.mockResolvedValue({ revision: "rev-external" });
  return { session, source, cell, edit };
}

describe("note-session 保存链路", () => {
  it("打开笔记后记录正文与 revision", async () => {
    mocks.read.mockResolvedValue(documentOf("hello", "rev-1"));
    store = useNoteSessionStore();

    await expect(store.open("Inbox/a.md")).resolves.toBe(true);
    expect(store.path).toBe("Inbox/a.md");
    expect(store.content).toBe("hello");
    expect(store.baseRevision).toBe("rev-1");
    expect(store.saveState).toBe("saved");
    expect(mocks.markOpened).toHaveBeenCalledWith("Inbox/a.md", null);
  });

  it("Wiki 来源命中已缓存标签时仍检查磁盘，拒绝后保留当前未保存会话", async () => {
    store = useNoteSessionStore();
    mocks.read.mockResolvedValueOnce(documentOf("已缓存来源"));
    await store.open("Inbox/a.md");
    mocks.read.mockResolvedValueOnce({
      ...documentOf("当前文档"),
      relativePath: "Inbox/b.md",
    });
    await store.open("Inbox/b.md");
    store.updateContent("当前未保存缓冲区");
    mocks.read.mockRejectedValueOnce({
      code: "INVALID_PATH",
      message: "Wiki 来源包含硬链接",
    });

    await expect(store.open("Inbox/a.md", null, { viaWiki: true })).resolves.toBe(false);
    expect(mocks.read).toHaveBeenNthCalledWith(3, "Inbox/a.md", null, { viaWiki: true });
    expect(store.path).toBe("Inbox/b.md");
    expect(store.content).toBe("当前未保存缓冲区");
    expect(store.dirty).toBe(true);
    expect(store.saveError?.code).toBe("INVALID_PATH");
    expect(store.openSessions).toHaveLength(2);
  });

  it("Wiki 来源通过安全读取后保留脏缓冲，轮询继续通过同一安全入口", async () => {
    store = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("初始内容", "rev-1"));
    await store.open("Inbox/a.md");
    store.updateContent("正在编辑");
    await expect(store.open("Inbox/a.md", null, { viaWiki: true })).resolves.toBe(true);
    expect(store.content).toBe("正在编辑");
    expect(mocks.read).toHaveBeenNthCalledWith(2, "Inbox/a.md", null, { viaWiki: true });

    mocks.read.mockRejectedValueOnce({ code: "INVALID_PATH", message: "文件身份已变化" });
    await store.pollExternal();
    expect(mocks.stat).not.toHaveBeenCalled();
    expect(mocks.read).toHaveBeenNthCalledWith(3, "Inbox/a.md", null, { viaWiki: true });
    expect(store.content).toBe("正在编辑");
    expect(store.saveState).toBe("conflict");
  });

  it("连续编辑时保存串行执行，后一次保存使用最新 revision", async () => {
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    const pending: Array<{ content: string; resolve: () => void }> = [];
    mocks.write.mockImplementation(
      ({ content }: { content: string }) =>
        new Promise((resolve) => {
          pending.push({
            content,
            resolve: () => resolve(documentOf(content, `rev-${content}`)),
          });
        }),
    );

    store.updateContent("A");
    const first = store.flush();
    await Promise.resolve();
    expect(pending.map((item) => item.content)).toEqual(["A"]);

    store.updateContent("B");
    const second = store.flush();
    expect(pending).toHaveLength(1);

    pending[0]?.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pending.map((item) => item.content)).toEqual(["A", "B"]);
    pending[1]?.resolve();

    await first;
    await second;
    expect(store.content).toBe("B");
    expect(store.baseRevision).toBe("rev-B");
    expect(store.saveState).toBe("saved");
  });

  it("revision 冲突时保留缓冲区并写入恢复草稿", async () => {
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    mocks.write.mockRejectedValue({
      code: "EXTERNAL_MODIFICATION_CONFLICT",
      message: "笔记已被其他程序修改",
      retryable: false,
    });

    store.updateContent("本地未保存内容");
    await expect(store.flush()).resolves.toBe(false);
    expect(store.content).toBe("本地未保存内容");
    expect(store.saveState).toBe("conflict");
    expect(store.conflict).not.toBeNull();
    await Promise.resolve();
    expect(mocks.recoveryPut).toHaveBeenCalledWith(
      "Inbox/a.md",
      "本地未保存内容",
      "rev-start",
      null,
      expect.any(String),
    );
  });

  it("轮询发现外部修改时暂停自动保存", async () => {
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");
    store.updateContent("本地修改");

    mocks.stat.mockResolvedValue({
      relativePath: "Inbox/a.md",
      revision: "rev-external",
      size: 10,
      modifiedAt: "2026-11-20T10:01:00+08:00",
    });
    await store.pollExternal();

    expect(store.conflict?.reason).toBe("modified");
    expect(store.saveState).toBe("conflict");
    expect(store.content).toBe("本地修改");
    await Promise.resolve();
    expect(mocks.recoveryPut).toHaveBeenCalled();
  });

  it("重读磁盘期间收到表格输入时保留草稿并进入已有冲突流程", async () => {
    const { session, source, edit } = await openTableNote();
    let resolveRead!: (value: NoteDocument) => void;
    mocks.read.mockImplementationOnce(
      () => new Promise<NoteDocument>((resolve) => (resolveRead = resolve)),
    );
    const polling = session.pollExternal();
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    edit();
    expect(session.dirty).toBe(false);
    resolveRead(documentOf(source.replace("原文", "磁盘版本"), "rev-external"));
    await polling;

    const draft = source.replace("原文", "本地待提交单元格");
    expect(session.content).toBe(draft);
    expect(session.baseRevision).toBe("rev-table");
    expect(session.conflict).toEqual({ reason: "modified", diskRevision: "rev-external" });
    expect(mocks.recoveryPut).toHaveBeenCalledWith(
      "Inbox/a.md",
      draft,
      "rev-table",
      null,
      expect.any(String),
    );
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("表格输入法组字期间推迟磁盘重载，待组字完成后保留本地编辑", async () => {
    const { session, source, cell, edit } = await openTableNote();
    cell.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    edit();
    await session.pollExternal();
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(session.conflict).toBeNull();
    expect(session.content).toBe(source);
    expect(cell.value).toBe("本地待提交单元格");

    cell.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await session.pollExternal();
    expect(session.content).toBe(source.replace("原文", "本地待提交单元格"));
    expect(session.conflict?.diskRevision).toBe("rev-external");
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("载入磁盘版本前把最新表格文本保留为恢复草稿", async () => {
    const { session, source, edit } = await openTableNote();
    const disk = source.replace("原文", "磁盘版本");
    const draft = source.replace("原文", "本地待提交单元格");
    mocks.read.mockResolvedValueOnce(documentOf(disk, "rev-external"));
    edit();
    mocks.recoveryPut.mockRejectedValueOnce(new Error("无法写入恢复稿"));
    await expect(session.useDiskVersion()).resolves.toBe(false);
    expect(session.content).toBe(draft);

    mocks.read.mockResolvedValueOnce(documentOf(disk, "rev-external"));
    await expect(session.useDiskVersion()).resolves.toBe(true);
    expect(session.content).toBe(disk);
    expect(mocks.recoveryPut).toHaveBeenLastCalledWith(
      "Inbox/a.md",
      draft,
      "rev-table",
      null,
      expect.any(String),
    );
  });

  it("另存副本等待期间收到表格输入时保留原笔记的后续编辑", async () => {
    const { session, source, edit } = await openTableNote();
    let resolveCopy!: (value: NoteDocument) => void;
    mocks.create.mockImplementationOnce(
      () => new Promise<NoteDocument>((resolve) => (resolveCopy = resolve)),
    );
    const copying = session.saveAsCopy();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ content: source }), null);
    edit();
    resolveCopy({ ...documentOf(source), relativePath: "Inbox/copy.md" });
    await expect(copying).resolves.toBeNull();
    expect(session.path).toBe("Inbox/a.md");
    expect(session.content).toBe(source.replace("原文", "本地待提交单元格"));
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("打开时载入未保存的恢复草稿", async () => {
    mocks.read.mockResolvedValue(documentOf("磁盘内容", "rev-disk"));
    mocks.recoveryGet.mockResolvedValue({
      relativePath: "Inbox/a.md",
      content: "恢复草稿内容",
      baseRevision: "rev-disk",
      savedAt: "2026-11-20T10:02:00+08:00",
    });
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    expect(store.recoveryDraft?.content).toBe("恢复草稿内容");
    expect(store.content).toBe("磁盘内容");
  });

  it("恢复草稿会通过保存链路写回笔记", async () => {
    mocks.read.mockResolvedValue(documentOf("磁盘内容", "rev-disk"));
    mocks.recoveryGet.mockResolvedValue({
      relativePath: "Inbox/a.md",
      content: "恢复草稿内容",
      baseRevision: "rev-disk",
      savedAt: "2026-11-20T10:02:00+08:00",
    });
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    await expect(store.restoreRecoveryDraft()).resolves.toBe(true);
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePath: "Inbox/a.md",
        content: "恢复草稿内容",
        expectedRevision: "rev-disk",
      }),
      null,
    );
    expect(store.recoveryDraft).toBeNull();
  });

  it("保留待处理草稿；继续编辑不允许用旧稿覆盖，也不会按路径清除", async () => {
    const draft = {
      relativePath: "Inbox/a.md",
      draftId: "d1",
      content: "唯一恢复稿",
      baseRevision: "r1",
      savedAt: "2026-12-27",
    };
    mocks.read.mockResolvedValue(documentOf("原文", "r1"));
    mocks.recoveryGet.mockResolvedValue(draft);
    store = useNoteSessionStore();
    await store.open(draft.relativePath);
    store.updateContent("继续写入");
    expect(await store.restoreRecoveryDraft()).toBe(false);
    await store.flushUntilClean();
    expect(store.content).toBe("继续写入");
    expect(store.recoveryDraft).toEqual(draft);
    expect(await store.restoreRecoveryDraft()).toBe(false);
    expect(mocks.recoveryRemove).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });

  it("磁盘已变更时拒绝直接恢复，保留原稿和旧草稿", async () => {
    mocks.read.mockResolvedValue(documentOf("新磁盘文本", "r2"));
    mocks.recoveryGet.mockResolvedValue({
      relativePath: "Inbox/a.md",
      content: "旧草稿",
      baseRevision: "r1",
      savedAt: "2026-12-27",
    });
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");
    expect(await store.restoreRecoveryDraft()).toBe(false);
    expect(store.content).toBe("新磁盘文本");
    expect(store.recoveryDraft?.content).toBe("旧草稿");
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("无改动的缺源标签允许退出，但刷盘不清除冲突或报告已保存", async () => {
    mocks.read.mockResolvedValue(documentOf("原文", "r1"));
    mocks.stat.mockRejectedValueOnce({ code: "NOTE_NOT_FOUND", message: "已移动" });
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");
    await store.pollExternal();
    expect(await store.flushUntilClean()).toBe(true);
    expect(store.saveState).toBe("conflict");
    expect(store.conflict?.reason).toBe("deleted");
    expect(mocks.write).not.toHaveBeenCalled();
    expect(await store.close()).toBe(true);
  });

  it("保存进行中再次刷盘不会使用过期版本号", async () => {
    // 回归：队列里的旧快照曾带着过期版本号写入，导致同一会话的连续保存
    // 被误判为“外部修改冲突”，退出协调因此被永久阻塞。
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    const writes: Array<{ content: string; expectedRevision: string }> = [];
    let release: () => void = () => undefined;
    mocks.write.mockImplementation(
      async ({ content, expectedRevision }: { content: string; expectedRevision: string }) => {
        writes.push({ content, expectedRevision });
        if (writes.length === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return documentOf(content, `rev-${content}`);
      },
    );

    store.updateContent("第一次");
    const first = store.flush();
    await Promise.resolve();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.expectedRevision).toBe("rev-start");

    // 第一次写入仍在进行时再次刷盘。
    const second = store.flush();
    release();
    await Promise.all([first, second]);

    expect(writes.length).toBeGreaterThanOrEqual(2);
    // 第二次写入必须使用第一次写入后的新版本号。
    expect(writes[1]?.expectedRevision).toBe("rev-第一次");
    expect(store.saveState).toBe("saved");
  });

  it("停止输入后自动保存", async () => {
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    store.updateContent("自动保存内容");
    expect(store.saveState).toBe("dirty");
    await new Promise((resolve) => window.setTimeout(resolve, 750));

    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({ content: "自动保存内容" }),
      null,
    );
    expect(store.saveState).toBe("saved");
  });

  /// F06：同一批次的多个文档各自保留未落盘缓冲区，界面可切回。
  it("批量打开的不同文档保留各自缓冲区", async () => {
    mocks.read.mockImplementation(async (relativePath: string) =>
      relativePath.endsWith("a.md")
        ? { ...documentOf("A 磁盘内容", "rev-a"), relativePath: "Inbox/a.md" }
        : { ...documentOf("B 磁盘内容", "rev-b"), relativePath: "Inbox/b.md" },
    );
    store = useNoteSessionStore();

    await store.open("Inbox/a.md", "ws-a");
    store.updateContent("A 未保存文本");
    await store.open("Inbox/b.md", "ws-b");
    expect(store.content).toBe("B 磁盘内容");
    store.updateContent("B 未保存文本");

    // 切回 A：必须恢复内存缓冲区，而不是重新读取磁盘覆盖未落盘文本。
    await store.open("Inbox/a.md", "ws-a");
    expect(store.content).toBe("A 未保存文本");
    expect(store.dirty).toBe(true);
    expect(store.workspaceId).toBe("ws-a");
    expect(mocks.read).toHaveBeenCalledTimes(2);

    await store.open("Inbox/b.md", "ws-b");
    expect(store.content).toBe("B 未保存文本");
    expect(store.workspaceId).toBe("ws-b");
    expect(store.openSessions.map((item) => item.key)).toEqual([
      "ws-a::inbox/a.md",
      "ws-b::inbox/b.md",
    ]);
  });

  /// F06：跨工作区同名文件是两个独立会话，缓冲区与写入归属不串。
  it("跨工作区同名文件保留各自缓冲区与归属", async () => {
    mocks.read.mockImplementation(async (_path: string, workspaceId: string | null) => ({
      ...documentOf(workspaceId === "ws-a" ? "A 库同名内容" : "B 库同名内容", `rev-${workspaceId}`),
      relativePath: "Inbox/同名.md",
    }));
    store = useNoteSessionStore();

    await store.open("Inbox/同名.md", "ws-a");
    store.updateContent("A 库未保存");
    await store.open("Inbox/同名.md", "ws-b");
    expect(store.content).toBe("B 库同名内容");
    store.updateContent("B 库未保存");

    await store.open("Inbox/同名.md", "ws-a");
    expect(store.content).toBe("A 库未保存");
    expect(store.workspaceId).toBe("ws-a");
    await store.open("Inbox/同名.md", "ws-b");
    expect(store.content).toBe("B 库未保存");
    expect(store.workspaceId).toBe("ws-b");
  });
});

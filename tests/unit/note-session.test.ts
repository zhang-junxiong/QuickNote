import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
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
  store?.reset();
  store = null;
});

describe("note-session 保存链路", () => {
  it("打开笔记后记录正文与 revision", async () => {
    mocks.read.mockResolvedValue(documentOf("hello", "rev-1"));
    store = useNoteSessionStore();

    await expect(store.open("Inbox/a.md")).resolves.toBe(true);
    expect(store.path).toBe("Inbox/a.md");
    expect(store.content).toBe("hello");
    expect(store.baseRevision).toBe("rev-1");
    expect(store.saveState).toBe("saved");
    expect(mocks.markOpened).toHaveBeenCalledWith("Inbox/a.md");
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
    expect(mocks.recoveryPut).toHaveBeenCalledWith("Inbox/a.md", "本地未保存内容", "rev-start");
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
    );
    expect(store.recoveryDraft).toBeNull();
  });

  it("停止输入后自动保存", async () => {
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    store = useNoteSessionStore();
    await store.open("Inbox/a.md");

    store.updateContent("自动保存内容");
    expect(store.saveState).toBe("dirty");
    await new Promise((resolve) => window.setTimeout(resolve, 750));

    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({ content: "自动保存内容" }));
    expect(store.saveState).toBe("saved");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { NoteDocument, SearchHit } from "@/types/api";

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
  workspaceList: vi.fn(),
  workspaceSwitch: vi.fn(),
  workspaceAddRoot: vi.fn(),
  workspaceStatus: vi.fn(),
  workspaceSetRoot: vi.fn(),
  noteList: vi.fn(),
  searchQuery: vi.fn(),
  quitReady: vi.fn(),
}));

const quitEvents = new Map<string, (event: { payload: number }) => void | Promise<void>>();

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (name: string, handler: (event: { payload: number }) => void | Promise<void>) => {
      quitEvents.set(name, handler);
      return () => quitEvents.delete(name);
    },
  }),
}));

vi.mock("@/services/system.service", () => ({
  systemService: { quitReady: mocks.quitReady },
}));

vi.mock("@/services/note.service", () => ({
  noteService: {
    read: mocks.read,
    write: mocks.write,
    markOpened: mocks.markOpened,
    create: mocks.create,
    stat: mocks.stat,
    list: mocks.noteList,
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

vi.mock("@/services/search.service", async (original) => ({
  ...(await original<typeof import("@/services/search.service")>()),
  searchService: { query: mocks.searchQuery, rebuildIndex: vi.fn() },
}));

vi.mock("@/services/workspace.service", () => ({
  workspaceService: {
    getStatus: mocks.workspaceStatus,
    list: mocks.workspaceList,
    switchTo: mocks.workspaceSwitch,
    addRoot: mocks.workspaceAddRoot,
    relocate: vi.fn(),
    remove: vi.fn(),
    deletePreview: vi.fn(),
    deletePermanently: vi.fn(),
    scan: vi.fn(),
    resolveFile: vi.fn(),
    inspectRoot: vi.fn(),
    selectRoot: vi.fn(),
    setRoot: mocks.workspaceSetRoot,
  },
}));

import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import { listenForWindowQuit, windowQuitGeneration } from "@/services/window-quit";

function documentOf(
  content: string,
  revision = `rev-${content}`,
  relativePath = "Inbox/a.md",
): NoteDocument {
  return {
    relativePath,
    content,
    revision,
    modifiedAt: "2026-11-22T10:00:00+08:00",
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.recoveryGet.mockResolvedValue(null);
  mocks.recoveryPut.mockResolvedValue(undefined);
  mocks.recoveryRemove.mockResolvedValue(undefined);
  mocks.recoveryList.mockResolvedValue([]);
  mocks.markOpened.mockResolvedValue(undefined);
  mocks.noteList.mockResolvedValue([]);
  mocks.searchQuery.mockResolvedValue([]);
  mocks.write.mockImplementation(async ({ content }: { content: string }) => documentOf(content));
  mocks.workspaceList.mockResolvedValue([]);
  mocks.workspaceStatus.mockResolvedValue({
    configured: true,
    root: "C:\\notes",
    exists: true,
    id: "ws-a",
    name: "A",
    state: "active",
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("工作区搜索选项与请求隔离", () => {
  it("第 51 条仅用于判断下一页，切换条件后迟到的分页不会追加到新结果", async () => {
    const w = useWorkspaceStore();
    await w.refreshStatus();
    const hits = Array.from({ length: 52 }, (_, i) => ({
      relativePath: i + ".md",
      title: "记录" + i,
      snippet: "old",
      modifiedAt: null,
      matchInTitle: false,
    }));
    mocks.searchQuery.mockResolvedValueOnce(hits.slice(0, 51));
    await w.runSearch("old");
    expect(w.searchHits).toHaveLength(50);
    expect(w.hasMore).toBe(true);
    let done!: (value: SearchHit[]) => void;
    mocks.searchQuery.mockReturnValueOnce(new Promise<SearchHit[]>((resolve) => (done = resolve)));
    const next = w.loadMoreHits();
    expect(mocks.searchQuery).toHaveBeenLastCalledWith(
      "old",
      null,
      51,
      "ws-a",
      expect.objectContaining({ offset: 50 }),
    );
    mocks.searchQuery.mockResolvedValueOnce([]);
    await w.runSearch("other");
    done(hits.slice(50));
    await next;
    expect(w.searchHits).toHaveLength(0);
    expect(w.hasMore).toBe(false);
    expect(w.morePending).toBe(false);
  });
  it("切换选项保留文件夹并抑制旧请求，默认标志可恢复", async () => {
    const workspace = useWorkspaceStore();
    await workspace.refreshStatus();
    workspace.selectFolder("团队/文档");
    let oldResponse!: (hits: SearchHit[]) => void;
    let newResponse!: (hits: SearchHit[]) => void;
    mocks.searchQuery
      .mockReturnValueOnce(new Promise<SearchHit[]>((resolve) => (oldResponse = resolve)))
      .mockReturnValueOnce(new Promise<SearchHit[]>((resolve) => (newResponse = resolve)));

    const initial = workspace.runSearch("  WiFi  ");
    const generation = workspace.searchGeneration;
    const filtered = workspace.toggleSearchOption("caseSensitive");
    expect(workspace.searchGeneration).toBeGreaterThan(generation);
    expect(mocks.searchQuery).toHaveBeenNthCalledWith(1, "WiFi", "团队/文档", 51, "ws-a", {
      caseSensitive: false,
      wholeWord: false,
      regexp: false,
    });
    expect(mocks.searchQuery).toHaveBeenNthCalledWith(2, "WiFi", "团队/文档", 51, "ws-a", {
      caseSensitive: true,
      wholeWord: false,
      regexp: false,
    });
    const hit = (relativePath: string): SearchHit => ({
      relativePath,
      title: relativePath,
      snippet: "WiFi",
      modifiedAt: null,
      matchInTitle: false,
    });
    oldResponse([hit("团队/文档/旧.md")]);
    await initial;
    expect(workspace.searchPending).toBe(true);
    expect(workspace.searchHits).toEqual([]);
    newResponse([hit("团队/文档/新.md")]);
    await filtered;
    expect(workspace.searchPending).toBe(false);
    expect(workspace.searchHits).toEqual([hit("团队/文档/新.md")]);

    await workspace.toggleSearchOption("caseSensitive");
    expect(workspace.searchOptions.caseSensitive).toBe(false);
    expect(workspace.selectedFolder).toBe("团队/文档");
  });

  it("按原样搜索正则中的空格，关闭正则后恢复字面搜索的首尾修剪", async () => {
    const workspace = useWorkspaceStore();
    await workspace.refreshStatus();
    await workspace.toggleSearchOption("regexp", "  Wi.Fi  ");
    expect(workspace.searchQuery).toBe("  Wi.Fi  ");
    expect(mocks.searchQuery).toHaveBeenLastCalledWith("  Wi.Fi  ", null, 51, "ws-a", {
      caseSensitive: false,
      wholeWord: false,
      regexp: true,
    });
    await workspace.toggleSearchOption("regexp");
    expect(workspace.searchQuery).toBe("Wi.Fi");
    expect(mocks.searchQuery).toHaveBeenLastCalledWith("Wi.Fi", null, 51, "ws-a", {
      caseSensitive: false,
      wholeWord: false,
      regexp: false,
    });
  });

  it("清除无效查询错误，并在文件夹离开后丢弃迟到失败", async () => {
    const workspace = useWorkspaceStore();
    await workspace.refreshStatus();
    workspace.selectFolder("先前目录");
    const invalid = { code: "INVALID_ARGUMENT", message: "正则表达式无效", retryable: false };
    mocks.searchQuery.mockRejectedValueOnce(invalid);
    await workspace.toggleSearchOption("regexp", "[");
    expect(workspace.searchError).toMatchObject(invalid);

    let finish!: (error: unknown) => void;
    mocks.searchQuery.mockReturnValueOnce(new Promise((_, reject) => (finish = reject)));
    const delayed = workspace.runSearch("后续");
    expect(workspace.searchError).toBeNull();
    workspace.selectFolder("新目录");
    finish(invalid);
    await delayed;
    expect(workspace.viewMode).toBe("folder");
    expect(workspace.searchQuery).toBe("");
    expect(workspace.searchPending).toBe(false);
    expect(workspace.searchError).toBeNull();
  });
});

describe("F04 会话与工作区隔离", () => {
  it("收窄同步范围时只关闭目标工作区内的范围外干净标签", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockImplementation(async (path: string) =>
      documentOf(`磁盘 ${path}`, undefined, path),
    );
    await session.open("Excluded/clean.md", "ws-a");
    await session.open("Excluded/dirty.md", "ws-a");
    session.updateContent("保留未保存内容");
    await session.open("Included/keep.md", "ws-a");
    await session.open("Excluded/clean.md", "ws-b");
    await session.open("Excluded/active.md", "ws-a");

    session.closeCleanTabsOutside("ws-a", (path) => path.startsWith("Included/"));

    expect(session.path).toBeNull();
    expect(session.openSessions.map((tab) => [tab.workspaceId, tab.path])).toEqual([
      ["ws-a", "Excluded/dirty.md"],
      ["ws-a", "Included/keep.md"],
      ["ws-b", "Excluded/clean.md"],
    ]);
    await session.open("Excluded/dirty.md", "ws-a");
    expect(session.content).toBe("保留未保存内容");
    session.reset();
  });

  it("同一相对路径但不同工作区不是同一个会话", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("A 内容", "rev-a"));
    await session.open("Inbox/a.md", "ws-a");
    expect(session.workspaceId).toBe("ws-a");
    expect(mocks.read).toHaveBeenCalledWith("Inbox/a.md", "ws-a");

    // 切到另一个工作区后，同路径必须重新读取，不得复用旧会话。
    mocks.read.mockResolvedValue(documentOf("B 内容", "rev-b"));
    await session.open("Inbox/a.md", "ws-b");
    expect(session.workspaceId).toBe("ws-b");
    expect(session.content).toBe("B 内容");
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(workspace.currentWorkspaceId).toBe("ws-a");
  });

  it("保存期间的新输入会继续落盘到原工作区", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    await session.open("Inbox/a.md", "ws-a");

    const pending: Array<{ content: string; workspace: unknown; resolve: () => void }> = [];
    mocks.write.mockImplementation(
      ({ content }: { content: string }, workspaceId: unknown) =>
        new Promise((resolve) => {
          pending.push({
            content,
            workspace: workspaceId,
            resolve: () => resolve(documentOf(content, `rev-${content}`)),
          });
        }),
    );

    session.updateContent("第一次");
    const flushing = session.flushUntilClean();
    await Promise.resolve();
    expect(pending).toHaveLength(1);

    // 保存进行中继续输入：切换前的刷盘循环必须把新内容也写入。
    session.updateContent("第二次");
    pending[0]?.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending).toHaveLength(2);
    expect(pending[1]?.content).toBe("第二次");
    // 两次保存都必须写回原工作区。
    expect(pending.every((item) => item.workspace === "ws-a")).toBe(true);
    pending[1]?.resolve();
    await flushing;
    expect(session.saveState).toBe("saved");
  });

  it("迟到的读取错误不会清空随后打开的笔记", async () => {
    const session = useNoteSessionStore();
    let rejectFirst!: (error: unknown) => void;
    mocks.read.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const first = session.open("Inbox/missing.md", "ws-a");
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalled());

    mocks.read.mockResolvedValue(documentOf("已切换到的新笔记", "rev-new", "Inbox/b.md"));
    expect(await session.open("Inbox/b.md", "ws-a")).toBe(true);
    rejectFirst({ code: "NOTE_NOT_FOUND", message: "旧目标已删除" });
    expect(await first).toBe(false);
    expect(session.path).toBe("Inbox/b.md");
    expect(session.content).toBe("已切换到的新笔记");
    expect(session.saveError).toBeNull();
  });

  it("迟到的恢复草稿响应不会进入已切换的会话", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    let releaseDraft: (value: unknown) => void = () => undefined;
    mocks.recoveryGet.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseDraft = resolve;
        }),
    );

    const opening = session.open("Inbox/a.md", "ws-a");
    // 让首次打开进入“等待恢复草稿”的状态，再切换会话。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.path).toBe("Inbox/a.md");
    // 在草稿返回前切换到另一个工作区。
    mocks.read.mockResolvedValue(documentOf("other", "rev-other", "Inbox/b.md"));
    mocks.recoveryGet.mockResolvedValue(null);
    const second = await session.open("Inbox/b.md", "ws-b");
    releaseDraft({ relativePath: "Inbox/a.md", content: "旧库草稿", baseRevision: "rev-start" });
    await opening;
    expect(second).toBe(true);

    expect(session.path).toBe("Inbox/b.md");
    expect(session.workspaceId).toBe("ws-b");
    expect(session.recoveryDraft).toBeNull();
  });

  it("切换失败时保留原会话与原工作区", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("A 内容", "rev-a"));
    await session.open("Inbox/a.md", "ws-a");
    mocks.workspaceSwitch.mockRejectedValue(new Error("切换失败"));

    const switched = await workspace.switchWorkspace("ws-b");
    expect(switched).toBe(false);
    // 会话仍在原库，不被清空。
    expect(session.path).toBe("Inbox/a.md");
    expect(session.workspaceId).toBe("ws-a");
    expect(session.content).toBe("A 内容");
  });

  it("注册新工作区会关闭原会话", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("A 内容", "rev-a"));
    await session.open("Inbox/a.md", "ws-a");
    mocks.workspaceAddRoot.mockResolvedValue({
      configured: true,
      root: "C:\\notes-b",
      exists: true,
      id: "ws-b",
      name: "B",
      state: "active",
    });

    const added = await workspace.addWorkspace("C:\\notes-b");
    expect(added).toBe(true);
    expect(session.path).toBeNull();
    expect(session.workspaceId).toBeNull();
  });

  /// F04 反例：第一次刷盘完成、切换 IPC 尚未返回时继续输入，文本必须写回原库。
  it("切换等待期间的新输入写回原工作区", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    await session.open("Inbox/a.md");

    const writes: Array<{ content: string; workspace: unknown }> = [];
    mocks.write.mockImplementation(
      async ({ content }: { content: string }, workspaceId: unknown) => {
        writes.push({ content, workspace: workspaceId });
        return documentOf(content, `rev-${content}`);
      },
    );
    let releaseSwitch: () => void = () => undefined;
    mocks.workspaceSwitch.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSwitch = () =>
            resolve({
              configured: true,
              root: "C:\\notes-b",
              exists: true,
              id: "ws-b",
              name: "B",
              state: "active",
            });
        }),
    );

    session.updateContent("第一次");
    const switching = workspace.switchWorkspace("ws-b");
    // 等待第一次刷盘完成并进入切换 IPC。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.workspaceSwitch).toHaveBeenCalled();

    // 切换命令尚未返回时继续输入新文本。
    session.updateContent("切换等待期间输入");
    releaseSwitch();
    const switched = await switching;
    expect(switched).toBe(true);

    // 新文本必须写回原工作区（或仍保留在原会话），不能因为 reset 丢失。
    expect(
      writes.some((item) => item.content === "切换等待期间输入" && item.workspace === "ws-a"),
    ).toBe(true);
    expect(session.path).toBeNull();
  });

  /// F04：设置页选目录必须走同一保存流程，不能绕过未保存内容。
  it("设置页确认目录前会保存当前会话", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    await session.open("Inbox/a.md");
    mocks.workspaceSetRoot.mockResolvedValue({
      configured: true,
      root: "C:\\notes-b",
      exists: true,
      id: "ws-b",
      name: "B",
      state: "active",
    });

    session.updateContent("设置页切换前的输入");
    workspace.pendingInspection = {
      path: "C:\\notes-b",
      name: "B",
      isEmpty: false,
      dirCount: 0,
      markdownCount: 0,
      otherCount: 0,
      truncated: false,
      warnings: [],
      sampleEntries: [],
    };
    const confirmed = await workspace.confirmPendingInspection();
    expect(confirmed).toBe(true);
    expect(mocks.workspaceSetRoot).toHaveBeenCalledWith("C:\\notes-b");
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({ content: "设置页切换前的输入" }),
      "ws-a",
    );
    // 保存成功后原会话关闭，不会把旧内容带到新根目录。
    expect(session.path).toBeNull();
  });

  /// F04：切换等待期间第二次刷盘失败时，原缓冲区仍可访问、错误保留，不能误报切换成功。
  it("第二次刷盘失败时保留原会话与错误提示", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    await session.open("Inbox/a.md");

    const writes: string[] = [];
    mocks.write.mockImplementation(async ({ content }: { content: string }) => {
      writes.push(content);
      if (writes.length === 1) return documentOf(content, `rev-${content}`);
      throw { code: "IO_ERROR", message: "磁盘写入失败", retryable: true };
    });
    let releaseSwitch: () => void = () => undefined;
    mocks.workspaceSwitch.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSwitch = () =>
            resolve({
              configured: true,
              root: "C:\\notes-b",
              exists: true,
              id: "ws-b",
              name: "B",
              state: "active",
            });
        }),
    );

    session.updateContent("切换前");
    const switching = workspace.switchWorkspace("ws-b");
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.updateContent("切换期间的新输入");
    releaseSwitch();
    const switched = await switching;

    expect(switched).toBe(false);
    expect(session.path).toBe("Inbox/a.md");
    expect(session.workspaceId).toBe("ws-a");
    expect(session.content).toBe("切换期间的新输入");
    expect(session.saveError?.code).toBe("IO_ERROR");
    expect(workspace.error?.code).toBe("UNSAVED_CHANGES");
  });

  /// F04：重定位后显式重开同一路径必须读取当前根；旧根脏缓冲区先保留为草稿。
  it("重定位后重开同一路径读取当前根并保留旧根脏缓冲区", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("旧根内容", "rev-old"));
    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("旧根未保存内容");

    // 模拟主窗口完成重定位并刷新状态：同一 UUID 指向新的根目录。
    mocks.workspaceStatus.mockResolvedValue({
      configured: true,
      root: "C:\\notes-new",
      exists: true,
      id: "ws-a",
      name: "A",
      state: "active",
    });
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("新根磁盘内容", "rev-new"));
    mocks.write.mockImplementation(async ({ content }: { content: string }) =>
      documentOf(content, `rev-${content}`),
    );

    const reopened = await session.open("Inbox/a.md", "ws-a");
    expect(reopened).toBe(true);
    expect(mocks.recoveryPut).toHaveBeenCalledWith(
      "Inbox/a.md",
      "旧根未保存内容",
      "rev-old",
      "ws-a",
      expect.any(String),
    );
    expect(mocks.read).toHaveBeenLastCalledWith("Inbox/a.md", "ws-a");
    expect(session.content).toBe("新根磁盘内容");
    expect(session.workspaceRoot).toBe("C:\\notes-new");

    // 新编辑必须按新根保存成功。
    session.updateContent("新根编辑");
    await expect(session.flush()).resolves.toBe(true);
    expect(mocks.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedWorkspaceRoot: "C:\\notes-new" }),
      "ws-a",
    );
  });

  /// F04：旧根干净缓存可直接失效，不产生恢复草稿。
  it("重定位后重开同一路径时干净缓存直接失效", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("旧根内容", "rev-old"));
    await session.open("Inbox/a.md", "ws-a");

    mocks.workspaceStatus.mockResolvedValue({
      configured: true,
      root: "C:\\notes-new",
      exists: true,
      id: "ws-a",
      name: "A",
      state: "active",
    });
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("新根磁盘内容", "rev-new"));

    expect(await session.open("Inbox/a.md", "ws-a")).toBe(true);
    expect(mocks.recoveryPut).not.toHaveBeenCalled();
    expect(session.content).toBe("新根磁盘内容");
    expect(session.workspaceRoot).toBe("C:\\notes-new");
  });

  /// F06：退出协调必须保存所有脏标签，而不只是当前文档。
  it("退出协调保存多个工作区的脏标签", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockImplementation(async (relativePath: string) =>
      documentOf(
        relativePath.endsWith("a.md") ? "A 磁盘" : "B 磁盘",
        `rev-${relativePath}`,
        relativePath,
      ),
    );
    mocks.write.mockImplementation(
      async ({ relativePath, content }: { relativePath: string; content: string }) =>
        documentOf(content, `rev-${content}`, relativePath),
    );

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("A 未保存");
    await session.open("Inbox/b.md", "ws-b");
    session.updateContent("B 未保存");

    const result = await session.prepareExit();
    expect(result.ok).toBe(true);
    expect(result.saved).toBe(2);
    expect(result.drafts).toBe(0);
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: "Inbox/a.md", content: "A 未保存" }),
      "ws-a",
    );
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: "Inbox/b.md", content: "B 未保存" }),
      "ws-b",
    );
    expect(session.openSessions.every((tab) => !tab.dirty)).toBe(true);
  });

  /// F06：后台标签保存失败时必须留下恢复草稿；草稿也失败才阻止退出。
  it("退出协调在后台标签保存失败时生成恢复草稿并阻止无草稿退出", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockImplementation(async (relativePath: string) =>
      documentOf("磁盘内容", `rev-${relativePath}`, relativePath),
    );
    mocks.write.mockImplementation(
      async ({ relativePath, content }: { relativePath: string; content: string }) => {
        if (relativePath === "Inbox/a.md") {
          throw { code: "IO_ERROR", message: "磁盘只读", retryable: true };
        }
        return documentOf(content, `rev-${content}`, relativePath);
      },
    );

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("A 未保存");
    await session.open("Inbox/b.md", "ws-b");
    session.updateContent("B 未保存");

    const result = await session.prepareExit();
    expect(result.ok).toBe(true);
    expect(result.drafts).toBe(1);
    expect(result.saved).toBe(1);
    expect(mocks.recoveryPut).toHaveBeenCalledWith(
      "Inbox/a.md",
      "A 未保存",
      "rev-Inbox/a.md",
      "ws-a",
      expect.any(String),
    );

    mocks.recoveryPut.mockRejectedValue({ code: "IO_ERROR", message: "草稿目录不可写" });
    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("A 仍未保存");
    await session.open("Inbox/b.md", "ws-b");
    session.updateContent("B 仍未保存");
    const blocked = await session.prepareExit();
    expect(blocked.ok).toBe(false);
    expect(blocked.failures.some((item) => item.path === "Inbox/a.md")).toBe(true);
    expect(session.openSessions.filter((tab) => tab.dirty).length).toBe(1);
  });

  /// F06：当前文档保存失败必须阻止退出，保留窗口供用户处理。
  it("退出协调在当前文档保存失败时阻止退出", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("磁盘内容", "rev-disk"));
    mocks.write.mockRejectedValue({ code: "IO_ERROR", message: "磁盘只读", retryable: true });

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("当前文档未保存");
    const result = await session.prepareExit();
    expect(result.ok).toBe(false);
    expect(result.drafts).toBe(1);
    expect(session.path).toBe("Inbox/a.md");
    expect(session.content).toBe("当前文档未保存");
  });

  /// F06：退出等待期间必须锁定编辑；结束后（包括被阻止）恢复可编辑。
  it("退出等待期间锁定当前标签输入并在结束后恢复编辑", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockImplementation(async (relativePath: string) =>
      documentOf("磁盘内容", `rev-${relativePath}`, relativePath),
    );
    let releaseA!: () => void;
    const aStarted = new Promise<void>((resolve) => {
      mocks.write.mockImplementation(
        ({ relativePath, content }: { relativePath: string; content: string }) => {
          if (relativePath === "Inbox/a.md") {
            resolve();
            return new Promise((finish) => {
              releaseA = () => finish(documentOf(content, `rev-${content}`, relativePath));
            });
          }
          return Promise.resolve(documentOf(content, `rev-${content}`, relativePath));
        },
      );
    });

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("A 未保存");
    await session.open("Inbox/b.md", "ws-b");
    expect(session.content).toBe("磁盘内容");

    const pending = session.prepareExit();
    await aStarted;
    expect(session.exitLocked).toBe(true);
    // 等待 A 保存期间对当前 B 的输入必须被拒绝，不能悄悄丢失。
    session.updateContent("退出等待期间输入");
    expect(session.content).toBe("磁盘内容");

    releaseA();
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(session.exitLocked).toBe(false);
    expect(mocks.write).not.toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: "Inbox/b.md" }),
      "ws-b",
    );

    // 退出结束后恢复编辑，后续保存链路仍正常。
    session.updateContent("退出结束后的输入");
    expect(session.content).toBe("退出结束后的输入");
    expect(session.dirty).toBe(true);
  });

  it("本窗口回报完成后仍锁定，直到主进程取消同一代退出", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("磁盘内容"));
    await session.open("Inbox/a.md", "ws-a");
    const stop = await listenForWindowQuit(() => session.prepareExit());
    const request = quitEvents.get("quicknote-request-quit")!;
    const cancel = quitEvents.get("quicknote-quit-cancelled")!;
    try {
      await request({ payload: 7 });
      expect(mocks.quitReady).toHaveBeenCalledWith(7, true, undefined);
      expect(session.exitLocked).toBe(true);
      // 本窗口已保存，另一个窗口仍在等待，输入不得进入缓冲区。
      session.updateContent("等待其他窗口时的输入");
      expect(session.content).toBe("磁盘内容");
      expect(await session.open("Inbox/b.md", "ws-a")).toBe(false);
      cancel({ payload: 6 });
      expect(session.exitLocked).toBe(true);
      cancel({ payload: 7 });
      expect(session.exitLocked).toBe(false);
      session.updateContent("取消退出后继续输入");
      expect(session.content).toBe("取消退出后继续输入");
      await session.flush();
    } finally {
      cancel({ payload: 7 });
      stop();
    }
  });

  it("取消后迟到的本地保存失败不会重新锁定或回报", async () => {
    let rejectSave!: (error: Error) => void;
    const stop = await listenForWindowQuit(
      () => new Promise((_resolve, reject) => (rejectSave = reject)),
    );
    const request = quitEvents.get("quicknote-request-quit")!;
    const cancel = quitEvents.get("quicknote-quit-cancelled")!;
    try {
      const waiting = request({ payload: 8 });
      expect(windowQuitGeneration.value).toBe(8);
      cancel({ payload: 8 });
      rejectSave(new Error("保存超时"));
      await waiting;
      expect(windowQuitGeneration.value).toBeNull();
      expect(mocks.quitReady).not.toHaveBeenCalled();
    } finally {
      cancel({ payload: 8 });
      stop();
    }
  });

  /// F06：退出被阻止时锁也必须释放，用户可继续处理当前文档。
  it("退出被阻止后释放编辑锁并保留当前会话", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("磁盘内容", "rev-disk"));
    mocks.write.mockRejectedValue({ code: "IO_ERROR", message: "磁盘只读", retryable: true });
    mocks.recoveryPut.mockRejectedValue({ code: "IO_ERROR", message: "草稿不可写" });

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("当前未保存");
    const result = await session.prepareExit();
    expect(result.ok).toBe(false);
    expect(session.exitLocked).toBe(false);
    expect(session.content).toBe("当前未保存");
    session.updateContent("阻止后继续编辑");
    expect(session.content).toBe("阻止后继续编辑");
  });

  /// F06：退出后重新打开文档时能看到已保留的恢复草稿。
  it("退出后重新打开可恢复草稿", async () => {
    const session = useNoteSessionStore();
    mocks.read.mockImplementation(async (relativePath: string) =>
      documentOf("磁盘内容", `rev-disk-${relativePath}`, relativePath),
    );
    mocks.write.mockImplementation(
      async ({ relativePath, content }: { relativePath: string; content: string }) => {
        if (relativePath === "Inbox/a.md") {
          throw { code: "IO_ERROR", message: "磁盘只读", retryable: true };
        }
        return documentOf(content, `rev-${content}`, relativePath);
      },
    );
    mocks.recoveryGet.mockResolvedValue({
      relativePath: "Inbox/a.md",
      content: "退出前未保存",
      baseRevision: "rev-disk-Inbox/a.md",
      savedAt: "2026-11-22T10:00:00+08:00",
    });

    await session.open("Inbox/a.md", "ws-a");
    session.updateContent("退出前未保存");
    await session.open("Inbox/b.md", "ws-b");
    session.updateContent("B 已保存");
    const exit = await session.prepareExit();
    expect(exit.ok).toBe(true);
    expect(exit.drafts).toBe(1);

    // 模拟应用重启：新 Store 没有内存缓冲区，只能从磁盘与恢复草稿恢复。
    setActivePinia(createPinia());
    const restarted = useNoteSessionStore();
    mocks.read.mockResolvedValue(documentOf("磁盘内容", "rev-disk"));
    await restarted.open("Inbox/a.md", "ws-a");
    expect(restarted.recoveryDraft?.content).toBe("退出前未保存");
  });

  /// F04：工作区重定位后，同一 UUID 指向新目录；旧会话排队中的写入必须停止。
  it("重定位后的排队写入不会命中新根目录", async () => {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    await workspace.refreshStatus();
    mocks.read.mockResolvedValue(documentOf("start", "rev-start"));
    await session.open("Inbox/a.md");

    const writes: string[] = [];
    let releaseFirst: () => void = () => undefined;
    mocks.write.mockImplementation(
      ({ content }: { content: string }) =>
        new Promise((resolve) => {
          writes.push(content);
          if (writes.length === 1) {
            releaseFirst = () => resolve(documentOf(content, `rev-${content}`));
          } else {
            resolve(documentOf(content, `rev-${content}`));
          }
        }),
    );

    session.updateContent("第一次");
    const first = session.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toEqual(["第一次"]);

    // 第一次写入仍在进行时排队第二次写入，然后模拟重定位到新根目录。
    session.updateContent("重定位后的迟到输入");
    const second = session.flush();
    mocks.workspaceStatus.mockResolvedValue({
      configured: true,
      root: "C:\\notes-new",
      exists: true,
      id: "ws-a",
      name: "A",
      state: "active",
    });
    await workspace.refreshStatus();

    releaseFirst();
    await Promise.all([first, second]);
    // 第二次写入在真正发往 Rust 之前被根目录守卫拦截。
    expect(writes).toEqual(["第一次"]);
    expect(session.content).toBe("重定位后的迟到输入");
    expect(session.path).toBe("Inbox/a.md");
    expect(session.saveState).toBe("error");
  });
});

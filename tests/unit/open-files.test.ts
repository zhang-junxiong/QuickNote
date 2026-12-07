import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { reactive, ref } from "vue";
import type { NoteNavigationLocation } from "@/features/editor/note-navigation";
import {
  registerWikiWorkGuard,
  wikiBusyMessage,
  wikiUnsavedMessage,
} from "@/features/wiki/wiki-editor-guard";

const mocks = vi.hoisted(() => ({
  takePending: vi.fn(),
  takeNoteLinks: vi.fn(),
  externalOpen: vi.fn(),
  showMainWindow: vi.fn(),
  resolveFile: vi.fn(),
  sessionOpen: vi.fn(),
  flushUntilClean: vi.fn(),
  peekReadingPoint: vi.fn(),
  forgetReadingPoint: vi.fn(),
  switchWorkspace: vi.fn(),
  selectNote: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  routerPush: vi.fn(),
  currentRoute: { path: "/settings", query: {} },
}));

const workspaceState = reactive({
  currentWorkspaceId: "ws-a",
  root: "C:/A",
  selectedPath: null as string | null,
});
const sessionState = reactive({
  path: null as string | null,
  workspaceId: "ws-a",
  workspaceRoot: "C:/A",
  editorDocumentKey: "",
  loading: false,
  exitLocked: false,
});

vi.mock("@/app/router", () => ({
  router: {
    currentRoute: { value: mocks.currentRoute },
    push: mocks.routerPush,
  },
}));

vi.mock("@/services/open-files.service", () => ({
  externalService: {
    takePending: mocks.takePending,
    takeNoteLinks: mocks.takeNoteLinks,
    open: mocks.externalOpen,
  },
}));

vi.mock("@/services/system.service", () => ({
  systemService: { showMainWindow: mocks.showMainWindow },
}));

vi.mock("@/services/workspace.service", () => ({
  workspaceService: {
    resolveFile: mocks.resolveFile,
  },
}));

vi.mock("@/stores/note-session", () => ({
  useNoteSessionStore: () =>
    Object.assign(sessionState, {
      open: mocks.sessionOpen,
      flushUntilClean: mocks.flushUntilClean,
      peekReadingPoint: mocks.peekReadingPoint,
      forgetReadingPoint: mocks.forgetReadingPoint,
    }),
}));

vi.mock("@/stores/workspace", () => ({
  useWorkspaceStore: () =>
    Object.assign(workspaceState, {
      switchWorkspace: mocks.switchWorkspace,
      selectNote: mocks.selectNote,
    }),
}));

vi.mock("@/stores/toast", () => ({
  useToastStore: () => ({
    error: mocks.toastError,
    info: mocks.toastInfo,
    success: mocks.toastSuccess,
  }),
}));

import { useOpenFilesStore } from "@/stores/open-files";

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.takePending.mockResolvedValue([]);
  mocks.showMainWindow.mockResolvedValue(undefined);
  mocks.takeNoteLinks.mockResolvedValue([]);
  mocks.peekReadingPoint.mockReturnValue(undefined);
  mocks.externalOpen.mockResolvedValue({ id: "ext-1", path: "x", name: "x", reused: false });
  Object.assign(workspaceState, { currentWorkspaceId: "ws-a", root: "C:/A", selectedPath: null });
  Object.assign(sessionState, {
    path: null,
    workspaceId: "ws-a",
    workspaceRoot: "C:/A",
    editorDocumentKey: "",
  });
  mocks.sessionOpen.mockImplementation(
    async (path: string, id = workspaceState.currentWorkspaceId) => {
      Object.assign(sessionState, {
        path,
        workspaceId: id,
        workspaceRoot: workspaceState.root,
        editorDocumentKey: JSON.stringify([id, workspaceState.root, path]),
      });
      return true;
    },
  );
  mocks.flushUntilClean.mockResolvedValue(true);
  mocks.switchWorkspace.mockImplementation(async (id: string) => {
    workspaceState.currentWorkspaceId = id;
    workspaceState.root = id === "ws-b" ? "C:/B" : "C:/A";
    return true;
  });
  mocks.selectNote.mockImplementation((path: string) => {
    workspaceState.selectedPath = path;
  });
  mocks.routerPush.mockResolvedValue(undefined);
  mocks.currentRoute.path = "/settings";
  mocks.currentRoute.query = {};
});

describe("F06 打开队列", () => {
  it("并发触发时只允许一条消费链，文件按顺序打开", async () => {
    const store = useOpenFilesStore();
    let releaseFirst: (value: unknown) => void = () => undefined;
    let firstStarted = false;

    mocks.takePending.mockResolvedValueOnce(["C:\\notes\\a.md", "C:\\notes\\b.md"]);
    mocks.resolveFile.mockImplementation((path: string) => {
      if (path.endsWith("a.md")) {
        firstStarted = true;
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve({
        kind: "workspace",
        workspaceId: "ws-a",
        relativePath: "b.md",
      });
    });

    const draining = store.drain();
    await vi.waitFor(() => expect(firstStarted).toBe(true));

    // 第二次触发必须排队，不能并发消费。
    await store.drain();
    expect(mocks.resolveFile).toHaveBeenCalledTimes(1);

    releaseFirst({ kind: "workspace", workspaceId: "ws-a", relativePath: "a.md" });
    await draining;
    // 队列消费完后，第二次触发不再重复消费同一批文件。
    expect(mocks.resolveFile).toHaveBeenCalledTimes(2);
    expect(mocks.sessionOpen).toHaveBeenCalledTimes(2);
  });

  it("工作区文件切换到所属工作区后打开", async () => {
    const store = useOpenFilesStore();
    mocks.takePending.mockResolvedValueOnce(["C:\\notes\\x.md"]);
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      workspaceId: "ws-b",
      relativePath: "Inbox/x.md",
    });

    await store.drain();

    expect(mocks.switchWorkspace).toHaveBeenCalledWith("ws-b");
    expect(mocks.showMainWindow).toHaveBeenCalledTimes(1);
    expect(mocks.sessionOpen).toHaveBeenCalledWith("Inbox/x.md");
    expect(mocks.selectNote).toHaveBeenCalledWith("Inbox/x.md");
    // 打开后必须自动呈现笔记页，而不是停留在设置/同步页。
    expect(mocks.routerPush).toHaveBeenCalledWith("/");
  });

  it("批量打开时逐条保留文档会话并自动呈现笔记页", async () => {
    const store = useOpenFilesStore();
    mocks.takePending.mockResolvedValueOnce(["C:\\notes\\a.md", "C:\\notes\\b.md"]);
    mocks.resolveFile.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith("a.md")
          ? {
              kind: "workspace",
              workspaceId: "ws-a",
              relativePath: "Inbox/a.md",
              absolutePath: path,
            }
          : {
              kind: "workspace",
              workspaceId: "ws-b",
              relativePath: "Inbox/b.md",
              absolutePath: path,
            },
      ),
    );

    await store.drain();

    expect(store.openedDocuments).toEqual([
      {
        kind: "workspace",
        workspaceId: "ws-a",
        relativePath: "Inbox/a.md",
        externalId: null,
        absolutePath: "C:\\notes\\a.md",
      },
      {
        kind: "workspace",
        workspaceId: "ws-b",
        relativePath: "Inbox/b.md",
        externalId: null,
        absolutePath: "C:\\notes\\b.md",
      },
    ]);
    // 每个请求都按自己的归属打开，后一个不会把前一个的归属写丢。
    expect(mocks.sessionOpen).toHaveBeenNthCalledWith(1, "Inbox/a.md");
    expect(mocks.sessionOpen).toHaveBeenNthCalledWith(2, "Inbox/b.md");
    expect(mocks.switchWorkspace).toHaveBeenCalledWith("ws-b");
    expect(mocks.routerPush).toHaveBeenCalledTimes(2);
  });

  it("工作区外文件仅打开独立窗口，保留主窗口的页面和可见状态", async () => {
    const store = useOpenFilesStore();
    mocks.takePending.mockResolvedValueOnce(["C:\\outside\\note.md"]);
    mocks.resolveFile.mockResolvedValue({ kind: "external" });

    await store.drain();

    expect(mocks.externalOpen).toHaveBeenCalledWith("C:\\outside\\note.md");
    expect(mocks.showMainWindow).not.toHaveBeenCalled();
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(mocks.sessionOpen).not.toHaveBeenCalled();
  });

  it("重复激活外部文件不会唤醒主窗口，随后仍可打开工作区笔记", async () => {
    const store = useOpenFilesStore();
    const path = "C:/outside/资料.markdown";
    mocks.takePending.mockResolvedValueOnce([path]).mockResolvedValueOnce([path]);
    mocks.resolveFile.mockResolvedValue({ kind: "external" });
    await store.drain();
    await store.drain();
    expect(mocks.externalOpen).toHaveBeenCalledTimes(2);
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(mocks.showMainWindow).not.toHaveBeenCalled();

    mocks.takePending.mockResolvedValueOnce(["C:/A/笔记.md"]);
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      workspaceId: "ws-a",
      relativePath: "笔记.md",
    });
    await store.drain();
    expect(mocks.showMainWindow).toHaveBeenCalledTimes(1);
    expect(mocks.sessionOpen).toHaveBeenCalledWith("笔记.md");
  });

  it("创建独立窗口失败时显示主窗口和错误提示", async () => {
    const store = useOpenFilesStore();
    mocks.takePending.mockResolvedValueOnce(["C:/outside/文档.md"]);
    mocks.resolveFile.mockResolvedValue({ kind: "external" });
    mocks.externalOpen.mockRejectedValueOnce(new Error("文档窗口创建失败"));
    await store.drain();
    expect(mocks.showMainWindow).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith("无法打开文件：文档窗口创建失败");
    expect(store.openedDocuments).toEqual([]);
  });

  it("外部链接切到目标工作区后只允许对应的编辑器消费一次锚点", async () => {
    const store = useOpenFilesStore();
    const path = "C:/B/Inbox/目标.md";
    const relativePath = "Inbox/目标.md";
    const origin = { id: "external-id", point: "origin-point" };
    mocks.takeNoteLinks.mockResolvedValueOnce([
      { kind: "link", path, workspaceId: "ws-b", fragment: "%E6%A0%87%E9%A2%98", origin },
    ]);
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      workspaceId: "ws-b",
      relativePath,
      absolutePath: path,
    });

    await store.drain();

    expect(mocks.switchWorkspace).toHaveBeenCalledExactlyOnceWith("ws-b");
    expect(mocks.sessionOpen).toHaveBeenCalledExactlyOnceWith(relativePath, "ws-b");
    expect(mocks.routerPush).toHaveBeenCalledExactlyOnceWith("/");
    expect(store.pendingNoteAnchor).toMatchObject({
      documentKey: sessionState.editorDocumentKey,
      workspaceId: "ws-b",
      relativePath,
      fragment: "%E6%A0%87%E9%A2%98",
      origin,
    });
    const anchor = store.pendingNoteAnchor!;
    expect(store.consumeNoteAnchor({ ...anchor, workspaceId: "ws-a" })).toBe(false);
    expect(store.consumeNoteAnchor(anchor)).toBe(true);
    expect(store.consumeNoteAnchor(anchor)).toBe(false);
  });

  it("显式空锚点跳到开头，普通激活不改变位置，过期锚点不会留给其他标签", async () => {
    const store = useOpenFilesStore();
    const path = "C:/A/Inbox/目标.md";
    const relativePath = "Inbox/目标.md";
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      workspaceId: "ws-a",
      relativePath,
      absolutePath: path,
    });
    mocks.takeNoteLinks.mockResolvedValueOnce([
      { kind: "link", path, workspaceId: "ws-a", fragment: null, origin: null },
    ]);
    await store.drain();
    expect(store.pendingNoteAnchor?.fragment).toBeNull();
    expect(store.consumeNoteAnchor(store.pendingNoteAnchor!)).toBe(true);

    mocks.takeNoteLinks.mockResolvedValueOnce([
      { kind: "link", path, workspaceId: "ws-a", fragment: "", origin: null },
    ]);
    await store.drain();
    const anchor = store.pendingNoteAnchor!;
    expect(anchor.fragment).toBe("");
    await mocks.sessionOpen("另一个标签.md", "ws-a");
    await vi.waitFor(() => expect(store.pendingNoteAnchor).toBeNull());
    expect(store.consumeNoteAnchor(anchor)).toBe(false);
  });

  it("工作区链接在切换期间移出原来的库时不降级为外部打开", async () => {
    const store = useOpenFilesStore();
    const path = "C:/B/Inbox/目标.md";
    mocks.takeNoteLinks.mockResolvedValueOnce([
      { kind: "link", path, workspaceId: "ws-b", fragment: null, origin: null },
    ]);
    mocks.resolveFile
      .mockResolvedValueOnce({
        kind: "workspace",
        workspaceId: "ws-b",
        relativePath: "Inbox/目标.md",
      })
      .mockResolvedValueOnce({ kind: "external" });
    await store.drain();
    expect(mocks.switchWorkspace).toHaveBeenCalledExactlyOnceWith("ws-b");
    expect(mocks.sessionOpen).not.toHaveBeenCalled();
    expect(mocks.externalOpen).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "链接笔记的位置已变化，请重新打开链接",
    );
    expect(store.pendingNoteAnchor).toBeNull();
  });

  it("工作区恢复等当前编辑弹窗关闭，过期交接不会进入后来切换的标签", async () => {
    const store = useOpenFilesStore();
    const location: NoteNavigationLocation = {
      workspaceId: "ws-a",
      workspaceRoot: "C:/A",
      path: "Inbox/阅读.md",
      position: {} as NoteNavigationLocation["position"],
    };
    const request = {
      kind: "restore",
      point: "checkpoint",
      direction: "forward",
      origin: { id: "external-id", point: "reciprocal-point" },
    };
    const path = "C:/A/Inbox/阅读.md";
    mocks.peekReadingPoint.mockReturnValue(location);
    mocks.takeNoteLinks.mockResolvedValueOnce([request]);
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      absolutePath: path,
      relativePath: location.path,
      workspaceId: "ws-a",
    });

    store.readingEditorBlocked = true;
    await store.drain();
    expect(mocks.resolveFile).not.toHaveBeenCalled();
    store.readingEditorBlocked = false;
    await vi.waitFor(() => expect(store.pendingNoteAnchor?.restore?.request).toBe(request));
    const anchor = store.pendingNoteAnchor!;
    expect(mocks.resolveFile).toHaveBeenCalledExactlyOnceWith(path);
    expect(anchor.documentKey).toBe(sessionState.editorDocumentKey);
    expect(anchor.restore?.location).toBe(location);
    expect(mocks.forgetReadingPoint).not.toHaveBeenCalled();

    await mocks.sessionOpen("另一个标签.md", "ws-a");
    await vi.waitFor(() => expect(store.pendingNoteAnchor).toBeNull());
    expect(store.consumeNoteAnchor(anchor)).toBe(false);
    expect(mocks.forgetReadingPoint).toHaveBeenCalledExactlyOnceWith("checkpoint");
  });

  it("拒绝接管同路径的新工作区以及无效的恢复令牌", async () => {
    const store = useOpenFilesStore();
    const path = "C:/A/Inbox/阅读.md";
    const origin = { id: "external-id", point: "origin-point" };
    mocks.takeNoteLinks.mockResolvedValueOnce([
      { kind: "link", path, workspaceId: "removed-workspace", fragment: null, origin },
      { kind: "restore", point: "expired", direction: "forward", origin },
    ]);
    mocks.resolveFile.mockResolvedValue({
      kind: "workspace",
      absolutePath: path,
      relativePath: "Inbox/阅读.md",
      workspaceId: "ws-a",
    });

    await store.drain();

    expect(mocks.resolveFile).toHaveBeenCalledExactlyOnceWith(path);
    expect(mocks.sessionOpen).not.toHaveBeenCalled();
    expect(mocks.externalOpen).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith("链接笔记已移动或不在已注册工作区");
    expect(mocks.toastInfo).toHaveBeenCalledWith("原阅读位置已过期，请重新打开链接");
  });

  it("打开失败时提示用户且不中断后续文件", async () => {
    const store = useOpenFilesStore();
    mocks.takePending.mockResolvedValueOnce(["C:\\bad.md", "C:\\good.md"]);
    mocks.resolveFile.mockImplementation((path: string) => {
      if (path.includes("bad")) return Promise.reject(new Error("文件不存在"));
      return Promise.resolve({ kind: "external" });
    });

    await store.drain();

    expect(mocks.toastError).toHaveBeenCalled();
    expect(mocks.externalOpen).toHaveBeenCalledWith("C:\\good.md");
  });

  it("同一批同名 Wiki 文件按 Workspace 逐条呈现，加载期间保留后续请求", async () => {
    const store = useOpenFilesStore();
    const busy = ref(false);
    const unregister = registerWikiWorkGuard(() => (busy.value ? wikiBusyMessage : undefined));
    try {
      const relativePath = "资料/.quicknote-wiki/INDEX.md";
      const paths = [`C:/A/${relativePath}`, `C:/B/${relativePath}`, "C:/gone.md"];
      mocks.takePending.mockResolvedValueOnce(paths);
      mocks.resolveFile.mockImplementation(async (path: string) => {
        if (path === paths[2]) throw new Error("文件不存在");
        return {
          kind: "workspace",
          workspaceId: path === paths[0] ? "ws-a" : "ws-b",
          relativePath,
          absolutePath: path,
        };
      });
      mocks.routerPush.mockImplementationOnce(async () => {
        busy.value = true;
      });

      await store.drain();
      expect(store.openedCount).toBe(1);
      expect(mocks.resolveFile).toHaveBeenCalledTimes(1);
      expect(mocks.routerPush).toHaveBeenCalledWith({
        path: "/wiki",
        query: { workspaceId: "ws-a", sourceRoot: "资料", document: "INDEX.md" },
      });

      busy.value = false;
      await vi.waitFor(() => expect(store.openedCount).toBe(3));
      expect(mocks.routerPush).toHaveBeenNthCalledWith(2, {
        path: "/wiki",
        query: { workspaceId: "ws-b", sourceRoot: "资料", document: "INDEX.md" },
      });
      expect(store.openedDocuments.map((item) => item.workspaceId)).toEqual(["ws-a", "ws-b"]);
      expect(mocks.resolveFile.mock.calls.flat()).toEqual(paths);
      expect(mocks.toastError).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it("解析期间开始编辑 Wiki 会延迟导航，恢复干净后重新打开相同地址", async () => {
    const store = useOpenFilesStore();
    const dirty = ref(false);
    const unregister = registerWikiWorkGuard(() => (dirty.value ? wikiUnsavedMessage : undefined));
    try {
      const path = "C:/A/.quicknote-wiki/INDEX.md";
      const query = { workspaceId: "ws-a", sourceRoot: "", document: "INDEX.md" };
      const resolution = {
        kind: "workspace",
        workspaceId: "ws-a",
        relativePath: ".quicknote-wiki/INDEX.md",
        absolutePath: path,
      };
      mocks.currentRoute.path = "/wiki";
      mocks.currentRoute.query = query;
      mocks.takePending.mockResolvedValueOnce([path]);
      mocks.resolveFile.mockResolvedValue(resolution).mockImplementationOnce(async () => {
        dirty.value = true;
        return resolution;
      });

      await store.drain();
      expect(store.openedCount).toBe(0);
      expect(mocks.routerPush).not.toHaveBeenCalled();

      dirty.value = false;
      await vi.waitFor(() => expect(store.openedCount).toBe(1));
      expect(mocks.routerPush).toHaveBeenCalledExactlyOnceWith({
        path: "/wiki",
        query,
        force: true,
        replace: true,
      });
      expect(store.openedDocuments.map((item) => item.absolutePath)).toEqual([path]);
    } finally {
      unregister();
    }
  });
});

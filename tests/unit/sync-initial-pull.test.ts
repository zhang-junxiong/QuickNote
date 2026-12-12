import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import SyncCenter from "@/features/sync/SyncCenter.vue";
import type { SyncFolderScope, SyncPreview, SyncStatus } from "@/types/api";

const workspace = vi.hoisted(() => ({
  currentWorkspaceId: "workspace-a",
  configured: true,
  root: "C:/notes",
  refreshStatus: vi.fn().mockResolvedValue(undefined),
  refreshScan: vi.fn().mockResolvedValue(undefined),
  refreshAll: vi.fn().mockResolvedValue(undefined),
}));
const noteSession = vi.hoisted(() => ({
  flush: vi.fn().mockResolvedValue(true),
  closeCleanTabsOutside: vi.fn(),
  openSessions: [] as { workspaceId: string; path: string; dirty: boolean }[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/stores/workspace", () => ({ useWorkspaceStore: () => workspace }));
vi.mock("@/stores/note-session", () => ({
  useNoteSessionStore: () => noteSession,
}));

const status: SyncStatus = {
  syncMode: "enabled",
  configured: true,
  remoteUrl: "https://gitee.com/demo/notes.git",
  branch: "main",
  deviceName: "test",
  tokenConfigured: true,
  isRepo: false,
  currentBranch: null,
  lastSyncAt: null,
  cloudProvider: null,
  cloudAccountLogin: null,
  cloudRepository: null,
  bindingMode: null,
};

const initialPreview: SyncPreview = {
  revision: "reviewed-remote-revision",
  configured: true,
  remoteUrl: status.remoteUrl,
  branch: status.branch,
  deviceName: status.deviceName,
  repoInitialized: false,
  requiresInit: true,
  remoteEmpty: false,
  localChanges: [],
  remoteChanges: [
    {
      path: "Inbox/对端笔记.md",
      kind: "added",
      direction: "remote-to-local",
      isBinary: false,
      oldPath: null,
    },
  ],
  conflicts: [],
  blockedFiles: [],
  ahead: 0,
  behind: 0,
  canAutoSync: true,
  warnings: [],
  lastSyncAt: null,
  initialPull: true,
};

function button(text: string) {
  const item = [...document.querySelectorAll("button")].find(
    (entry) => entry.textContent?.trim() === text,
  );
  if (!item) throw new Error("未找到按钮 " + text);
  return item;
}

describe("首次同步预览和确认", () => {
  let app: App;
  let preview: SyncPreview;
  let executionFailure: { code: string; message: string; details: string } | null;
  let scope: SyncFolderScope;
  let previewError = false;

  beforeEach(async () => {
    executionFailure = null;
    previewError = false;
    scope = null;
    noteSession.openSessions = [];
    noteSession.closeCleanTabsOutside.mockClear();
    noteSession.flush.mockResolvedValue(true);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      switch (command) {
        case "config_get":
          return {};
        case "sync_get_status":
          return status;
        case "cloud_get_binding":
          return null;
        case "sync_get_history":
          return [];
        case "sync_get_scope":
          return scope;
        case "sync_set_scope":
          scope = (args as { folders: SyncFolderScope }).folders;
          return scope;
        case "system_flush_quick_window":
          return true;
        case "sync_preview":
          if (previewError) throw new Error("offline");
          return preview;
        case "sync_execute":
          if (executionFailure) throw executionFailure;
          return { message: "首次拉取完成" };
        default:
          throw new Error("非预期的命令 " + command);
      }
    });
    const host = document.createElement("div");
    document.body.append(host);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: SyncCenter },
        { path: "/sync", component: SyncCenter },
      ],
    });
    await router.push("/sync");
    app = createApp(SyncCenter, { embedded: true });
    app.use(createPinia()).use(router).mount(host);
  });

  afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  it("等待保存期间锁住预览和确认入口，旧结果不会被误认为新一轮成功", async () => {
    preview = initialPreview;
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    button("同步预览").click();
    await vi.waitFor(() => expect(button("首次拉取").disabled).toBe(false));
    button("首次拉取").click();
    await nextTick();
    let release!: (ready: boolean) => void;
    noteSession.flush.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    button("确认拉取").click();
    await nextTick();
    expect(button("同步预览").disabled).toBe(true);
    expect(document.querySelector(".sync-result")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("sync_execute", expect.anything());
    release(true);
    await vi.waitFor(() => expect(document.querySelector(".sync-result")).not.toBeNull());
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    noteSession.flush.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    button("同步预览").click();
    await nextTick();
    expect(document.querySelector(".sync-result")).toBeNull();
    expect(button("预览中…").disabled).toBe(true);
    release(true);
    await vi.waitFor(() => expect(button("首次拉取").disabled).toBe(false));
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "sync_execute")).toHaveLength(1);
  });

  it("未检查和断网不能显示为零项变更，只有成功预览才展示数字", async () => {
    const counts = () =>
      [...document.querySelectorAll(".sync-counts strong")].map((el) => el.textContent?.trim());
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    expect(counts()).toEqual(["未检查", "未检查", "未检查"]);
    expect(invoke).not.toHaveBeenCalledWith("sync_preview", expect.anything());
    previewError = true;
    button("同步预览").click();
    await vi.waitFor(() => expect(counts()).toEqual(["检查失败", "检查失败", "检查失败"]));
    previewError = false;
    preview = initialPreview;
    button("同步预览").click();
    await vi.waitFor(() => expect(counts()).toEqual(["0", "1", "0"]));
    expect(invoke).not.toHaveBeenCalledWith("sync_execute", expect.anything());
  });
  it("显示待获取的文件，取消不写入，确认后提交所审阅的版本", async () => {
    preview = initialPreview;
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    button("同步预览").click();
    await vi.waitFor(() => expect(button("首次拉取").disabled).toBe(false));
    expect(document.querySelector(".sync-preview")?.textContent).toContain("Inbox/对端笔记.md");
    button("首次拉取").click();
    await nextTick();
    expect(document.querySelector(".sync-confirm-bar")?.textContent).toContain("下载到当前工作区");
    expect(document.querySelector(".sync-confirm-bar")?.textContent).not.toContain("推送");
    button("取消").click();
    await nextTick();
    expect(invoke).not.toHaveBeenCalledWith("sync_execute", expect.anything());

    button("首次拉取").click();
    await nextTick();
    button("确认拉取").click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("sync_execute", {
        expectedRevision: initialPreview.revision,
        workspaceId: workspace.currentWorkspaceId,
      }),
    );
  });

  it("远端为空且无首次拉取标记时，保留初始化并推送的提示", async () => {
    preview = { ...initialPreview, remoteEmpty: true, remoteChanges: [] };
    delete preview.initialPull;
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    button("同步预览").click();
    await vi.waitFor(() => expect(button("初始化并同步").disabled).toBe(false));
    button("初始化并同步").click();
    await nextTick();
    expect(document.querySelector(".sync-confirm-bar")?.textContent).toContain(
      "提交允许同步的文件并推送",
    );
    expect(button("确认执行").disabled).toBe(false);
  });

  it("需要手工检查时显示保留的暂存路径，并停止自动预览", async () => {
    preview = initialPreview;
    executionFailure = {
      code: "EXTERNAL_MODIFICATION_CONFLICT",
      message: "首次拉取中断，已保留暂存副本",
      details: "C:/notes/.quicknote-first-pull-fixture",
    };
    await vi.waitFor(() => expect(button("同步预览").disabled).toBe(false));
    button("同步预览").click();
    await vi.waitFor(() => expect(button("首次拉取").disabled).toBe(false));
    button("首次拉取").click();
    await nextTick();
    button("确认拉取").click();
    await vi.waitFor(() =>
      expect(document.querySelector(".sync-recovery")?.textContent).toContain(
        executionFailure?.details,
      ),
    );
    expect(
      vi.mocked(invoke).mock.calls.filter(([command]) => command === "sync_preview"),
    ).toHaveLength(1);
  });

  it("首次拉取前可从远端目录树选择范围，保存后要求重新预览", async () => {
    preview = { ...initialPreview, availableFolders: ["公共资料/会议", "项目 B"] };
    await vi.waitFor(() =>
      expect(document.querySelector("input[value='selected']")).not.toBeNull(),
    );
    const allMode = document.querySelector<HTMLInputElement>("input[value='all']")!;
    expect(allMode.checked).toBe(true);
    document.querySelector<HTMLInputElement>("input[value='selected']")!.click();
    await nextTick();
    button("读取仓库目录").click();
    const checkbox = (path: string) =>
      document.querySelector<HTMLInputElement>(`.scope-folder[title='${path}'] input`)!;
    await vi.waitFor(() => expect(checkbox("公共资料")).not.toBeNull());
    checkbox("公共资料").click();
    await nextTick();
    expect(checkbox("公共资料/会议").checked).toBe(true);
    expect(checkbox("公共资料/会议").disabled).toBe(true);
    expect(button("首次拉取").disabled).toBe(true);
    button("保存同步范围").click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("sync_set_scope", {
        folders: ["公共资料"],
        workspaceId: workspace.currentWorkspaceId,
        expectedWorkspaceRoot: workspace.root,
      }),
    );
    expect(invoke).toHaveBeenCalledWith("system_flush_quick_window", {
      workspaceId: workspace.currentWorkspaceId,
    });
    await vi.waitFor(() => expect(noteSession.closeCleanTabsOutside).toHaveBeenCalledTimes(1));
    expect(document.querySelector(".sync-preview .empty-box")).not.toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("sync_execute", expect.anything());
  });

  it("范围外缓冲区有未保存改动时拒绝收窄范围", async () => {
    preview = { ...initialPreview, availableFolders: ["项目 A", "项目 B"] };
    noteSession.openSessions = [
      { workspaceId: workspace.currentWorkspaceId, path: "项目 A/未保存.md", dirty: true },
    ];
    await vi.waitFor(() =>
      expect(document.querySelector("input[value='selected']")).not.toBeNull(),
    );
    document.querySelector<HTMLInputElement>("input[value='selected']")!.click();
    await nextTick();
    button("读取仓库目录").click();
    const checkbox = () =>
      document.querySelector<HTMLInputElement>(".scope-folder[title='项目 B'] input")!;
    await vi.waitFor(() => expect(checkbox()).not.toBeNull());
    checkbox().click();
    await nextTick();
    button("保存同步范围").click();
    await vi.waitFor(() =>
      expect(document.querySelector(".sync-scope [role='alert']")?.textContent).toContain(
        "项目 A/未保存.md",
      ),
    );
    expect(invoke).not.toHaveBeenCalledWith("sync_set_scope", expect.anything());
  });
});

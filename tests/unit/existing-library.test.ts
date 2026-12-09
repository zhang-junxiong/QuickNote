import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import CloudSyncView from "@/features/cloud/CloudSyncView.vue";

const workspace = reactive({
  status: {},
  configured: true,
  currentWorkspaceId: "local-id" as string | null,
  root: "C:/临时笔记" as string | null,
  refreshStatus: vi.fn(),
  refreshAll: vi.fn(),
  refreshScan: vi.fn(),
  addWorkspace: vi.fn(),
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/stores/workspace", () => ({ useWorkspaceStore: () => workspace }));
vi.mock("@/stores/note-session", () => ({
  useNoteSessionStore: () => ({ flush: async () => true, flushUntilClean: async () => true }),
}));

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === label,
  );
  if (!found) throw new Error("找不到 " + label);
  return found;
}
async function click(label: string) {
  await vi.waitFor(() => expect(button(label).disabled).toBe(false));
  button(label).click();
  await nextTick();
}

describe("在另一台电脑打开已有笔记库", () => {
  let app: App;
  let provider: "gitee" | "github";
  let bound: boolean;
  let enabled: boolean;
  let blockBranches: (() => Promise<string[]>) | null;
  let chosenPath: string | null;
  beforeEach(async () => {
    provider = "gitee";
    chosenPath = null;
    workspace.configured = true;
    bound = false;
    enabled = false;
    blockBranches = null;
    workspace.currentWorkspaceId = "local-id";
    workspace.root = "C:/临时笔记";
    vi.mocked(invoke)
      .mockReset()
      .mockImplementation(async (command, args) => {
        const data = args as Record<string, unknown>;
        const repo = {
          owner: "synthetic",
          name: "notes",
          fullName: "synthetic/notes",
          providerRepoId: "repo-id",
          defaultBranch: "notes",
          provider,
          permissions: { push: true },
        };
        switch (command) {
          case "workspace_select_root":
            return chosenPath ? { path: chosenPath, isEmpty: true } : null;
          case "sync_get_status":
            return {
              configured: bound,
              syncMode: enabled ? "enabled" : "disabled",
              isRepo: false,
              branch: "notes",
              cloudProvider: bound ? provider : null,
            };
          case "sync_set_mode":
            enabled = true;
            return "enabled";
          case "cloud_list_providers":
            return [{ id: provider, name: provider, configured: true }];
          case "cloud_list_accounts":
            return [{ id: "acct", provider, login: "synthetic", status: "active" }];
          case "cloud_list_repositories":
            return { items: [repo], warnings: [], hasMore: false };
          case "cloud_repository_choices":
            return data.branch
              ? ["团队", "团队/中文"]
              : blockBranches
                ? await blockBranches()
                : ["main", "notes"];
          case "cloud_bind_workspace":
            bound = true;
            return { binding: { repository: repo } };
          case "cloud_get_binding":
            return bound ? { repository: repo, accountId: "acct", branch: "notes" } : null;
          case "team_sync_bind":
            bound = true;
            return { id: "bound-team", ...data, accountLogin: "synthetic" };
          case "team_sync_binding":
          case "sync_get_scope":
            return null;
          case "sync_get_history":
            return [];
          case "config_get":
            return {};
          case "sync_preview":
          case "team_sync_preview":
            return {
              branch: "notes",
              initialPull: true,
              canAutoSync: true,
              canExecute: true,
              revision: "tested",
              remoteEmpty: false,
              remoteChanges: [{ path: "中文.md", kind: "added" }],
              localChanges: [],
              conflicts: [],
              warnings: [],
              blockedFiles: [],
            };
          case "system_flush_quick_window":
            return true;
          case "team_sync_execute":
          case "sync_execute":
            return { message: "成功", success: true, downloaded: 1, uploaded: 0 };
          default:
            throw new Error("未知命令 " + command);
        }
      });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: CloudSyncView },
        { path: "/sync", component: CloudSyncView },
      ],
    });
    await router.push("/sync");
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp(CloudSyncView);
    app.use(createPinia()).use(router).mount(host);
    await click("在这台电脑打开已有笔记库");
  });
  afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  async function choose() {
    await click("启用此文件夹的手动同步并选择仓库");
    await click("选择此仓库");
    await vi.waitFor(() => expect(document.querySelector("select")?.value).toBe("notes"));
  }
  async function chooseFolder() {
    document.querySelector<HTMLInputElement>("input[value=folder]")!.click();
    await vi.waitFor(() =>
      expect([...document.querySelectorAll("option")].some((el) => el.value === "团队/中文")).toBe(
        true,
      ),
    );
    const select = [...document.querySelectorAll("select")].at(-1)!;
    select.value = "团队/中文";
    select.dispatchEvent(new Event("change"));
    await nextTick();
  }

  it("从整库接入会预览真实清单，只有再次确认才执行", async () => {
    await choose();
    expect(invoke).not.toHaveBeenCalledWith("cloud_bind_workspace", expect.anything());
    await click("绑定并预览变更");
    await vi.waitFor(() =>
      expect(document.querySelector(".sync-preview")?.textContent).toContain("中文.md"),
    );
    expect(document.querySelector(".sync-preview")?.textContent).toContain("获取 1 项");
    await click("首次拉取");
    expect(invoke).not.toHaveBeenCalledWith("sync_execute", expect.anything());
    await click("确认拉取");
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("sync_execute", {
        workspaceId: "local-id",
        expectedRevision: "tested",
      }),
    );
  });
  it("全新设备可以先选目录再注册；取消对话框保持未配置", async () => {
    workspace.currentWorkspaceId = null;
    workspace.root = null;
    workspace.configured = false;
    workspace.addWorkspace.mockImplementationOnce(async (path: string) => {
      workspace.currentWorkspaceId = "new-device";
      workspace.configured = true;
      workspace.root = path;
      return true;
    });
    await click("选择本地文件夹");
    expect(button("启用此文件夹的手动同步并选择仓库").disabled).toBe(true);
    expect(workspace.addWorkspace).not.toHaveBeenCalled();
    chosenPath = "D:/第二台电脑";
    await click("选择本地文件夹");
    await choose();
    expect(workspace.addWorkspace).toHaveBeenCalledWith(chosenPath);
    expect(invoke).toHaveBeenCalledWith(
      "cloud_repository_choices",
      expect.objectContaining({ workspaceId: "new-device", expectedWorkspaceRoot: chosenPath }),
    );
  });
  it.each(["gitee", "github"] as const)("选择 %s 的已有目录并保留目标范围", async (platform) => {
    provider = platform;
    await choose();
    await chooseFolder();
    await click("绑定并预览变更");
    const team = provider === "gitee";
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        team ? "team_sync_preview" : "sync_preview",
        expect.anything(),
      ),
    );
    expect(invoke).toHaveBeenCalledWith(
      team ? "team_sync_bind" : "cloud_bind_workspace",
      expect.objectContaining({
        expectedRepositoryId: "repo-id",
        workspaceId: "local-id",
        expectedWorkspaceRoot: workspace.root,
        branch: "notes",
        accountId: "acct",
        ...(team ? { remoteDirectory: "团队/中文" } : { initialFolder: "团队/中文" }),
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      team ? "cloud_bind_workspace" : "team_sync_bind",
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith("sync_set_scope", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(
      team ? "team_sync_execute" : "sync_execute",
      expect.anything(),
    );
  });
  it("旧工作区读取较慢时，切库使选择失效", async () => {
    let release!: (values: string[]) => void;
    blockBranches = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    await click("启用此文件夹的手动同步并选择仓库");
    await click("选择此仓库");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    workspace.currentWorkspaceId = "other";
    workspace.root = "D:/other";
    release(["private"]);
    await nextTick();
    await vi.waitFor(() => expect(button("选择本地文件夹")).toBeDefined());
    expect(document.body.textContent).not.toContain("private");
    expect(invoke).not.toHaveBeenCalledWith("cloud_bind_workspace", expect.anything());
  });
});

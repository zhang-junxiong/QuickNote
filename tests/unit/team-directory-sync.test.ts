import { invoke } from "@tauri-apps/api/core";
import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import CloudSyncView from "@/features/cloud/CloudSyncView.vue";
import type { TeamBinding, TeamPreview } from "@/types/api";

const workspace = reactive({
  status: { configured: true },
  currentWorkspaceId: "workspace-a",
  configured: true,
  root: "C:/notes",
  refreshStatus: vi.fn(),
  refreshAll: vi.fn(),
  refreshScan: vi.fn(),
});
const flush = vi.fn().mockResolvedValue(true);

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/stores/workspace", () => ({ useWorkspaceStore: () => workspace }));
vi.mock("@/stores/note-session", () => ({
  useNoteSessionStore: () => ({ flushUntilClean: flush }),
}));

const savedBinding: TeamBinding = {
  id: "binding-a",
  accountId: "account-a",
  accountLogin: "reviewer",
  repositoryId: "repo-1",
  owner: "team",
  repository: "documents",
  branch: "team-notes",
  remoteDirectory: "项目/笔记",
  remoteUrl: "https://gitee.com/team/documents.git",
};
const plan: TeamPreview = {
  revision: "plan-a",
  canExecute: true,
  remoteHead: "commit-a",
  localChanges: [],
  remoteChanges: [
    {
      path: "待移除.md",
      kind: "deleted",
      isBinary: false,
      direction: "remote-to-local",
      oldPath: null,
    },
  ],
  conflicts: [],
};
const expectedTarget = {
  workspaceId: workspace.currentWorkspaceId,
  expectedWorkspaceRoot: workspace.root,
  bindingId: savedBinding.id,
};

function button(text: string) {
  const match = [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!match) throw new Error("未找到按钮 " + text);
  return match;
}

describe("团队目录同步", () => {
  let app: App;
  let router: ReturnType<typeof createRouter>;
  let preview: TeamPreview;
  let binding: TeamBinding | null;

  beforeEach(async () => {
    workspace.root = "C:/notes";
    binding = savedBinding;
    preview = plan;
    flush.mockResolvedValue(true);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      switch (command) {
        case "team_sync_binding":
          return binding;
        case "team_sync_preview":
          return preview;
        case "team_sync_execute":
          return { uploaded: 0, downloaded: 1, message: "同步完成" };
        case "team_sync_unbind":
          binding = null;
          return undefined;
        case "team_sync_bind":
          if (!args || !("remoteDirectory" in args) || typeof args.remoteDirectory !== "string") {
            throw new Error("缺少团队目录");
          }
          binding = { ...savedBinding, id: "binding-b", remoteDirectory: args.remoteDirectory };
          return binding;
        case "cloud_list_accounts":
          return [
            {
              id: savedBinding.accountId,
              login: savedBinding.accountLogin,
              provider: "gitee",
              status: "active",
            },
          ];
        case "cloud_list_providers":
          return [{ id: "gitee", name: "Gitee", configured: true }];
        case "system_flush_quick_window":
          return true;
        case "config_get":
          return {};
        case "sync_get_status":
          return { syncMode: "disabled", configured: false };
        case "sync_get_scope":
        case "cloud_get_binding":
          return null;
        case "sync_get_history":
          return [];
        default:
          throw new Error("非预期的命令 " + command);
      }
    });
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: CloudSyncView },
        { path: "/sync", component: CloudSyncView },
      ],
    });
    await router.push("/sync?tab=team-directory");
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp(CloudSyncView);
    app.use(createPinia()).use(router).mount(host);
    await vi.waitFor(() => expect(button("预览团队同步").disabled).toBe(false));
  });

  afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  it("确认前列出删除并显示目标，确认后传递原预览版本", async () => {
    button("预览团队同步").click();
    await vi.waitFor(() => expect(button("确认变更").disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith("team_sync_preview", expectedTarget);
    expect(document.body.textContent).toContain("删除待移除.md");
    button("确认变更").click();
    await nextTick();
    const dialog = document.querySelector('[aria-label="确认团队同步"]');
    expect(dialog?.textContent).toContain(workspace.root);
    expect(dialog?.textContent).toContain(savedBinding.remoteDirectory);
    expect(dialog?.textContent).toContain("1 项删除");
    expect(invoke).not.toHaveBeenCalledWith("team_sync_execute", expect.anything());

    button("确认同步").click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("team_sync_execute", {
        ...expectedTarget,
        expectedRevision: plan.revision,
      }),
    );
    expect(flush).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith("system_flush_quick_window", {
      workspaceId: expectedTarget.workspaceId,
    });
  });

  it("逐项选择只产生第二份预览，确认后提交原版本、选择和复核版本", async () => {
    preview = {
      ...plan,
      revision: "before",
      canExecute: false,
      conflicts: [
        { path: "A.md", kind: "conflict", isBinary: false, oldPath: null, direction: "both" },
        {
          path: "相片.png",
          kind: "delete-modify",
          isBinary: true,
          oldPath: null,
          direction: "both",
        },
      ],
      details: [
        {
          path: "A.md",
          localId: "111",
          remoteId: "222",
          localText: "本机修改",
          remoteText: "云端修改",
          protected: false,
        },
        {
          path: "相片.png",
          localId: "333",
          remoteId: null,
          localText: null,
          remoteText: null,
          protected: false,
        },
      ],
    };
    button("预览团队同步").click();
    await vi.waitFor(() => expect(document.querySelectorAll(".conflicts select")).toHaveLength(2));
    const picks = [...document.querySelectorAll<HTMLSelectElement>(".conflicts select")];
    expect(button("预览处理结果").disabled).toBe(true);
    picks[0]!.value = "both";
    picks[0]!.dispatchEvent(new Event("change"));
    expect(picks[1]!.querySelector('option[value="both"]')).toBeNull();
    picks[1]!.value = "local";
    picks[1]!.dispatchEvent(new Event("change"));
    await nextTick();
    preview = {
      ...plan,
      revision: "reviewed",
      resolutions: [
        { path: "A.md", choice: "both", copy: "A-云端副本.md" },
        { path: "相片.png", choice: "local", copy: null },
      ],
    };
    button("预览处理结果").click();
    const decisions = {
      originalRevision: "before",
      choices: [
        { path: "A.md", choice: "both" },
        { path: "相片.png", choice: "local" },
      ],
    };
    await vi.waitFor(() => expect(document.body.textContent).toContain("A-云端副本.md"));
    expect(invoke).toHaveBeenCalledWith("team_sync_preview", { ...expectedTarget, decisions });
    button("确认变更").click();
    await nextTick();
    expect(invoke).not.toHaveBeenCalledWith("team_sync_execute", expect.anything());
    button("确认同步").click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("team_sync_execute", {
        ...expectedTarget,
        expectedRevision: "reviewed",
        decisions,
      }),
    );
  });

  it("有冲突就禁止执行，并列出冲突文件", async () => {
    preview = {
      ...plan,
      canExecute: false,
      conflicts: [
        {
          path: "冲突笔记.md",
          kind: "conflict",
          isBinary: false,
          direction: "both",
          oldPath: null,
        },
      ],
    };
    button("预览团队同步").click();
    await vi.waitFor(() => expect(button("确认变更").disabled).toBe(true));
    expect(document.body.textContent).toContain("冲突笔记.md");
    expect(invoke).not.toHaveBeenCalledWith("team_sync_execute", expect.anything());
  });

  it("确认后等待保存期间工作区根改变时，取消旧执行", async () => {
    button("预览团队同步").click();
    await vi.waitFor(() => expect(button("确认变更").disabled).toBe(false));
    button("确认变更").click();
    await nextTick();

    let finishSaving = () => {};
    flush.mockImplementationOnce(() =>
      new Promise<void>((resolve) => {
        finishSaving = resolve;
      }).then(() => true),
    );
    button("确认同步").click();
    expect(flush).toHaveBeenCalledTimes(2);
    workspace.root = "C:/different";
    finishSaving();
    await vi.waitFor(() => expect(button("预览团队同步").disabled).toBe(false));
    expect(document.body.textContent).not.toContain("团队同步预览");
    expect(invoke).not.toHaveBeenCalledWith("team_sync_execute", expect.anything());
  });

  it("团队绑定生效时隐藏整库操作，确认关闭后恢复", async () => {
    await router.push("/sync");
    await vi.waitFor(() => expect(button("预览团队同步").disabled).toBe(false));
    expect(document.body.textContent).not.toContain("打开团队目录");
    expect(invoke).not.toHaveBeenCalledWith("team_sync_preview", expect.anything());
    expect(document.querySelector(".sync-config")).toBeNull();
    expect(button("账号与仓库").disabled).toBe(false);

    button("账号与仓库").click();
    await vi.waitFor(() => expect(button("添加 Gitee 账号").disabled).toBe(false));
    expect(button("退出").disabled).toBe(false);
    expect(document.body.textContent).not.toContain("当前笔记库绑定");
    expect(document.body.textContent).not.toContain("创建私有仓库");
    button("团队目录").click();
    await vi.waitFor(() => expect(button("关闭团队同步").disabled).toBe(false));
    button("关闭团队同步").click();
    await nextTick();
    expect(invoke).not.toHaveBeenCalledWith("team_sync_unbind", expect.anything());
    button("确认关闭").click();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("team_sync_unbind", expectedTarget));
    await vi.waitFor(() => expect(button("同步").disabled).toBe(false));
    button("同步").click();
    await vi.waitFor(() => expect(document.querySelector(".sync-config")).not.toBeNull());
  });

  it("换绑发送完整目标并清除旧预览", async () => {
    button("预览团队同步").click();
    await vi.waitFor(() => expect(button("确认变更").disabled).toBe(false));
    button("更换绑定").click();
    await nextTick();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="例如 项目/笔记"]');
    if (!input) throw new Error("缺少远端子目录输入框");
    input.value = "项目/新目录";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(document.body.textContent).not.toContain("团队同步预览");
    button("确认换绑").click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("team_sync_bind", {
        workspaceId: expectedTarget.workspaceId,
        expectedWorkspaceRoot: expectedTarget.expectedWorkspaceRoot,
        accountId: savedBinding.accountId,
        owner: savedBinding.owner,
        repository: savedBinding.repository,
        branch: savedBinding.branch,
        remoteDirectory: "项目/新目录",
        expectedBindingId: expectedTarget.bindingId,
      }),
    );
    await vi.waitFor(() => expect(button("预览团队同步").disabled).toBe(false));
    expect(document.body.textContent).toContain("项目/新目录");
    expect(invoke).not.toHaveBeenCalledWith("team_sync_execute", expect.anything());
  });
});

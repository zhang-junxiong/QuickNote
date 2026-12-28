import { createPinia } from "pinia";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SettingsView from "@/features/settings/SettingsView.vue";
import WorkspaceManagementView from "@/features/workspace/WorkspaceManagementView.vue";
import { useAppStore } from "@/stores/app";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import { workspaceService } from "@/services/workspace.service";
import { backupService } from "@/services/backup.service";

let mounted: App;
let router: Router;
let preferences: ReturnType<typeof useAppStore>;
let workspace: ReturnType<typeof useWorkspaceStore>;

beforeEach(() => {
  vi.spyOn(workspaceService, "legacyPending").mockResolvedValue([]);
  vi.spyOn(backupService, "preview").mockResolvedValue({
    notes: ["测试.md"],
    attachments: ["文件.png"],
    other: ["其他.csv"],
    totalBytes: 1052,
    skippedPrivate: 1,
    draftCount: 2,
    warnings: [],
    referencesIncomplete: false,
    revision: "confirmed",
  });
});
afterEach(() => {
  mounted?.unmount();
  document.body.replaceChildren();
});

async function open(path: string, configured = true) {
  const pinia = createPinia();
  preferences = useAppStore(pinia);
  preferences.initialized = true;
  workspace = useWorkspaceStore(pinia);
  if (configured)
    workspace.status = { configured: true, exists: true, root: "D:/测试笔记", id: "ws-test" };
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/settings", component: SettingsView },
      { path: "/workspaces", component: WorkspaceManagementView },
      { path: "/", component: { template: "<div>笔记</div>" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  mounted = createApp({ template: "<RouterView />" }).use(pinia).use(router);
  mounted.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
}

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text,
  );
  expect(found, `button ${text}`).toBeDefined();
  return found!;
}

async function selectCategory(id: string) {
  document.querySelector<HTMLButtonElement>(`.settings-nav-item[aria-controls="${id}"]`)!.click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.section).toBe(id));
  await nextTick();
}

it("shows one preference category, keeps operations on the workspace page, and supports direct links", async () => {
  await open("/settings?section=editor");
  expect(document.querySelector<HTMLElement>("#editor")!.style.display).not.toBe("none");
  expect(document.querySelector<HTMLElement>("#appearance")!.style.display).toBe("none");
  expect(document.querySelectorAll(".settings-nav-item")).toHaveLength(6);
  expect(document.querySelectorAll("button.settings-nav-item")).toHaveLength(5);
  expect(document.querySelector("#backup, #workspaces, .danger-zone")).toBeNull();
  const managementLink = document.querySelector<HTMLAnchorElement>(
    ".settings-nav a.settings-nav-item",
  )!;
  expect(managementLink.getAttribute("href")).toBe("/workspaces");
  expect(managementLink.querySelector("span")!.textContent).toBe("工作区管理与备份");
  expect(managementLink.querySelector("small")!.textContent).toBe("目录、备份与恢复");
  await selectCategory("appearance");
  expect(document.querySelector<HTMLElement>("#editor")!.style.display).toBe("none");
  expect(document.querySelector<HTMLElement>("#appearance")!.style.display).not.toBe("none");
  await router.push("/settings?section=software-update");
  await nextTick();
  expect(document.querySelector<HTMLElement>("#updates")!.style.display).not.toBe("none");
  expect(document.querySelector<HTMLDetailsElement>(".dev-panel")!.open).toBe(false);
  await router.push("/settings?section=unknown");
  await nextTick();
  expect(document.querySelector<HTMLElement>("#appearance")!.style.display).not.toBe("none");
});

it("opens the workspace operation page from the matching sidebar menu item", async () => {
  await open("/settings");
  document.querySelector<HTMLAnchorElement>(".settings-nav a.settings-nav-item")!.click();
  await vi.waitFor(() => expect(router.currentRoute.value.path).toBe("/workspaces"));
  expect(document.querySelector(".workspace-tabs")).not.toBeNull();
  button("备份与恢复").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("backup"));
  expect(button("创建备份…")).toBeDefined();
});

it("retains an unsaved global shortcut across categories and still uses the existing save action", async () => {
  await open("/settings?section=quick-capture");
  const input = document.querySelector<HTMLInputElement>(".shortcut-input")!;
  input.value = "Ctrl+Alt+N";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await selectCategory("appearance");
  await selectCategory("quick-capture");
  expect(input.value).toBe("Ctrl+Alt+N");
  const save = vi.spyOn(preferences, "setQuickCaptureShortcut").mockResolvedValue(false);
  button("保存快捷键").click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith("Ctrl+Alt+N"));
  expect(input.value).toBe("Ctrl+Alt+N");
});

it("retains existing editor preference handlers after grouping controls", async () => {
  await open("/settings?section=editor");
  const save = vi.spyOn(preferences, "setEditorDisplay").mockResolvedValue();
  const label = [...document.querySelectorAll("label")].find((node) =>
    node.textContent?.includes("显示标题层级编号"),
  )!;
  const checkbox = label.querySelector<HTMLInputElement>("input")!;
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith("editorHeadingNumbering", true));
});

it("allows restoring without a workspace while disabling creation of an empty backup", async () => {
  await open("/workspaces?tab=backup", false);
  expect(button("创建备份…").disabled).toBe(true);
  expect(button("从备份恢复…").disabled).toBe(false);
  expect(document.querySelector<HTMLElement>("#workspace")!.style.display).toBe("none");
  button("工作区管理").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("manage"));
  expect(document.querySelector<HTMLElement>("#workspace")!.style.display).not.toBe("none");
});

async function reviewAndConfirm() {
  button("创建备份…").click();
  await vi.waitFor(() => expect(document.querySelector(".backup-review")).not.toBeNull());
  button("确认并选择保存位置…").click();
  await nextTick();
}

it("shows the included and excluded files before opening the picker and supports cancellation", async () => {
  const pick = vi.spyOn(backupService, "pickOutput");
  const create = vi.spyOn(backupService, "create");
  await open("/workspaces?tab=backup");
  button("创建备份…").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".backup-review")?.textContent).toContain("其他.csv"),
  );
  expect(document.querySelector(".backup-review")?.textContent).toContain("2 份");
  expect(backupService.preview).toHaveBeenCalledWith("ws-test", "D:/测试笔记", false);
  button("取消备份").click();
  await nextTick();
  expect(document.querySelector(".backup-review")).toBeNull();
  expect(pick).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each([
  { id: "ws-other", root: "D:/测试笔记" },
  { id: "ws-test", root: "D:/已移动的笔记" },
])(
  "cancels backup if workspace identity changes while choosing its destination: %s",
  async (changed) => {
    let finishPicker!: (path: string | null) => void;
    const picker = vi.spyOn(backupService, "pickOutput").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPicker = resolve;
        }),
    );
    const create = vi.spyOn(backupService, "create");
    await open("/workspaces?tab=backup");
    const error = vi.spyOn(useToastStore(), "error");
    const start = button("创建备份…");
    await reviewAndConfirm();
    start.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(picker).toHaveBeenCalledTimes(1);
    expect(start.disabled).toBe(true);
    button("工作区管理").click();
    await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("manage"));
    workspace.status = { configured: true, exists: true, ...changed };
    finishPicker("D:/隔离备份.zip");
    await vi.waitFor(() => expect(start.disabled).toBe(false));
    expect(create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("工作区已变化，已取消备份，请重新操作");
  },
);

it("releases backup busy state on picker cancellation and freezes the chosen Git option on retry", async () => {
  let finishPicker!: (path: string | null) => void;
  const picker = vi.spyOn(backupService, "pickOutput").mockImplementation(
    () =>
      new Promise((resolve) => {
        finishPicker = resolve;
      }),
  );
  const create = vi.spyOn(backupService, "create").mockResolvedValue({
    path: "D:/隔离备份.zip",
    bytes: 30,
    entries: 1,
    includeGit: true,
    lineageId: "test-lineage",
    warnings: [],
  });
  await open("/workspaces?tab=backup");
  const start = button("创建备份…");
  await reviewAndConfirm();
  expect(start.disabled).toBe(true);
  expect(button("从备份恢复…").disabled).toBe(true);
  finishPicker(null);
  await vi.waitFor(() => expect(start.disabled).toBe(false));
  expect(button("从备份恢复…").disabled).toBe(false);
  expect(create).not.toHaveBeenCalled();
  const includeGit = document.querySelector<HTMLInputElement>("#backup .checkbox input")!;
  includeGit.checked = true;
  includeGit.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  await reviewAndConfirm();
  includeGit.checked = false;
  includeGit.dispatchEvent(new Event("change", { bubbles: true }));
  finishPicker("D:/隔离备份.zip");
  await vi.waitFor(() =>
    expect(create).toHaveBeenCalledExactlyOnceWith("D:/隔离备份.zip", true, "ws-test", "confirmed"),
  );
  expect(picker).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(start.disabled).toBe(false));
});

it("shows the ZIP manifest and target before restore and cancellation performs no writes", async () => {
  vi.spyOn(backupService, "pickArchive").mockResolvedValue("D:/隔离备份.zip");
  vi.spyOn(backupService, "inspect").mockResolvedValue({
    path: "D:/隔离备份.zip",
    formatVersion: 1,
    createdAt: "2026-12-11",
    workspaceLineageId: "lineage-test",
    includeGit: true,
    entries: 7,
    totalBytes: 1024,
    archiveBytes: 500,
    warnings: [],
  });
  vi.spyOn(backupService, "pickTarget").mockResolvedValue("D:/恢复目标");
  const restore = vi.spyOn(backupService, "restore").mockResolvedValue({
    path: "D:/恢复目标/新目录",
    entries: 7,
    totalBytes: 1024,
    workspaceLineageId: "lineage-test",
    gitRestored: true,
    warnings: [],
  });
  await open("/workspaces?tab=backup");
  button("从备份恢复…").click();
  await vi.waitFor(() => expect(document.querySelector(".confirm-box")).not.toBeNull());
  expect(document.querySelector(".confirm-box")!.textContent).toContain("lineage-test");
  expect(button("确认恢复").disabled).toBe(true);
  expect(restore).not.toHaveBeenCalled();
  button("工作区管理").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("manage"));
  button("备份与恢复").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("backup"));
  expect(document.querySelector(".confirm-box")!.textContent).toContain("D:/隔离备份.zip");
  expect(restore).not.toHaveBeenCalled();
  button("取消").click();
  await nextTick();
  expect(document.querySelector(".confirm-box")).toBeNull();
  expect(restore).not.toHaveBeenCalled();
  button("从备份恢复…").click();
  await vi.waitFor(() => expect(document.querySelector(".confirm-box")).not.toBeNull());
  button("选择恢复位置…").click();
  await vi.waitFor(() => expect(button("确认恢复").disabled).toBe(false));
  expect(document.querySelector(".confirm-box")!.textContent).toContain("D:/恢复目标");
  button("确认恢复").click();
  await vi.waitFor(() =>
    expect(restore).toHaveBeenCalledExactlyOnceWith("D:/隔离备份.zip", "D:/恢复目标"),
  );
});

it("keeps pending legacy data and the permanent-delete confirmation on workspace management", async () => {
  vi.mocked(workspaceService.legacyPending).mockResolvedValue([
    {
      pathHash: "old-test",
      path: "D:/旧笔记",
      kinds: ["草稿"],
      entryCount: 2,
      bytes: 50,
      recordedOwner: null,
      reason: "需要确认归属",
      ignored: false,
    },
  ]);
  await open("/workspaces");
  await vi.waitFor(() => expect(document.querySelector("#legacy-data")).not.toBeNull());
  expect(document.querySelector("#legacy-data")!.textContent).toContain("需要确认归属");
  workspace.workspaces = [
    {
      id: "ws-test",
      root: "D:/测试笔记",
      name: "测试笔记",
      lineageId: "lineage-test",
      state: "active",
      isCurrent: true,
      lastOpenedAt: null,
    },
  ];
  const preview = vi.spyOn(workspace, "previewDeleteWorkspace").mockResolvedValue({
    id: "ws-test",
    root: "D:/测试笔记",
    name: "测试笔记",
    markdownCount: 2,
    entryCount: 5,
    totalBytes: 20,
    deleteToken: "test-token",
    canDelete: true,
    warnings: [],
  });
  const remove = vi.spyOn(workspace, "deleteWorkspace").mockResolvedValue(true);
  await nextTick();
  button("永久删除…").click();
  await vi.waitFor(() => expect(document.querySelector(".danger-confirm")).not.toBeNull());
  expect(preview).toHaveBeenCalledWith("ws-test");
  expect(remove).not.toHaveBeenCalled();
  expect(document.querySelector(".danger-confirm")!.textContent).toContain("D:/测试笔记");
  button("备份与恢复").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("backup"));
  button("工作区管理").click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("manage"));
  expect(document.querySelector(".danger-confirm")!.textContent).toContain("D:/测试笔记");
  expect(remove).not.toHaveBeenCalled();
  button("取消").click();
  await nextTick();
  expect(remove).not.toHaveBeenCalled();
});

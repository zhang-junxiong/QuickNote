import { createApp, nextTick, type App } from "vue";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { obsidianService } from "@/services/obsidian.service";
import { useWorkspaceStore } from "@/stores/workspace";
import ObsidianImport from "@/features/workspace/ObsidianImport.vue";

const plan = {
  sourceRoot: "D:/来源",
  suggestedName: "导入副本",
  revision: "r1",
  notes: ["a.md", "b.md"],
  attachments: ["图.png"],
  skipped: [".obsidian"],
  warnings: ["目标不唯一"],
  examples: ["[[a]] → [a](a.md)"],
  checked: 2,
  converted: 1,
  bytes: 200,
};
const parent = { path: "D:/存放", identity: "parent-1" };
const result = { notes: 2, attachments: 1, converted: 1, path: "D:/存放/导入副本" };
let app: App;
let workspace: ReturnType<typeof useWorkspaceStore>;
let router: ReturnType<typeof createRouter>;
function btn(text: string) {
  const item = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  if (!item) throw new Error(text);
  return item;
}
async function ready() {
  btn("选择 Obsidian 库…").click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("目标不唯一"));
  btn("选择新库的存放位置…").click();
  await vi.waitFor(() => expect(btn("确认复制到新库").disabled).toBe(false));
}
beforeEach(async () => {
  vi.spyOn(obsidianService, "preview").mockResolvedValue(plan);
  vi.spyOn(obsidianService, "destination").mockResolvedValue(parent);
  vi.spyOn(obsidianService, "copy").mockResolvedValue(result);
  const pinia = createPinia();
  workspace = useWorkspaceStore(pinia);
  vi.spyOn(workspace, "addWorkspace").mockResolvedValue(true);
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/import", component: ObsidianImport },
      { path: "/", component: { template: "<main>笔记</main>" } },
    ],
  });
  await router.push("/import");
  await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("取消检查或选择目标不复制，也不注册来源", async () => {
  vi.mocked(obsidianService.preview).mockResolvedValueOnce(null);
  btn("选择 Obsidian 库…").click();
  await nextTick();
  await nextTick();
  expect(document.querySelector("input")).toBeNull();
  await ready();
  btn("取消导入").click();
  await nextTick();
  expect(obsidianService.copy).not.toHaveBeenCalled();
  expect(workspace.addWorkspace).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("来源");
});
it("非法文件名和过期清单阻止继续，重新选择后必须再次确认目的地", async () => {
  await ready();
  const input = document.querySelector("input")!;
  for (const value of ["../逃逸", "C:/test", "abc.", "新库"]) {
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await nextTick();
    expect(btn("确认复制到新库").disabled).toBe(value !== "新库");
  }
  vi.mocked(obsidianService.copy).mockRejectedValueOnce({
    code: "EXTERNAL_MODIFICATION_CONFLICT",
    message: "清单过期",
  });
  btn("确认复制到新库").click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("清单过期"),
  );
  expect(btn("确认复制到新库").disabled).toBe(true);
  btn("重新选择并检查").click();
  await vi.waitFor(() => expect(document.querySelector("input")).toBeNull());
  expect(workspace.addWorkspace).not.toHaveBeenCalled();
});
it("复制中阻止二次触发与离开，成功后只打开新库", async () => {
  await ready();
  let done!: (value: typeof result) => void;
  vi.mocked(obsidianService.copy).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  btn("确认复制到新库").click();
  btn("确认复制到新库").click();
  await router.push("/");
  expect(router.currentRoute.value.path).toBe("/import");
  expect(obsidianService.copy).toHaveBeenCalledExactlyOnceWith(plan, parent, "导入副本");
  done(result);
  await vi.waitFor(() => expect(document.body.textContent).toContain(result.path));
  expect(workspace.addWorkspace).not.toHaveBeenCalled();
  btn("打开导入的副本").click();
  await vi.waitFor(() => expect(router.currentRoute.value.path).toBe("/"));
  expect(workspace.addWorkspace).toHaveBeenCalledExactlyOnceWith(result.path);
});

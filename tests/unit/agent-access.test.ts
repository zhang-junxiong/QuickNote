import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import AgentAccessPanel from "@/features/workspace/AgentAccessPanel.vue";
import { agentService, activeAgent } from "@/services/agent.service";
import { useWorkspaceStore } from "@/stores/workspace";
let app: App;
let workspace: ReturnType<typeof useWorkspaceStore>;
const grant = { session: "one", workspaceId: "ws", folder: "授权", allowCreate: false };
const root = "D:/QA";
async function choose(folder: string) {
  const el = document.querySelector("select")!;
  el.value = folder;
  el.dispatchEvent(new Event("change"));
  await nextTick();
}
function button(label: string) {
  const el = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!el) throw new Error(label);
  return el;
}
async function mount() {
  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: AgentAccessPanel }],
  });
  workspace = useWorkspaceStore(pinia);
  workspace.status = { configured: true, id: "ws", exists: true, root };
  workspace.scan = {
    root,
    entries: [{ name: "授权", relativePath: "授权", modifiedAt: null, isDir: true, size: 0 }],
    truncated: false,
    warnings: [],
  };
  await router.push("/");
  await router.isReady();
  app = createApp({ template: "<RouterView/>" }).use(pinia).use(router);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  await nextTick();
}
beforeEach(() => {
  activeAgent.value = null;
  vi.spyOn(agentService, "status").mockResolvedValue(null);
  vi.spyOn(agentService, "enable").mockResolvedValue(grant);
  vi.spyOn(agentService, "revoke").mockResolvedValue();
});
afterEach(() => {
  app.unmount();
  activeAgent.value = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
it("starts disabled and drops create permission when the folder changes", async () => {
  await mount();
  expect(button("授予只读权限").disabled).toBe(true);
  await choose("授权");
  document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
  await nextTick();
  expect(button("授权读取和新建").disabled).toBe(false);
  await choose(".");
  expect(button("授予只读权限").disabled).toBe(false);
  await choose("授权");
  button("授予只读权限").click();
  await vi.waitFor(() => expect(activeAgent.value).toEqual(grant));
  expect(agentService.enable).toHaveBeenCalledExactlyOnceWith("ws", root, "授权", false);
  button("撤销命令行授权").click();
  await vi.waitFor(() => expect(activeAgent.value).toBeNull());
  expect(agentService.revoke).toHaveBeenCalledOnce();
  expect(button("授予只读权限").disabled).toBe(true);
});
it("does not present an old authorization after a workspace switch", async () => {
  let release!: (access: typeof grant) => void;
  vi.mocked(agentService.enable).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await mount();
  await choose("授权");
  button("授予只读权限").click();
  workspace.status = { ...workspace.status!, id: "other", root: "D:/different" };
  await nextTick();
  release(grant);
  await nextTick();
  await nextTick();
  expect(activeAgent.value).toBeNull();
  expect(button("授予只读权限").disabled).toBe(true);
});
it("keeps the revoke action if confirming revocation failed", async () => {
  vi.mocked(agentService.status).mockResolvedValue(grant);
  vi.mocked(agentService.revoke).mockRejectedValue(new Error("未能撤销"));
  await mount();
  button("撤销命令行授权").click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("未能撤销"),
  );
  expect(activeAgent.value).toEqual(grant);
  expect(button("撤销命令行授权").disabled).toBe(false);
});

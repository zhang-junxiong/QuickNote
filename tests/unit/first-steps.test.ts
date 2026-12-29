import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { createPinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import FirstSteps from "@/features/notes/FirstSteps.vue";
import { useWorkspaceStore } from "@/stores/workspace";

let app: App;
async function open(busy = false) {
  const pinia = createPinia();
  const workspace = useWorkspaceStore(pinia);
  const target = { template: "<span/>" };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ["/", "/settings", "/sync", "/workspaces"].map((path) => ({ path, component: target })),
  });
  await router.push("/");
  await router.isReady();
  const choose = vi.fn();
  app = createApp(FirstSteps, { busy, onChoose: choose }).use(pinia).use(router);
  app.mount(document.body.appendChild(document.createElement("div")));
  return { choose, workspace, router };
}
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});
it("offers local notes, copy import, remote onboarding and restore without opting into any of them", async () => {
  const { choose, workspace, router } = await open();
  expect(document.querySelector("h1")?.textContent).toContain("从一个文件夹开始");
  const choices = Array.from(document.querySelectorAll<HTMLAnchorElement>("nav a"));
  expect(choices.map((a) => a.getAttribute("href"))).toEqual([
    "/workspaces?tab=import",
    "/sync?tab=open",
    "/workspaces?tab=backup",
  ]);
  expect(choose).not.toHaveBeenCalled();
  expect(workspace.configured).toBe(false);
  document.querySelector("button")!.click();
  expect(choose).toHaveBeenCalledOnce();
  choices[0]!.click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe("import"));
});
it("shows where to relocate an unavailable library and blocks duplicate selection", async () => {
  const { workspace, choose } = await open(true);
  workspace.status = { configured: true, root: "D:/笔记", exists: false, id: "gone" };
  await nextTick();
  expect(document.querySelector("h1")?.textContent).toContain("重新找到");
  expect(document.querySelector(".old-path")?.textContent).toBe("D:/笔记");
  expect(document.querySelector(".start-intro a")?.getAttribute("href")).toBe("/workspaces");
  const button = document.querySelector("button")!;
  expect(button.disabled).toBe(true);
  button.click();
  expect(choose).not.toHaveBeenCalled();
});
it("identifies the standalone ZIP on the first screen", async () => {
  vi.stubEnv("VITE_QUICKNOTE_PORTABLE", "1");
  await open();
  expect(document.querySelector(".welcome-brand")?.textContent).toContain("免安装版");
});

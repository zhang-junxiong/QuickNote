import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Real Vue components and Edge layout. Only IPC is replaced with synthetic data;
// no user workspace, credentials, installer, or real backend is accessed.
// Run from the repository root: node tests/e2e/settings-trash-layout.mjs
const evidence = path.resolve("src-tauri/target/settings-trash-ui-qa");
await fs.mkdir(evidence, { recursive: true });
const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<div id="app"></div><script type="module">
import {createApp,h} from "vue";
import {createPinia} from "pinia";
import {createRouter,createWebHashHistory,RouterView} from "vue-router";
import Settings from "/src/features/settings/SettingsView.vue";
import Workspaces from "/src/features/workspace/WorkspaceManagementView.vue";
import Notes from "/src/features/notes/NoteListPane.vue";
import {useWorkspaceStore} from "/src/stores/workspace.ts";
import {useAppStore} from "/src/stores/app.ts";
import "/src/styles/tokens.css";
import "/src/styles/base.css";
const root = "D:/隔离合成笔记/" + "非常长的中文工作区目录/".repeat(6);
const status = {configured:true,exists:true,id:"qa-a",name:"隔离测试库 A",root};
const entry = (id) => ({trashId:id,originalRelativePath:"Inbox/测试"+id+".md",title:"合成笔记"+id,deletedAt:"2026-12-11T12:00:00Z",size:123});
window.qa = {calls:[],status,trash:[entry("first"),entry("second")],entry,config:{theme:"light",editorFontSize:15,sidebarCollapsed:false,quickCaptureShortcut:"Ctrl+Shift+N",editorFormatShortcuts:{}}};
window.__TAURI_INTERNALS__ = {invoke:async(command,args={})=>{
 qa.calls.push({command,args});
 switch(command){
 case "workspace_legacy_pending": return [];
 case "workspace_get_status": return qa.status;
 case "workspace_list": return [{...qa.status,state:"active"}];
 case "workspace_scan": return {entries:[],warnings:[],truncated:false};
 case "note_list": return [];
 case "trash_list": return structuredClone(qa.trash);
 case "recovery_list": return [];
 case "trash_empty": {
  const before=qa.trash.length;
  qa.trash=qa.trash.filter(item=>!args.trashIds.includes(item.trashId));
  return before-qa.trash.length;
 }
 case "config_update": return Object.assign(qa.config,args.patch);
 case "config_get": return qa.config;
 case "backup_pick_archive": return "D:/合成备份/测试.zip";
 case "backup_inspect": return {createdAt:"2026-12-11",entries:2,totalBytes:256,includeGit:false,workspaceLineageId:"synthetic"};
 case "backup_pick_target": return "D:/合成恢复目录";
 default: throw new Error("Unexpected synthetic IPC: "+command);
 }
}};
const pinia=createPinia();
qa.workspace=useWorkspaceStore(pinia);
qa.workspace.status=status;
qa.workspace.workspaces=[{...status,state:"active"}];
qa.workspace.scan={entries:[],warnings:[],truncated:false};
qa.workspace.viewMode="trash";
qa.workspace.trashItems=structuredClone(qa.trash);
qa.app=useAppStore(pinia);qa.app.initialized=true;
qa.router=createRouter({history:createWebHashHistory(),routes:[
 {path:"/settings",component:Settings},
 {path:"/workspaces",component:Workspaces},
 {path:"/trash",component:{render:()=>h("div",{class:"trash-harness"},[h(Notes)])}},
 {path:"/:pathMatch(.*)*",redirect:"/settings"}
]});
createApp({render:()=>h(RouterView)}).use(pinia).use(qa.router).mount("#app");
</script><style>.trash-harness{width:min(100%,460px);height:100vh;display:flex}.trash-harness>.note-list-pane{width:100%}</style></html>`;
const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [
    {
      name: "settings-trash-test-page",
      transformIndexHtml: { order: "pre", handler: () => html },
    },
  ],
});
let browser;
const results = [];
async function noHorizontalOverflow(page, selector) {
  assert.ok(
    await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    `${selector} horizontal overflow`,
  );
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    "document horizontal overflow",
  );
}
async function stableDialog(page) {
  await page.waitForFunction(() => {
    const overlay = document.querySelector(".dialog-overlay");
    return (
      overlay &&
      !/dialog-(enter|leave)/.test(overlay.className) &&
      getComputedStyle(overlay).opacity === "1"
    );
  });
}
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 800],
    [800, 600],
    [390, 640],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: "Asia/Shanghai",
    });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${server.resolvedUrls.local[0]}#/settings`);
    await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
    const nav = page.locator(".settings-nav");
    assert.equal(await nav.locator(".settings-nav-item").count(), 6);
    assert.equal(await nav.locator("button.settings-nav-item").count(), 5);
    const managementLink = nav.getByRole("link", { name: /^工作区管理与备份/ });
    assert.equal(await managementLink.getAttribute("href"), "#/workspaces");
    assert.ok(await managementLink.evaluate((el) => el.classList.contains("settings-nav-item")));
    await page.keyboard.press("Control+f");
    const search = page.getByRole("searchbox", { name: "搜索设置" });
    assert.ok(
      await search.evaluate(
        (el) =>
          document.activeElement === el &&
          getComputedStyle(el).outlineStyle === "solid" &&
          parseFloat(getComputedStyle(el).outlineWidth) >= 2,
      ),
      "settings search has visible keyboard focus",
    );
    await search.fill("快捷键");
    await page.locator(".settings-results").waitFor();
    await noHorizontalOverflow(page, ".settings-content");
    await page.screenshot({ path: path.join(evidence, `settings-search-${width}.png`) });
    await search.fill("行号");
    await search.press("Enter");
    await page.locator("#code-numbers:focus").waitFor();
    for (const [label, section] of [
      ["外观", "appearance"],
      ["编辑器", "editor"],
      ["快速记录与托盘", "quick-capture"],
      ["Windows 文件关联", "file-association"],
      ["更新与关于", "software-update"],
    ]) {
      const button = nav.getByRole("button", { name: new RegExp(`^${label}`) });
      await button.click();
      await page.locator(`#${section}`).waitFor({ state: "visible" });
      assert.equal(await button.getAttribute("aria-current"), "page");
      assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
      assert.ok(
        await button.evaluate((el) => getComputedStyle(el).boxShadow.includes("inset")),
        "active category has its own marker",
      );
      assert.ok(
        await button.evaluate((el) => document.activeElement === el),
        "category retains keyboard focus",
      );
      await noHorizontalOverflow(page, ".settings-page");
      await noHorizontalOverflow(page, ".settings-sidebar");
      await noHorizontalOverflow(page, ".settings-content");
      assert.equal(
        await page.getByRole("button", { name: /创建备份|从备份恢复|确认永久删除/ }).count(),
        0,
      );
    }
    await nav.getByRole("button", { name: /^快速记录与托盘/ }).click();
    const shortcut = page.getByRole("textbox", { name: "快速记录全局快捷键" });
    await shortcut.fill("Ctrl+Alt+Q");
    await nav.getByRole("button", { name: /^外观/ }).click();
    assert.equal(await shortcut.isVisible(), false);
    await nav.getByRole("button", { name: /^快速记录与托盘/ }).click();
    assert.equal(await shortcut.inputValue(), "Ctrl+Alt+Q");
    await nav.getByRole("button", { name: /^编辑器/ }).click();
    const pairing = page.getByRole("checkbox", { name: "自动配对括号和引号", exact: true });
    await pairing.check();
    assert.ok(
      await page.evaluate(() =>
        qa.calls.some(
          (call) =>
            call.command === "config_update" && call.args.patch.editorAutoPairBrackets === true,
        ),
      ),
    );
    await page.locator(".settings-content").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await nav.getByRole("button", { name: /^外观/ }).click();
    assert.equal(await page.locator(".settings-content").evaluate((el) => el.scrollTop), 0);
    await nav.getByRole("button", { name: /^编辑器/ }).click();
    assert.ok(await pairing.isChecked(), "editor preference survives category navigation");
    await page.screenshot({ path: path.join(evidence, `settings-${width}.png`) });
    await page.evaluate(() => qa.router.push("/settings?section=appearance"));
    await page.locator("#appearance").waitFor({ state: "visible" });
    await page.evaluate(() => qa.router.push("/settings?section=editor"));
    await page.locator("#editor").waitFor({ state: "visible" });
    assert.equal(await page.locator("#appearance").isVisible(), false);

    await nav.locator("button.settings-nav-item").last().focus();
    await page.keyboard.press("Tab");
    assert.ok(
      await managementLink.evaluate(
        (el) => document.activeElement === el && getComputedStyle(el).outlineStyle !== "none",
      ),
      "workspace menu item shows keyboard focus",
    );
    await managementLink.press("Enter");
    await page.locator(".workspace-tabs").waitFor();
    await page.getByRole("button", { name: "工作区管理", exact: true }).click();
    assert.ok(await page.getByRole("button", { name: "重新定位", exact: true }).isVisible());
    await noHorizontalOverflow(page, ".workspace-page");
    await page.screenshot({ path: path.join(evidence, `workspaces-${width}.png`) });
    await page.evaluate(() => qa.router.push("/workspaces?tab=backup"));
    await page.getByRole("button", { name: /从备份恢复/ }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /从备份恢复/ }).click();
    await page.locator(".confirm-box").waitFor();
    assert.ok((await page.locator(".confirm-box").innerText()).includes("尚未选择"));
    assert.ok(
      await page
        .locator(".confirm-box")
        .getByRole("button", { name: "确认恢复", exact: true })
        .isDisabled(),
    );
    await page.locator(".confirm-box").getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(await page.locator(".confirm-box").count(), 0);
    assert.equal(
      await page.evaluate(
        () => qa.calls.filter((call) => call.command === "backup_restore").length,
      ),
      0,
    );

    await page.evaluate(() => qa.router.push("/trash"));
    await page.getByRole("heading", { name: "回收站", exact: true }).waitFor();
    const listActions = page.getByRole("button", { name: "列表操作", exact: true });
    const screenshotSearch = page.getByRole("menuitem", { name: "搜索截图文字", exact: true });
    await listActions.click();
    await page.getByRole("menuitem", { name: "刷新工作区" }).waitFor();
    assert.equal(await screenshotSearch.count(), 0, "trash has no screenshot search entry");
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      qa.workspace.viewMode = "folder";
    });
    await listActions.click();
    await screenshotSearch.click();
    await page.getByRole("textbox", { name: "截图关键词" }).waitFor();
    await page.evaluate(() => {
      qa.workspace.viewMode = "recovery";
    });
    await page.getByRole("textbox", { name: "截图关键词" }).waitFor({ state: "hidden" });
    await listActions.click();
    await page.getByRole("menuitem", { name: "刷新工作区" }).waitFor();
    assert.equal(await screenshotSearch.count(), 0, "recovery has no screenshot search entry");
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      qa.workspace.viewMode = "folder";
    });
    await listActions.click();
    await screenshotSearch.waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("textbox", { name: "截图关键词" }).count(), 0);
    await page.evaluate(() => {
      qa.workspace.viewMode = "trash";
    });
    const empty = page.getByRole("button", { name: "清空回收站", exact: true });
    await empty.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await stableDialog(page);
    const confirmation = await dialog.innerText();
    assert.ok(confirmation.includes("2"), "confirmed trash count");
    assert.ok(
      confirmation.includes("隔离测试库 A") || confirmation.includes("D:/隔离合成笔记"),
      "confirmed workspace",
    );
    await noHorizontalOverflow(page, ".dialog");
    await page.screenshot({ path: path.join(evidence, `trash-${width}.png`) });
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.evaluate(() => qa.calls.filter((call) => call.command === "trash_empty").length),
      0,
    );
    await empty.click();
    await dialog.waitFor();
    if (width === 1280) {
      await page.evaluate(() => qa.trash.push(qa.entry("arrived-after-confirmation")));
    }
    await dialog.getByRole("button", { name: /确认清空|永久清空|清空回收站/ }).click();
    if (width === 1280) {
      await page.waitForFunction(() => qa.workspace.trashItems.length === 1);
      assert.deepEqual(
        await page.evaluate(
          () => qa.calls.find((call) => call.command === "trash_empty").args.trashIds,
        ),
        ["first", "second"],
      );
      await dialog.waitFor({ state: "hidden" });
      await empty.click();
      await dialog.getByRole("button", { name: /确认清空|永久清空|清空回收站/ }).click();
    }
    await page.getByRole("heading", { name: "回收站为空", exact: true }).waitFor();
    assert.ok(await empty.isDisabled());
    assert.equal(
      await page.evaluate(() => qa.calls.filter((call) => call.command === "trash_empty").length),
      width === 1280 ? 2 : 1,
    );
    assert.deepEqual(errors, []);
    results.push({
      viewport: `${width}x${height}`,
      settingsCategories: 5,
      settingsSearchFocus: true,
      shortcutPreserved: true,
      deepLinks: true,
      backupCancelNoWrite: true,
      trashCancelNoWrite: true,
      trashConfirmedEmpty: true,
      overflow: false,
    });
    await page.close();
    console.log(`PASS Settings / workspace / trash ${width}×${height}`);
  }
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

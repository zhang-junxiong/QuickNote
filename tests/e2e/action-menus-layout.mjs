import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Real Vue, Pinia and CodeMirror in Edge. No native app, disk-backed notes,
// credentials, external requests or OS clipboard. Run from the repository root
// with node tests/e2e/action-menus-layout.mjs.
const evidence = path.resolve("src-tauri/target/action-menus-ui-qa");
await fs.mkdir(evidence, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<div id="app"></div><script type="module">
import {createApp,h,nextTick} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {createMemoryHistory,createRouter} from 'vue-router';
import MainWindow from '/src/features/notes/MainWindow.vue';
import ToastHost from '/src/components/feedback/ToastHost.vue';
import {useWorkspaceStore} from '/src/stores/workspace.ts';
import {useNoteSessionStore} from '/src/stores/note-session.ts';
import {useAppStore} from '/src/stores/app.ts';
import '/src/styles/tokens.css';
import '/src/styles/base.css';
const active={id:'qa-a',root:'D:/笔记',name:'个人笔记',state:'active',configured:true,exists:true};
const body=['# 产品设计周记','','本周重点是让写作更轻松。打开一篇笔记后，先看到内容，再选择需要的工具。','','## 本周进展','','- 调整了文档导航，常用操作更容易找到。','- 整理了会议纪要和访谈记录，补上相关链接。','- 在不同大小的窗口里检查阅读和编辑体验。','','## 下周计划','','1. 约两位同事试用新的编辑界面。','2. 记录反馈，优先解决影响日常写作的问题。','','## 一点想法','','减少重复操作，把更多空间留给正文。','','| 模块 | 状态 |','| --- | --- |','| 交互核对 | 已完成 |','','月底回顾时核对进展。',''].join('\n');
const paths=['工作/产品设计周记.md','工作/周三会议纪要.md','工作/项目计划.md','阅读/读书清单.md','旅行手记.md'];
const notes=paths.map((relativePath,i)=>({relativePath,title:relativePath.split('/').at(-1).slice(0,-3),size:[574,331,3608,1500,825][i],pinned:i===2,lastOpenedAt:i<3?'2026-12-1'+(2-i)+'T06:30:00Z':null,modifiedAt:'2026-12-'+String(12-i).padStart(2,'0')+'T0'+(6-i)+':30:00Z'}));
const config={theme:'light',editorFontSize:16,sidebarCollapsed:false,noteListCollapsed:false,editorFormatShortcuts:{},quickCaptureShortcut:'Ctrl+Shift+N'};
window.qa={unexpected:[],body,path:paths[0]};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command,args={})=>{
 switch(command){
 case 'plugin:event|listen':return 1;
 case 'plugin:event|unlisten':case 'note_mark_opened':case 'recovery_get':return null;
 case 'sync_local_overview':return {kind:'unbound',lastSuccess:null,failed:false};
 case 'workspace_get_status':return active;
 case 'workspace_list':return [active];
 case 'workspace_scan':return {root:active.root,entries:['工作','阅读'].map(relativePath=>({relativePath,name:relativePath,isDir:true,size:0,modifiedAt:null})),warnings:[],truncated:false};
 case 'trash_list': case 'recovery_list':case 'open_note_links_take':case 'note_history_list':return [];
 case 'note_list':return notes;
 case 'note_preview_prefix':return body;
 case 'note_read':case 'note_stat':return {relativePath:args.relativePath,content:body,exists:true,revision:'r1',modifiedAt:null};
 case 'config_get':return config;
 case 'config_update':return Object.assign(config,args.patch);
 case 'system_shortcut_status':return {accelerator:'Ctrl+Shift+N',registered:true,error:null};
 case 'system_default_apps_prompt':return false;
 default:qa.unexpected.push(command);throw Error('Unexpected synthetic IPC: '+command);
 }
}};
const pinia=createPinia();setActivePinia(pinia);
qa.workspace=useWorkspaceStore(pinia);qa.session=useNoteSessionStore(pinia);qa.app=useAppStore(pinia);
qa.app.initialized=true;qa.workspace.status=active;qa.workspace.workspaces=[active];
const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',component:MainWindow},{path:'/:pathMatch(.*)*',component:{render:()=>h('div')}}]});
await router.push('/');await router.isReady();
createApp({render:()=>[h(MainWindow),h(ToastHost)]}).use(pinia).use(router).mount('#app');
await nextTick();qa.ready=true;
</script><style>html,body,#app{height:100%;margin:0}</style></html>`;

const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: true, hmr: false },
  plugins: [
    { name: "action-menus-test", transformIndexHtml: { order: "pre", handler: () => html } },
  ],
});

function trigger(scope, name) {
  return scope.locator('.action-menu-trigger[aria-label="' + name + '"]');
}
function popup(page) {
  return page.locator('.action-menu-popup[role="menu"]');
}
function item(page, text) {
  return popup(page).locator('button[role^="menuitem"]').filter({ hasText: text });
}
async function closed(page) {
  await popup(page).waitFor({ state: "detached" });
  assert.equal(await page.locator('[role="menu"]').count(), 0);
}
async function openMenu(page, scope, name) {
  const button = trigger(scope, name);
  await button.click();
  const menu = popup(page);
  await menu.waitFor({ state: "visible" });
  assert.equal(await menu.count(), 1);
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  const bounds = await menu.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const above = document.elementFromPoint(r.x + 13, r.y + 13);
    return {
      inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      front: node.contains(above),
      fits: node.scrollWidth <= node.clientWidth + 1,
    };
  });
  assert.deepEqual(bounds, { inside: true, front: true, fits: true }, name + " popup is clipped");
  return menu;
}

async function check(page, width, height) {
  const tools = page.locator(".topbar"),
    bar = page.locator(".editor-toolbar");
  const sidebar = page.locator(".sidebar"),
    list = page.locator("#note-list");
  const shot = async (name) =>
    page.screenshot({ path: path.join(evidence, name + "-" + width + ".png") });
  const body = page.locator('.cm-content[contenteditable="true"]');
  const pane = async (name) => {
    if (width <= 700)
      await page
        .getByRole("navigation", { name: "窄窗口面板" })
        .getByRole("button", { name, exact: true })
        .click();
  };
  await page.waitForFunction(() => window.qa?.ready && window.qa.workspace.notes.length === 5);
  if (width === 390)
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await pane("笔记");
  await list.locator(".note-item").filter({ hasText: "产品设计周记" }).click();
  await body.waitFor();
  await page.waitForFunction(
    () => window.qa.session.path === window.qa.path && !window.qa.session.loading,
  );
  await page.locator(".cm-line").filter({ hasText: "本周重点" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(2, 2);
  await page.waitForFunction(() => !!document.querySelector(".statusbar"));
  const geometry = await page.evaluate(() => {
    const rect = (name) => document.querySelector(name).getBoundingClientRect();
    const toolbar = rect(".editor-toolbar"),
      editor = rect(".cm-editor");
    return {
      width: innerWidth,
      height: innerHeight,
      toolbarHeight: Math.round(toolbar.height),
      toolbarOverflow:
        document.querySelector(".editor-toolbar").scrollWidth -
        document.querySelector(".editor-toolbar").clientWidth,
      editorTop: Math.round(editor.top),
      editorHeight: Math.round(editor.height),
      overflow: document.documentElement.scrollWidth - innerWidth,
      topbarOverflow:
        document.querySelector(".topbar").scrollWidth -
        document.querySelector(".topbar").clientWidth,
    };
  });
  assert.ok(geometry.toolbarHeight <= 52, JSON.stringify(geometry));
  assert.ok(geometry.editorTop <= (width > 700 ? 165 : 195), JSON.stringify(geometry));
  assert.ok(geometry.editorHeight >= height - geometry.editorTop - 48, JSON.stringify(geometry));
  assert.ok(geometry.overflow <= 1 && geometry.topbarOverflow <= 1, JSON.stringify(geometry));
  assert.ok(
    geometry.toolbarOverflow <= 1,
    "All menus should fit before any horizontal scroll: " + JSON.stringify(geometry),
  );
  await closed(page);
  await shot("normal");

  // Opening a second menu dismisses the previous one. No invisible role=menu
  // may linger, as that blocks the editor's normal keyboard handlers.
  await openMenu(page, bar, "插入");
  await shot("insert");
  await openMenu(page, tools, "工具");
  assert.equal(await trigger(bar, "插入").getAttribute("aria-expanded"), "false");
  assert.equal(await item(page, "Wiki").count(), 1);
  assert.equal(await item(page, "AI").count(), 1);
  await tools.locator(".brand-mark").click();
  await closed(page);

  const insert = trigger(bar, "插入");
  await insert.focus();
  await page.keyboard.press("Enter");
  await popup(page).waitFor();
  const focusedIndex = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.action-menu-popup[role="menu"] button[role^="menuitem"]:enabled',
        ),
      ].indexOf(document.activeElement),
    );
  await page.waitForFunction(() =>
    document.activeElement?.matches('.action-menu-popup button[role^="menuitem"]'),
  );
  assert.equal(await focusedIndex(), 0);
  await page.keyboard.press("ArrowDown");
  assert.equal(await focusedIndex(), 1);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focusedIndex(), 0);
  await page.keyboard.press("Escape");
  await closed(page);
  assert.equal(await insert.evaluate((el) => el === document.activeElement), true);
  await page.locator(".cm-line").filter({ hasText: "约两位同事" }).click();
  await page.waitForFunction(() =>
    document.querySelector(".paragraph-style > span")?.textContent.includes("有序列表"),
  );
  assert.ok(
    await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    "The longer list style must leave the last menu visible",
  );
  // Real selection, no direct manipulation of CodeMirror's state.
  await page
    .locator(".cm-line")
    .filter({ hasText: "本周重点" })
    .click({ position: { x: 5, y: 7 } });
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  await openMenu(page, bar, "插入");
  await item(page, "链接").first().click();
  const picker = page.getByRole("dialog", { name: "插入链接", exact: true });
  await picker.waitFor();
  await closed(page);
  assert.equal(await picker.getByLabel("显示文字").inputValue(), "本周重点");
  await picker.getByRole("button", { name: "取消" }).click();
  await picker.waitFor({ state: "hidden" });
  await body.focus();
  await page.keyboard.press("Control+End");
  await openMenu(page, bar, "插入");
  await item(page, "表格").first().click();
  const table = page.getByRole("dialog", { name: "插入表格", exact: true });
  await table.waitFor();
  await table.getByRole("button", { name: "取消" }).click();
  await table.waitFor({ state: "hidden" });
  const cell = page.locator('.cm-table-cell[data-row="1"][data-col="0"]');
  await cell.waitFor();
  await cell.focus();
  await cell.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  await openMenu(page, bar, "插入");
  await item(page, "链接").first().click();
  await picker.waitFor();
  assert.equal(await picker.getByLabel("显示文字").inputValue(), "交互核对");
  await picker.getByRole("button", { name: "取消" }).click();
  await picker.waitFor({ state: "hidden" });
  await body.focus();
  await page.keyboard.press("Control+Home");
  await openMenu(page, bar, "视图");
  await item(page, "专注").click();
  await page.locator(".cm-editor.qn-writing-focus").waitFor();
  await closed(page);
  await body.focus();
  await page.keyboard.press("F8");
  await page.locator(".cm-editor.qn-writing-focus").waitFor({ state: "detached" });
  await openMenu(page, bar, "视图");
  await item(page, "大纲").click();
  await page.locator(".document-outline").waitFor();
  if (width >= 1024) await sidebar.getByRole("group", { name: "文件夹树" }).waitFor();
  await page.getByRole("button", { name: width >= 1024 ? "关闭大纲" : "返回文件夹" }).click();
  await pane("正文");
  await openMenu(page, bar, "更多");
  await item(page, /帮助|使用说明/).click();
  const help = page.getByRole("dialog", { name: "编辑使用说明" });
  await help.waitFor();
  await page.keyboard.press("Escape");
  await help.waitFor({ state: "hidden" });
  await openMenu(page, page.locator("#note-editor"), "文档");
  await shot("document");
  await item(page, "历史版本").click();
  const history = page.getByRole("dialog", { name: "笔记历史版本" });
  await history.waitFor();
  await history.getByRole("button", { name: "关闭", exact: true }).last().click();
  await history.waitFor({ state: "hidden" });
  await closed(page);

  await pane("导航");
  await openMenu(page, sidebar, "更多");
  await shot("sidebar");
  await item(page, "回收站").click();
  await page.waitForFunction(() => window.qa.workspace.viewMode === "trash");
  await list.waitFor();
  await pane("导航");
  await sidebar.locator('[title="全部笔记"]').click();
  await list.waitFor();
  await openMenu(page, list, "列表操作");
  assert.equal(await item(page, "搜索截图文字").count(), 1);
  await page.keyboard.press("Escape");
  await closed(page);
  await pane("正文");
  await body.focus();
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox", { name: "按文件名或路径查找笔记" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[role="dialog"][aria-modal="true"]'));
  assert.equal(await page.evaluate(() => window.qa.session.content === window.qa.body), true);
  assert.deepEqual(await page.evaluate(() => window.qa.unexpected), []);
  return {
    ...geometry,
    keyboard: true,
    selection: true,
    table: true,
    view: true,
    document: true,
    sidebar: true,
    shortcuts: true,
  };
}

let browser;
const results = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 820],
    [960, 640],
    [800, 600],
    [390, 640],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: "Asia/Shanghai",
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    try {
      await page.goto(server.resolvedUrls.local[0]);
      const result = await check(page, width, height);
      assert.deepEqual(errors, []);
      results.push(result);
      console.log("PASS", result);
    } catch (error) {
      await page
        .screenshot({ path: path.join(evidence, "failure-" + width + ".png") })
        .catch(() => {});
      console.log({
        width,
        errors,
        diagnostics: await page
          .evaluate(() => ({
            unexpected: window.qa?.unexpected,
            active: document.activeElement?.outerHTML.slice(0, 160),
            menu: document.querySelector('[role="menu"]')?.innerText,
          }))
          .catch(() => null),
      });
      throw error;
    } finally {
      await page.close();
    }
  }
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

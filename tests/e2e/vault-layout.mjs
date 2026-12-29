import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
const folder = path.resolve("src-tauri/target/vault-ui-qa");
// Use only in-memory fixtures and synthetic IPC. Do not log request bodies,
// touch the system clipboard or drive an installed QuickNote instance.
// Run from the repository root with node tests/e2e/vault-layout.mjs.
await fs.mkdir(folder, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<div id="app"></div><script type="module">
import {createApp,h,nextTick} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {createMemoryHistory,createRouter} from 'vue-router';
import MainWindow from '/src/features/notes/MainWindow.vue';
import {useWorkspaceStore} from '/src/stores/workspace.ts';
import {useAppStore} from '/src/stores/app.ts';
import '/src/styles/tokens.css';import '/src/styles/base.css';
const workspace={id:'qa-a',name:'合成笔记',root:'D:/Synthetic/VaultQA/离线笔记',configured:true,exists:true,state:'active'};
const config={theme:'light',editorFontSize:15,sidebarCollapsed:false,noteListCollapsed:false,editorFormatShortcuts:{},quickCaptureShortcut:'Ctrl+Shift+N'};
const qa=window.qa={unexpected:[],touches:0,overlaps:0};

qa.advance=()=>{const instant=Date.now();Date.now=()=>instant+16000};
let entries, touching=false,revision=0;
const view=()=>({sessionId:'synthetic-'+(++revision),entries:entries.map(({id,title,username})=>({id,title,username}))});
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command,args={})=>{
 const inp=args.input;
 if(inp?.sessionId && inp.sessionId!=='synthetic-'+revision)throw Error('Outdated session');
 if(command.startsWith('vault_')&&command!=='vault_lock'){
   if(inp.workspaceId!==workspace.id||inp.expectedWorkspaceRoot!==workspace.root)throw Error('Unexpected scope');
   if(touching){qa.overlaps++;throw {code:'GIT_REPOSITORY_BUSY',message:'busy'};}
 }
 switch(command){
 case 'plugin:event|listen':return 1;
 case 'plugin:event|unlisten':return null;
 case 'agent_status':return null;
 case 'sync_local_overview':return {kind:'unbound',lastSuccess:null,failed:false};
 case 'workspace_get_status':return workspace;
 case 'workspace_list':return [workspace];
 case 'workspace_scan':return {root:workspace.root,entries:[],truncated:false,warnings:[]};
 case 'trash_list':case 'open_note_links_take':case 'recovery_list':case 'note_list':return [];
 case 'config_get':return config;
 case 'config_update':return Object.assign(config,args.patch);
 case 'system_shortcut_status':return {accelerator:'Ctrl+Shift+N',registered:true,error:null};
 case 'system_default_apps_prompt':return false;
 case 'vault_status':return {exists:!!entries,selective:false};
 case 'vault_create':entries=[];return view();
 case 'vault_unlock':return view();
 case 'vault_lock':case 'vault_copy':return;
 case 'vault_touch':
  qa.touches++;touching=true;
  await new Promise(resolve=>setTimeout(resolve,200));
  touching=false;
  if(qa.touches===2)throw {code:'GIT_REPOSITORY_BUSY',message:'busy'};
  return;
 case 'vault_read':return {notes:entries[0].notes};
 case 'vault_reveal':return {secret:entries[0].secret};
 case 'vault_upsert':entries=[{...inp,id:'a',secret:inp.secret||entries[0].secret}];return view();
 case 'vault_delete':entries=[];return view();
 default:qa.unexpected.push(command);throw Error('Unexpected synthetic IPC');
 }
}};
const pinia=createPinia();setActivePinia(pinia);
const store=useWorkspaceStore(pinia);store.status=workspace;store.workspaces=[workspace];
useAppStore(pinia).initialized=true;
const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',component:MainWindow},{path:'/:pathMatch(.*)*',component:{render:()=>h('div')}}]});
await router.push('/');await router.isReady();
createApp(MainWindow).use(pinia).use(router).mount('#app');
await nextTick();qa.ready=true;
</script><style>html,body,#app{height:100%;margin:0}</style></html>`;
const server = await createServer({
  cacheDir: path.join(folder, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [{ name: "vault-qa", transformIndexHtml: { order: "pre", handler: () => html } }],
});
let browser;
let page;
const results = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 800],
    [800, 600],
    [390, 640],
    [853, 480],
  ]) {
    page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => window.qa?.ready);
    const button = (name) => page.getByRole("button", { name, exact: true });
    if (width <= 700) await button("导航").click();
    const viewport = async () =>
      assert.equal(
        await page.locator(".dialog-body").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        true,
      );
    if (width === 853)
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await button("密码保险库").click();
    await button("创建保险库").waitFor();
    assert.ok(await page.locator(".app-shell").evaluate((el) => el.inert));
    const closeButton = page.locator(".dialog-header button");
    await closeButton.focus();
    await page.keyboard.press("Shift+Tab");
    assert.ok(await button("创建保险库").evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Tab");
    assert.ok(await closeButton.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Control+s");
    await viewport();
    await page.screenshot({ path: path.join(folder, "create-" + width + ".png") });
    await page.getByLabel("主密码", { exact: true }).fill("合成数据示范2026-y");
    await page.getByLabel("主密码", { exact: true }).press("Enter");
    const repeat = page.getByLabel("确认主密码", { exact: true });
    assert.ok(await repeat.evaluate((el) => document.activeElement === el));
    await repeat.fill("合成数据示范2026-y");
    await repeat.press("Enter");
    await button("新建条目").click();
    await page.getByLabel("名称", { exact: true }).fill("合成测试环境");
    await page.getByLabel("账号（可选）", { exact: true }).fill("Demo Account");
    const secret = page.getByLabel("密码或 API Key", { exact: true });
    await secret.fill("合成数据-别当密钥\n22222");
    assert.equal(await secret.evaluate((el) => getComputedStyle(el).webkitTextSecurity), "disc");
    await page.getByLabel("备注（可选）", { exact: true }).fill("合成演示备注");
    await viewport();
    await page.screenshot({ path: path.join(folder, "edit-" + width + ".png") });
    assert.ok(
      await button("保存").evaluate((el) => {
        const box = el.getBoundingClientRect();
        const dialog = el.closest(".dialog-body").getBoundingClientRect();
        return box.top >= dialog.top && box.bottom <= dialog.bottom;
      }),
      "Save should fit in the initial viewport at " + width,
    );
    await button("保存").click();
    await button("显示").waitFor();
    assert.equal(
      await page
        .locator(".vault")
        .innerText()
        .then((t) => t.includes("合成数据-别当密钥")),
      false,
    );
    await viewport();
    await page.screenshot({ path: path.join(folder, "browse-" + width + ".png") });
    await page.evaluate(() => qa.advance());
    await button("显示").click();
    await button("隐藏").waitFor();
    assert.ok((await page.locator(".reveal code").innerText()) === "合成数据-别当密钥\n22222");
    assert.ok(
      await page.locator(".vault").evaluate((dialog) => {
        const selection = document.getSelection();
        selection.selectAllChildren(dialog);
        const blocked = ["copy", "cut", "dragstart"].every(
          (name) => !dialog.dispatchEvent(new Event(name, { bubbles: true, cancelable: true })),
        );
        selection.selectAllChildren(dialog.querySelector(".entry-name"));
        const normal = dialog.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true }));
        selection.removeAllRanges();
        return blocked && normal;
      }),
    );
    await button("复制").click();
    assert.equal(await page.locator(".reveal").count(), 0);
    await button("编辑").click();
    assert.equal(await secret.inputValue(), "");
    assert.equal(
      await page.getByLabel("备注（可选）", { exact: true }).inputValue(),
      "合成演示备注",
    );
    await page.evaluate(() => qa.advance());
    await secret.focus();
    await page.keyboard.press("Control+f");
    assert.ok(await secret.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Control+s");
    await button("显示").waitFor();
    assert.ok(await page.evaluate(() => qa.overlaps === 0 && qa.touches >= 2));
    await button("锁定").click();
    await button("解锁").waitFor();
    assert.equal(
      await page
        .locator(".vault")
        .innerText()
        .then((t) => t.includes("Demo Account")),
      false,
    );
    await page.getByLabel("主密码", { exact: true }).fill("合成数据示范2026-y");
    await button("解锁").click();
    await button("删除").click();
    await button("确认删除").click();
    await page.getByText(/保险库为空/).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".vault").waitFor({ state: "hidden" });
    assert.ok(await page.locator(".app-shell").evaluate((el) => !el.inert));
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => qa.unexpected), []);
    results.push({
      width,
      height,
      scope:
        "Real Edge MainWindow and VaultDialog. Fake IPC only. No real files, clipboard or passwords.",
      create: true,
      mask: true,
      reveal: true,
      lock: true,
      save: true,
      delayedAndBusyTouch: true,
      keyboardAndFocusIsolation: true,
      delete: true,
      errors: [],
    });
    await page.close();
    page = null;
    console.log("PASS", width, height);
  }
  await fs.writeFile(path.join(folder, "results.json"), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

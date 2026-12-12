// Real TeamDirectorySync in Edge with all IPC simulated. Never connect an account.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const out = path.resolve("src-tauri/target/ux-qa");
await fs.mkdir(out, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<div id="app" style="overflow:auto;height:100vh;padding:12px"></div>
<script type="module">
import {createApp,h} from "vue";
import {createRouter,createMemoryHistory} from "vue-router";
import {createPinia} from "pinia";
import Team from "/src/features/sync/TeamDirectorySync.vue";
import {useWorkspaceStore} from "/src/stores/workspace.ts";
import "/src/styles/base.css";
import "/src/styles/tokens.css";
const data = {id:"binding",accountId:"account",accountLogin:"alice",owner:"team",repository:"notes",
repositoryId:"123",branch:"main",remoteDirectory:"members/alice",remoteUrl:"https://gitee.com/example/notes.git"};
const path="设计/会议记录.md";
const copy="设计/会议记录-云端副本-ebe1230000.md";
const names=[path,"图表/示例#1.png","上周/周报.md"];
const changes=names.map((path,i)=>({path,kind:i===2?"delete-modify":"conflict",direction:"both",oldPath:null,isBinary:i===1}));
window.qa={calls:[]};
window.__TAURI_INTERNALS__={invoke:async(cmd,args={})=>{
  qa.calls.push(cmd);
  if(cmd==="cloud_list_accounts") return [{id:"account",provider:"gitee",login:"alice",status:"active"}];
  if(cmd==="system_flush_quick_window") return true;
  if(cmd==="team_sync_preview") {
    if(!args.decisions) return {revision:"A",canExecute:false,localChanges:[],remoteChanges:[],conflicts:changes,
    details:names.map((path,i)=>({path,protected:false,localId:"1111111111",remoteId:i===2?null:"2222222222",
      localText:i===0?"周四讨论季度规划。":null,remoteText:i===0?"周四讨论团队分工。":null}))};
    qa.reviewed=args.decisions;
    return {revision:"B",canExecute:true,localChanges:[{path:copy,kind:"added"}],remoteChanges:[{path:copy,kind:"added"}],conflicts:[],
      resolutions:args.decisions.choices.map(c=>({...c,copy:c.choice==="both"?copy:null}))};
  }
  throw Error(cmd);
}};
const pinia=createPinia();
const workspace=useWorkspaceStore(pinia);
workspace.status={configured:true,exists:true,id:"demo",root:"D:/演示/笔记"};
const router=createRouter({history:createMemoryHistory(),routes:[{path:"/",component:Team}]});
await router.push("/");
createApp({render:()=>h(Team,{binding:data})}).use(pinia).use(router).mount("#app");
</script></html>`;
const server = await createServer({
  cacheDir: path.join(out, "cache-team"),
  server: { host: "127.0.0.1", port: 0, hmr: false },
  plugins: [{ name: "team-review", transformIndexHtml: { order: "pre", handler: () => html } }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const width of [1180, 800, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(7000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    if (width === 390)
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    const btn = (name) => page.getByRole("button", { name, exact: true });
    await btn("预览团队同步").click();
    const selects = page.locator(".conflicts select");
    await selects.first().waitFor();
    assert.equal(await selects.count(), 3);
    assert(await btn("预览处理结果").isDisabled());
    for (const [i, pick] of ["both", "remote", "local"].entries())
      await selects.nth(i).selectOption(pick);
    await page.locator(".conflicts").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: path.join(out, "team-" + width + ".png") });
    const size = await page.locator("#app").evaluate((el) => [el.clientWidth, el.scrollWidth]);
    assert(size[1] <= size[0] + 1, JSON.stringify(size));
    await btn("预览处理结果").click();
    await page.locator(".resolution-summary").waitFor();
    const selection = await page.evaluate(() => qa.reviewed);
    assert.equal(selection.originalRevision, "A");
    assert.deepEqual(
      selection.choices.map((c) => c.choice),
      ["both", "remote", "local"],
    );
    assert((await page.locator(".resolution-summary").innerText()).includes("云端副本"));
    await btn("确认变更").click();
    await page.getByRole("dialog").waitFor();
    await btn("取消").click();
    assert(!(await page.evaluate(() => qa.calls)).includes("team_sync_execute"));
    console.log("PASS", width, "团队冲突复核和取消");
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}

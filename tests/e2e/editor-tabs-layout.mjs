import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Real EditorPane, CodeMirror, Pinia and Edge. IPC uses only in-memory synthetic
// workspaces; no QuickNote process, credentials, user files or installer is used.
// Run: node tests/e2e/editor-tabs-layout.mjs
const evidence = path.resolve("src-tauri/target/editor-tabs-ui-qa");
await fs.mkdir(evidence, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<div id="app"></div><script type="module">
import {createApp,nextTick} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import EditorPane from '/src/features/editor/EditorPane.vue';
import {useWorkspaceStore} from '/src/stores/workspace.ts';
import {useNoteSessionStore} from '/src/stores/note-session.ts';
import {useAppStore} from '/src/stores/app.ts';
import '/src/styles/tokens.css';import '/src/styles/base.css';
const longName='中文长文件名与同名笔记的工作区归属验证'.repeat(4);
const notePath='Inbox/'+longName+'.md';
const statuses=['a','b'].map((id)=>({id:'qa-'+id,name:'隔离工作区'+id.toUpperCase(),root:'D:/Synthetic/Tabs/'+id,configured:true,exists:true,state:'active'}));
const documents=new Map();const drafts=new Map();
for(const status of statuses) for(const relativePath of [notePath,'Inbox/另一篇.md']) {
 const key=status.id+':'+relativePath;
 documents.set(key,{relativePath,content:'# 合成笔记 '+status.name+'\n\n原始正文。',revision:'r1',modifiedAt:null});
}
let active=statuses[1];let revision=1;
window.qa={calls:[],unexpected:[],notePath,documents,failWrites:false,statuses};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command,args={})=>{
 qa.calls.push({command,args});
 const id=args.workspaceId??active.id;const key=id+':'+args.relativePath;
 switch(command){
 case 'plugin:event|listen':return 1;
 case 'plugin:event|unlisten':return null;
 case 'workspace_get_status':return active;
 case 'workspace_list':return statuses;
 case 'workspace_switch':active=statuses.find(s=>s.id===args.workspaceId);return active;
 case 'workspace_scan':return {entries:[],warnings:[],truncated:false};
 case 'trash_list':case 'open_note_links_take':return [];
 case 'recovery_list':return [...drafts.values()];
 case 'recovery_get':return drafts.get(key)??null;
 case 'recovery_put':drafts.set(key,args);return null;
 case 'recovery_delete':drafts.delete(key);return null;
 case 'note_mark_opened':return null;
 case 'note_list':return [...documents].filter(([k])=>k.startsWith(id+':')).map(([,d])=>({relativePath:d.relativePath,title:d.relativePath.split('/').at(-1).slice(0,-3),modifiedAt:null,size:d.content.length,pinned:false,lastOpenedAt:null}));
 case 'note_read':return structuredClone(documents.get(key));
 case 'note_stat':
  if (!documents.has(key)) throw {code:'NOTE_NOT_FOUND',message:'合成文件已移走'};
  return {...documents.get(key),exists:true};
 case 'note_write':{
  if(qa.failWrites) throw {code:'IO_ERROR',message:'合成保存失败，保留草稿',retryable:true};
  if(args.expectedWorkspaceRoot!==statuses.find(s=>s.id===id)?.root)throw new Error('Wrong workspace root');
  if(args.expectedRevision!==documents.get(key)?.revision)throw new Error('Wrong revision');
  const next={relativePath:args.relativePath,content:args.content,revision:'r'+(++revision),modifiedAt:null};documents.set(key,next);return structuredClone(next);
 }
 case 'config_get':return {theme:'light',editorFontSize:15,editorFormatShortcuts:{},quickCaptureShortcut:'Ctrl+Shift+N'};
 default:qa.unexpected.push(command);throw new Error('Unexpected synthetic IPC: '+command);
 }
}};
const pinia=createPinia();setActivePinia(pinia);
qa.workspace=useWorkspaceStore(pinia);qa.session=useNoteSessionStore(pinia);qa.app=useAppStore(pinia);
qa.app.initialized=true;qa.workspace.status=active;qa.workspace.workspaces=statuses;
for(const [id,p] of [['qa-a',notePath],['qa-a','Inbox/另一篇.md'],['qa-b',notePath]]) {
 if(qa.workspace.currentWorkspaceId!==id)await qa.workspace.switchWorkspace(id);
 await qa.session.open(p,id);qa.workspace.selectNote(p);
}
createApp(EditorPane).use(pinia).mount('#app');await nextTick();qa.ready=true;
</script><style>html,body,#app{height:100%;margin:0}#app{display:flex;min-width:0}#app>.editor-pane{width:100%;min-width:0}</style></html>`;
const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [{ name: "editor-tabs-qa", transformIndexHtml: { order: "pre", handler: () => html } }],
});
let browser;
const results = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 800],
    [800, 600],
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
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => window.qa?.ready);
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    assert.equal(await page.locator(".doc-tab-item").count(), 3);
    const tab = (owner, other = false) =>
      page
        .locator(".doc-tab-item")
        .filter({ has: page.locator(".doc-tab-ws", { hasText: owner }) })
        .filter({
          has: page.locator(".doc-tab-label", { hasText: other ? "另一篇" : "中文长文件名" }),
        });
    const selected = async (id, other = false) => {
      await page.waitForFunction(
        ({ id, other }) =>
          qa.session.workspaceId === id &&
          qa.workspace.currentWorkspaceId === id &&
          qa.session.path === (other ? "Inbox/另一篇.md" : qa.notePath),
        { id, other },
      );
    };
    const type = async (text) => {
      const input = page.locator('.cm-content[contenteditable="true"]');
      await input.click();
      await input.press("Control+End");
      await page.keyboard.insertText(text);
      await page.waitForFunction((text) => qa.session.content.includes(text), text);
    };
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const assertSourceVisible = async (item) => {
      const badge = item.locator(".doc-tab-ws");
      assert.ok(
        await badge.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const title = el.parentElement.getBoundingClientRect();
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            box.left >= title.left &&
            box.right <= title.right + 1
          );
        }),
        `Workspace badge clipped at ${width}px: ${await badge.textContent()}`,
      );
    };
    for (const item of await page.locator(".doc-tab-item").all()) {
      await assertSourceVisible(item);
      assert.ok(await item.locator(".doc-tab-close").isVisible());
      assert.ok(
        await item.evaluate((el) => {
          const c = el.querySelector(".doc-tab-close").getBoundingClientRect();
          const p = el.parentElement.getBoundingClientRect();
          return c.width >= 24 && c.height >= 24 && c.left >= p.left && c.right <= p.right + 1;
        }),
      );
    }
    assert.ok(
      await page
        .locator(".doc-tab-item.active")
        .evaluate((el) => getComputedStyle(el).boxShadow.includes("inset")),
    );
    await page.screenshot({ path: path.join(evidence, `tabs-${width}.png`) });
    const prefix = "研发中心共享文档工作区";
    const notePath = await page.evaluate(() => qa.notePath);
    await page.evaluate((prefix) => {
      qa.workspace.workspaces = qa.statuses.map((s) => ({ ...s, name: prefix + s.name.at(-1) }));
    }, prefix);
    for (const owner of ["A", "B"]) {
      const item = tab(new RegExp(`….*${owner}$`));
      await assertSourceVisible(item);
      const label = `${prefix}${owner} · ${notePath}`;
      assert.equal(await item.getByRole("tab", { name: label, exact: true }).count(), 1);
      assert.equal(
        await item.getByRole("button", { name: "关闭 " + label, exact: true }).count(),
        1,
      );
    }
    await page.screenshot({ path: path.join(evidence, `long-sources-${width}.png`) });
    await page.evaluate(() => {
      qa.workspace.workspaces = qa.statuses.map((s) => ({ ...s, name: "工作笔记" }));
    });
    const badges = await page.locator(".doc-tab-ws").allTextContents();
    assert.notEqual(badges[0], badges[2]);
    for (const id of ["a", "b"]) {
      const name = `工作笔记（D:/Synthetic/Tabs/${id}） · ${notePath}`;
      assert.equal(await page.getByRole("tab", { name, exact: true }).count(), 1);
    }
    await page.evaluate(() => (qa.workspace.workspaces = qa.statuses));
    await type(" B_保留");
    await tab("隔离工作区A").getByRole("tab").click();
    await selected("qa-a");
    assert.ok(
      await page.evaluate(() => qa.documents.get("qa-b:" + qa.notePath).content.includes("B_保留")),
    );
    await type(" A_保留");
    await tab("隔离工作区A", true).getByRole("tab").click();
    await selected("qa-a", true);
    await tab("隔离工作区A").getByRole("tab").click();
    await selected("qa-a");
    assert.ok(
      await page.evaluate(
        () => qa.session.content.includes("A_保留") && !qa.session.content.includes("B_保留"),
      ),
    );
    await tab("隔离工作区A", true).locator(".doc-tab-close").click();
    await page.waitForFunction(() => qa.session.openSessions.length === 2);
    await selected("qa-a");
    await page.getByRole("button", { name: "重开标签", exact: true }).click();
    await selected("qa-a", true);
    await tab("隔离工作区A").getByRole("tab").click();
    await selected("qa-a");
    await page.evaluate(() => (qa.failWrites = true));
    await type(" FAIL_草稿");
    await tab("隔离工作区A").locator(".doc-tab-close").click();
    await page.waitForFunction(() => qa.session.saveState === "error");
    assert.equal(await tab("隔离工作区A").count(), 1);
    assert.ok(await page.evaluate(() => qa.session.content.includes("FAIL_草稿")));
    await page.screenshot({ path: path.join(evidence, `save-failure-${width}.png`) });
    await page.evaluate(() => (qa.failWrites = false));
    await tab("隔离工作区A").locator(".doc-tab-close").click();
    await page.waitForFunction(
      () =>
        !qa.session.openSessions.some((t) => t.workspaceId === "qa-a" && t.path === qa.notePath),
    );
    await page.getByRole("button", { name: "重开标签", exact: true }).click();
    await selected("qa-a");
    assert.ok(await page.evaluate(() => qa.session.content.includes("FAIL_草稿")));
    assert.ok(
      await page.evaluate(
        () =>
          qa.documents.get("qa-b:" + qa.notePath).content.includes("B_保留") &&
          !qa.documents.get("qa-b:" + qa.notePath).content.includes("A_保留"),
      ),
    );
    // A foreground listing can arrive before or after the external change poll.
    // The same editor (including its undo history) must survive either ordering.
    await page.evaluate(async (pollFirst) => {
      qa.originalEditor = document.querySelector(".cm-content");
      qa.documents.delete("qa-a:" + qa.notePath);
      if (pollFirst) await qa.session.pollExternal();
      await qa.workspace.refreshNotes();
      if (!pollFirst) await qa.session.pollExternal();
    }, width === 800);
    await page.getByText("文件已在 QuickNote 外部被删除").waitFor();
    assert.ok(
      await page.evaluate(
        () =>
          qa.originalEditor?.isConnected &&
          qa.originalEditor.innerText.includes("FAIL_草稿") &&
          qa.session.saveState === "conflict" &&
          !qa.documents.has("qa-a:" + qa.notePath),
      ),
    );
    await page.screenshot({ path: path.join(evidence, `moved-${width}.png`) });
    assert.deepEqual(await page.evaluate(() => qa.unexpected), []);
    assert.deepEqual(errors, []);
    results.push({
      viewport: `${width}x${height}`,
      sameNameWorkspaceIsolation: true,
      distinctWorkspaceBadges: true,
      removedFileRetainsEditor: true,
      longLabelsAndCloseButtons: true,
      switchRetainsEdits: true,
      backgroundCloseAndReopen: true,
      failedSaveRetainsTab: true,
      retryAndReopenRetainsDraft: true,
      unexpectedIpc: [],
      browserErrors: [],
    });
    await page.close();
    console.log(`PASS editor tabs ${width}x${height}`);
  }
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

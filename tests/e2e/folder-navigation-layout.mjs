import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Real MainWindow, CodeMirror, Pinia and Edge; IPC only touches in-memory data.
// No QuickNote process, user workspace, credentials or installer is accessed.
// Run from the repository root: node tests/e2e/folder-navigation-layout.mjs
const evidence = path.resolve("src-tauri/target/folder-navigation-ui-qa");
await fs.mkdir(evidence, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<div id="app"></div><script type="module">
import {createApp,h,nextTick} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {createMemoryHistory,createRouter} from 'vue-router';
import MainWindow from '/src/features/notes/MainWindow.vue';
import WorkspacePreviewDialog from '/src/features/notes/WorkspacePreviewDialog.vue';
import ToastHost from '/src/components/feedback/ToastHost.vue';
import {useWorkspaceStore} from '/src/stores/workspace.ts';
import {useNoteSessionStore} from '/src/stores/note-session.ts';
import {useAppStore} from '/src/stores/app.ts';
import '/src/styles/tokens.css';import '/src/styles/base.css';
const statuses=['a','b','c'].map((id)=>({id:'qa-'+id,name:'合成笔记'+id.toUpperCase(),root:'D:/Synthetic/FolderQA/'+id,configured:true,exists:true,state:'active'}));
const longPath='项目/'+ '这是很长的中文文件名'.repeat(8)+'.md';
const paths=['根笔记.md','项目/说明.markdown','项目/子目录/说明.md',longPath];
const documents=new Map();const drafts=new Map();const directories=new Map();
for(const status of statuses){
 directories.set(status.id,['项目','项目/子目录']);
 for(const relativePath of paths) documents.set(status.id+':'+relativePath,{relativePath,content:'# '+status.name+'\n\n合成正文 '+relativePath,revision:'r1',modifiedAt:null});
}
let active=statuses[0];let registered=statuses.slice(0,2);let revision=1;
const config={theme:'light',editorFontSize:15,sidebarCollapsed:false,noteListCollapsed:false,editorFormatShortcuts:{},quickCaptureShortcut:'Ctrl+Shift+N'};
window.qa={calls:[],unexpected:[],documents,drafts,statuses,longPath,failWrites:false,failures:[],config};
function entries(id){return directories.get(id).map(relativePath=>({relativePath,name:relativePath.split('/').at(-1),isDir:true,modifiedAt:null,size:0}));}
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command,args={})=>{
 qa.calls.push({command,args});const id=args.workspaceId??active.id;const key=id+':'+args.relativePath;
 switch(command){
 case 'plugin:event|listen':return 1;
 case 'plugin:event|unlisten':return null;
 case 'agent_status':return null;
 case 'sync_local_overview':return {kind:'unbound',lastSuccess:null,failed:false};
 case 'workspace_get_status':return active;
 case 'workspace_list':return registered;
 case 'workspace_switch':active=statuses.find(s=>s.id===args.workspaceId);return active;
 case 'workspace_select_root':return {path:statuses[2].root,name:statuses[2].name,isEmpty:false,dirCount:2,markdownCount:4,otherCount:0,truncated:false,warnings:[],sampleEntries:entries('qa-c')};
 case 'workspace_set_root':active=statuses.find(s=>s.root===args.path);if(!active)throw Error('Unknown synthetic root');if(!registered.some(s=>s.id===active.id))registered.push(active);return active;
 case 'workspace_scan':return {root:statuses.find(s=>s.id===id).root,entries:entries(id),warnings:[],truncated:false};
 case 'folder_create':{if(args.expectedWorkspaceRoot!==statuses.find(s=>s.id===id).root)throw Error('Wrong folder root');const relativePath=(args.parent?args.parent+'/':'')+args.name;directories.get(id).push(relativePath);return relativePath;}
 case 'trash_list':case 'open_note_links_take':case 'note_templates_list':return [];
 case 'recovery_list':return [...drafts.values()];
 case 'recovery_get':return drafts.get(key)??null;
 case 'recovery_put':drafts.set(key,args);return null;
 case 'recovery_delete':drafts.delete(key);return null;
 case 'note_mark_opened':return null;
 case 'note_list':return [...documents].filter(([k])=>k.startsWith(id+':')).map(([,d])=>({relativePath:d.relativePath,title:d.relativePath.split('/').at(-1).replace(/\.markdown$|\.md$/,''),modifiedAt:null,size:d.content.length,pinned:false,lastOpenedAt:null}));
 case 'note_read':if(!documents.has(key))throw Error('Unknown synthetic document');return structuredClone(documents.get(key));
 case 'note_stat':return {...documents.get(key),exists:true};
 case 'note_write':{
  if(qa.failWrites)throw {code:'IO_ERROR',message:'合成保存失败，保留草稿',retryable:true};
  if(args.expectedWorkspaceRoot!==statuses.find(s=>s.id===id)?.root)throw Error('Wrong workspace root');
  if(args.expectedRevision!==documents.get(key)?.revision)throw Error('Wrong revision');
  const next={relativePath:args.relativePath,content:args.content,revision:'r'+(++revision),modifiedAt:null};documents.set(key,next);return structuredClone(next);
 }
 case 'config_get':return config;
 case 'config_update':return Object.assign(config,args.patch);
 case 'system_shortcut_status':return {accelerator:'Ctrl+Shift+N',registered:true,error:null};
 case 'system_default_apps_prompt':return false;
 default:qa.unexpected.push(command);throw Error('Unexpected synthetic IPC: '+command);
 }
}};
const pinia=createPinia();setActivePinia(pinia);
qa.workspace=useWorkspaceStore(pinia);qa.session=useNoteSessionStore(pinia);qa.app=useAppStore(pinia);
qa.app.initialized=true;qa.workspace.status=active;qa.workspace.workspaces=registered;
const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',component:MainWindow},{path:'/:pathMatch(.*)*',component:{render:()=>h('div')}}]});
await router.push('/');await router.isReady();
createApp({render:()=>[h(MainWindow),h(WorkspacePreviewDialog),h(ToastHost)]}).use(pinia).use(router).mount('#app');
await nextTick();qa.ready=true;
</script><style>html,body,#app{height:100%;margin:0}</style></html>`;
const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [
    { name: "folder-navigation-qa", transformIndexHtml: { order: "pre", handler: () => html } },
  ],
});
let browser;
let currentPage;
const results = [];
async function noOverflow(page) {
  const overflowing = await page.evaluate(() => ({
    viewport: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    elements: [...document.querySelectorAll("body *")]
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width && rect.right > innerWidth + 1;
      })
      .slice(0, 12)
      .map((el) => ({
        tag: el.tagName,
        class: el.className,
        right: el.getBoundingClientRect().right,
      })),
  }));
  assert.ok(
    overflowing.scrollWidth <= overflowing.viewport + 1,
    "document horizontal overflow: " + JSON.stringify(overflowing),
  );
  assert.ok(
    await page.locator(".sidebar").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    "sidebar horizontal overflow",
  );
}

async function checkNoteListLayout(page, width) {
  const toggle = page.locator(".topbar .note-list-toggle");
  const list = page.locator("#note-list");
  const editor = page.locator("#note-editor");
  const sidebar = page.locator("#note-navigation");
  const more = sidebar.getByRole("button", { name: "更多", exact: true });
  const actions = list.getByRole("button", { name: "列表操作", exact: true });
  async function checkListActions() {
    assert.equal(await list.locator('button[title="新建笔记"]').count(), 0);
    assert.equal(await page.getByRole("menuitem", { name: "搜索截图文字" }).count(), 0);
    await actions.click();
    await page.getByRole("menuitem", { name: "刷新工作区" }).waitFor();
    await page.getByRole("menuitem", { name: "搜索截图文字" }).waitFor();
    await page.screenshot({ path: path.join(evidence, `list-actions-${width}.png`) });
    await page.getByRole("menuitem", { name: "批量移动笔记" }).click();
    await list.locator(".batch-actions").waitFor();
    assert.equal(await actions.getAttribute("aria-expanded"), "false");
    await list.locator(".batch-actions").getByRole("button", { name: "取消" }).click();
    assert.equal(await list.locator(".batch-actions").count(), 0);
  }
  if (width <= 700) {
    assert.equal(await toggle.count(), 0);
    const panes = page.getByRole("navigation", { name: "窄窗口面板" });
    const paneNames = (await panes.getByRole("button").allTextContents()).map((name) =>
      name.trim(),
    );
    assert.deepEqual(paneNames, ["导航", "笔记", "正文"]);
    await panes.getByRole("button", { name: "笔记" }).click();
    await list.waitFor();
    await checkListActions();
    await panes.getByRole("button", { name: "导航" }).click();
    await more.click();
    await page.getByRole("menuitem", { name: /^回收站/ }).click();
    await list.getByRole("heading", { name: "回收站", exact: true }).waitFor();
    await panes.getByRole("button", { name: "导航" }).click();
    await sidebar.locator('button[title="全部笔记"]').click();
    await panes.getByRole("button", { name: "正文" }).click();
    await editor.waitFor();
    return;
  }

  const state = async (visible) => {
    await list.waitFor({ state: visible ? "visible" : "hidden" });
    assert.equal(await list.count(), 1, "the list remains mounted for its dialogs and search");
    assert.equal(await toggle.getAttribute("aria-controls"), "note-list");
    assert.equal(await toggle.getAttribute("aria-expanded"), String(visible));
    assert.equal(
      await toggle.getAttribute("aria-label"),
      visible ? "收起笔记列表" : "展开笔记列表",
    );
  };
  const paneWidth = (element) => element.evaluate((el) => el.getBoundingClientRect().width);
  await state(true);
  await checkListActions();
  await more.click();
  await page.getByRole("menuitem", { name: "待办事项" }).waitFor();
  await page.screenshot({ path: path.join(evidence, `sidebar-more-${width}.png`) });
  await page.keyboard.press("Escape");
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  const initialWidth = await paneWidth(editor);
  const listWidth = await paneWidth(list);
  const treeWidth = await paneWidth(sidebar);
  await toggle.click();
  await state(false);
  await page.waitForFunction(() => qa.config.noteListCollapsed);
  assert.equal(await paneWidth(sidebar), treeWidth);
  assert.ok(Math.abs((await paneWidth(editor)) - initialWidth - listWidth) < 1);
  await noOverflow(page);
  await page.screenshot({ path: path.join(evidence, `collapsed-${width}.png`) });

  await page.getByRole("button", { name: "收起侧栏（Ctrl+Shift+L）", exact: true }).click();
  await state(false);
  assert.ok((await paneWidth(sidebar)) < treeWidth);
  for (const item of await sidebar.locator(".nav-item").all()) {
    assert.ok(await item.getAttribute("title"));
    assert.ok(await item.locator("svg path").count());
  }
  await page.screenshot({ path: path.join(evidence, `compact-icons-${width}.png`) });
  await more.focus();
  await page.keyboard.press("ArrowDown");
  await page.getByRole("menuitem", { name: "待办事项" }).waitFor();
  await page.getByRole("menuitem", { name: "每日笔记设置" }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate((el) => document.activeElement === el));
  await page.getByRole("button", { name: "展开侧栏（Ctrl+Shift+L）", exact: true }).click();
  await state(false);
  assert.equal(await paneWidth(sidebar), treeWidth);
  await page.locator(".topbar").getByRole("button", { name: "新建", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建笔记" });
  await create.getByRole("textbox", { name: "标题" }).waitFor();
  await create.getByRole("button", { name: "取消" }).click();
  await create.waitFor({ state: "hidden" });
  await state(false);

  await page.keyboard.press("Control+Shift+2");
  await state(true);
  await page.waitForFunction(() => document.activeElement?.matches("#note-list .note-item.active"));
  await toggle.click();
  await state(false);
  await page.keyboard.press("Control+Shift+f");
  await state(true);
  await page.waitForFunction(() =>
    document.activeElement?.matches('#note-list input[aria-label="搜索标题与正文"]'),
  );
  await toggle.click();
  await state(false);
  for (const [title, mode] of [
    ["最近打开", "recent"],
    ["回收站", "trash"],
    ["恢复中心", "recovery"],
  ]) {
    if (mode !== "recent") {
      await more.click();
      await page.getByRole("menuitem", { name: new RegExp("^" + title) }).click();
      assert.equal(await more.getAttribute("aria-expanded"), "false");
      assert.ok((await more.textContent()).includes(title));
    } else {
      await sidebar.locator(`button[title="${title}"]`).click();
    }
    await state(true);
    assert.equal(await page.evaluate(() => qa.workspace.viewMode), mode);
    if (mode !== "recovery") {
      await toggle.click();
      await state(false);
    }
  }
  await sidebar.locator('.tree-note[title="项目/说明.markdown"]').click();
  await page.waitForFunction(() => qa.session.path === "项目/说明.markdown");
  await state(false);
  await sidebar.locator('.folder-select[title="项目/子目录"]').click();
  await state(false);
  await sidebar.locator('.tree-note[title="项目/子目录/说明.md"]').click();
  await page.waitForFunction(() => qa.session.path === "项目/子目录/说明.md");
  await state(false);
  await sidebar.locator('.tree-note[title="根笔记.md"]').click();
  await page.waitForFunction(() => qa.session.path === "根笔记.md");
  await state(false);
  assert.equal(await page.evaluate(() => qa.config.noteListCollapsed), true);
  assert.deepEqual(
    await page.evaluate(() =>
      qa.calls
        .filter(
          ({ command, args }) => command === "config_update" && "noteListCollapsed" in args.patch,
        )
        .map(({ args }) => args.patch.noteListCollapsed),
    ),
    [true],
    "opening a list temporarily must not overwrite the saved layout",
  );
  await toggle.click();
  await state(true);
  await page.waitForFunction(() => !qa.config.noteListCollapsed);
  assert.equal(await paneWidth(editor), initialWidth);
}

try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 800],
    [800, 600],
    [390, 640],
    [853, 480],
  ]) {
    if (
      process.env.QUICKNOTE_QA_VIEWPORT &&
      process.env.QUICKNOTE_QA_VIEWPORT !== `${width}x${height}`
    )
      continue;
    const page = (currentPage = await browser.newPage({
      viewport: { width, height },
      timezoneId: "Asia/Shanghai",
    }));
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => window.qa?.ready && qa.workspace.notes.length === 4);
    const navigate = async () => {
      if (width <= 700) await page.getByRole("button", { name: "导航", exact: true }).click();
    };
    const rootFile = () => page.locator('.tree-note[title="根笔记.md"]');
    const picker = () => page.getByRole("combobox", { name: "切换已打开的文件夹" });
    await navigate();
    assert.equal(
      await page
        .locator(".topbar select,.topbar .workspace-select,.topbar .workspace-controls")
        .count(),
      0,
    );
    assert.equal(
      await page
        .locator(".topbar")
        .getByRole("button", { name: "打开文件夹", exact: true })
        .count(),
      0,
    );
    const shapes = [];
    for (const selector of [
      ".create-note",
      ".sidebar [aria-label='新建文件夹']",
      ".sidebar [title='打开今日笔记']",
      ".sidebar [title='设置']",
    ]) {
      const icon = page.locator(selector + " svg");
      assert.equal(await icon.getAttribute("aria-hidden"), "true");
      shapes.push(
        await icon.evaluate((svg) =>
          [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d")).join(" "),
        ),
      );
    }
    assert.ok(shapes.every(Boolean));
    assert.equal(new Set(shapes).size, shapes.length);
    assert.equal(await rootFile().count(), 1);
    assert.equal(await page.locator('.tree-note[title="项目/说明.markdown"]').count(), 1);
    await noOverflow(page);
    const long = page.locator(".tree-note").filter({ hasText: "这是很长的中文文件名" });
    assert.equal(await long.count(), 1);
    assert.ok(
      await long
        .locator(".tree-note-name")
        .evaluate(
          (el) =>
            getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth,
        ),
    );
    await rootFile().focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => qa.session.path === "根笔记.md" && qa.workspace.selectedPath === "根笔记.md",
    );
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    assert.ok(
      await page
        .locator(".cm-content")
        .innerText()
        .then((text) => text.includes("合成笔记A")),
    );
    assert.equal(await rootFile().getAttribute("aria-pressed"), "true");
    await checkNoteListLayout(page, width);
    await navigate();
    await page.locator('.folder-select[title="项目/子目录"]').click();
    const nested = page.locator('.tree-note[title="项目/子目录/说明.md"]');
    await nested.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () =>
        qa.session.path === "项目/子目录/说明.md" && qa.workspace.selectedFolder === "项目/子目录",
    );
    await navigate();
    assert.equal(await nested.getAttribute("aria-pressed"), "true");
    assert.ok(await nested.evaluate((el) => getComputedStyle(el).boxShadow.includes("inset")));
    const folder = page.locator(".folder-row.active");
    await folder.waitFor();
    assert.notEqual(
      await folder.evaluate((el) => getComputedStyle(el).backgroundColor),
      await nested.evaluate((el) => getComputedStyle(el).backgroundColor),
    );
    for (const control of await page
      .locator(
        ".folder-actions > button, .folder-actions .action-menu-trigger, .folder-row .chevron, .folder-add",
      )
      .all()) {
      const hit = await control.boundingBox();
      assert.ok(
        hit && hit.width >= 24 && hit.height >= 24,
        await control.getAttribute("aria-label"),
      );
    }
    await page.screenshot({ path: path.join(evidence, `selection-${width}.png`) });
    await page.getByRole("button", { name: "在 项目/子目录 下新建子文件夹", exact: true }).click();
    await page.getByRole("textbox", { name: "文件夹名称" }).fill("新增子文件夹");
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await page.waitForFunction(() => qa.workspace.selectedFolder === "项目/子目录/新增子文件夹");
    const creation = await page.evaluate(() =>
      qa.calls.find((call) => call.command === "folder_create"),
    );
    assert.deepEqual(creation.args, {
      name: "新增子文件夹",
      parent: "项目/子目录",
      workspaceId: "qa-a",
      expectedWorkspaceRoot: "D:/Synthetic/FolderQA/a",
    });
    await page.locator('.folder-select[title="项目/子目录/新增子文件夹"]').waitFor();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    for (const close of await page.getByRole("button", { name: "关闭提示", exact: true }).all())
      await close.click();
    await page.locator(".toast").waitFor({ state: "hidden" });
    await noOverflow(page);
    await page.screenshot({ path: path.join(evidence, `folder-tree-${width}.png`) });
    const settings = page.locator(".sidebar").getByRole("link", { name: "设置", exact: true });
    await settings.scrollIntoViewIfNeeded();
    assert.ok(
      await settings.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          document
            .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            ?.closest("a") === el
        );
      }),
      "settings remains reachable at reduced height",
    );
    if (width > 700) {
      await page.getByRole("button", { name: "收起侧栏（Ctrl+Shift+L）", exact: true }).click();
      await page.getByRole("button", { name: "展开文件夹", exact: true }).click();
      await picker().waitFor();
      assert.equal(await page.locator(".sidebar.collapsed").count(), 0);
    }
    await picker().selectOption("qa-b");
    await page.waitForFunction(() => qa.workspace.currentWorkspaceId === "qa-b");
    await rootFile().waitFor();
    await rootFile().click();
    await page.waitForFunction(
      () => qa.session.workspaceId === "qa-b" && qa.session.path === "根笔记.md",
    );
    assert.ok(
      await page
        .locator(".cm-content")
        .innerText()
        .then((text) => text.includes("合成笔记B")),
    );
    await navigate();
    await page.getByRole("button", { name: "打开文件夹", exact: true }).click();
    await page.getByRole("button", { name: "使用此文件夹", exact: true }).click();
    await page.waitForFunction(() => qa.workspace.currentWorkspaceId === "qa-c");
    await navigate();
    assert.equal(await picker().inputValue(), "qa-c");
    assert.equal(await picker().locator("option").count(), 3);
    await rootFile().click();
    await page.waitForFunction(
      () => qa.session.workspaceId === "qa-c" && qa.session.path === "根笔记.md",
    );
    await page.evaluate(() => (qa.failWrites = true));
    const input = page.locator('.cm-content[contenteditable="true"]');
    await input.click();
    await input.press("Control+End");
    await page.keyboard.insertText(" 保存失败仍保留");
    await page.waitForFunction(() => qa.session.content.includes("保存失败仍保留"));
    await navigate();
    const switchCount = await page.evaluate(
      () => qa.calls.filter((call) => call.command === "workspace_switch").length,
    );
    await picker().selectOption("qa-a");
    await page.waitForFunction(() => qa.session.saveState === "error");
    assert.equal(await picker().inputValue(), "qa-c");
    assert.ok(
      await page.evaluate(
        () =>
          qa.workspace.currentWorkspaceId === "qa-c" &&
          qa.session.workspaceId === "qa-c" &&
          qa.session.content.includes("保存失败仍保留"),
      ),
    );
    assert.equal(
      await page.evaluate(
        () => qa.calls.filter((call) => call.command === "workspace_switch").length,
      ),
      switchCount,
    );
    await noOverflow(page);
    await page.screenshot({ path: path.join(evidence, `save-protection-${width}.png`) });
    await page.evaluate(() => (qa.failWrites = false));
    await picker().selectOption("qa-a");
    await page.waitForFunction(() => qa.workspace.currentWorkspaceId === "qa-a");
    assert.ok(
      await page.evaluate(() =>
        qa.documents.get("qa-c:根笔记.md").content.includes("保存失败仍保留"),
      ),
    );
    assert.deepEqual(await page.evaluate(() => qa.unexpected), []);
    assert.deepEqual(errors, []);
    results.push({
      viewport: `${width}x${height}`,
      rootAndNestedFiles: true,
      nativeEnterOpens: true,
      nestedSelection: true,
      sidebarAndListMenus: true,
      createChildTarget: true,
      sidebarCollapseAndNavigation: true,
      noteListLayout:
        width > 700 ? "collapse, restore, temporary access and editor width" : "compact navigation",
      openAndSwitchFolders: true,
      failedSaveRetainsDraftAndOwner: true,
      longNamesEllipsis: true,
      noHorizontalOverflow: true,
      footerReachable: true,
      unexpectedIpc: [],
      browserErrors: [],
    });
    await page.close();
    currentPage = null;
    console.log(`PASS folder navigation ${width}x${height}`);
  }
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(results, null, 2));
} catch (error) {
  await currentPage?.screenshot({ path: path.join(evidence, "failure.png") }).catch(() => {});
  const diagnostics = currentPage
    ? await currentPage
        .evaluate(() => ({
          calls: qa.calls,
          unexpected: qa.unexpected,
          body: document.body.innerText,
        }))
        .catch(() => null)
    : null;
  await fs.writeFile(
    path.join(evidence, "failure.json"),
    JSON.stringify({ error: String(error), diagnostics, results }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

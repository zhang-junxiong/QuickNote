import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// Real external editor and Edge. All document, repository and dialog IPC is synthetic.
const evidence = path.resolve("src-tauri/target/external-menus-ui-qa");
await fs.mkdir(evidence, { recursive: true });
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<div id="app"></div><script type="module">
import { createApp } from "vue";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import External from "/src/features/external/ExternalDocumentView.vue";
import "/src/styles/base.css";
import "/src/styles/tokens.css";
const name="外部会议记录".repeat(14)+".markdown";
const doc={id:"synthetic",path:"D:/Synthetic/Docs/"+name,name,content:"# 会议记录\n\n## 第一部分\n\n正文内容。",revision:"base"};
const roots = ["a","b"].map(id=>({id,state:"active",root:"D:/Synthetic/"+id,name:"隔离笔记"}));
window.qa={unexpected:[],scans:[],writes:[],previews:[],commits:[]};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'external-synthetic'},currentWebview:{label:'external-synthetic'}},transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command,args={})=>{
 switch(command) {
  case 'plugin:event|listen': return 1;
  case 'plugin:event|unlisten':case 'external_close': return null;
  case 'external_read': return structuredClone(doc);
  case 'external_take_reading_actions': return [];
  case 'external_take_anchor': return null;
  case 'workspace_list': return roots;
  case 'workspace_scan': {
   qa.scans.push(args.workspaceId);
   if(args.workspaceId==="a" && !qa.resolveOld) await new Promise(resolve=>{qa.resolveOld=resolve;});
   return {entries:[{isDir:true, relativePath:"资料/"+args.workspaceId}]};
  }
  case 'external_import_preview': {
   qa.previews.push(args);
   return {workspaceId:args.workspaceId,workspaceName:"隔离笔记",targetParent:args.parentRelativePath,
    targetDirectory:"D:/Synthetic/"+args.workspaceId+"/"+args.parentRelativePath,
    plannedRelativePath:"会议记录.markdown",attachments:[],warnings:[],previewToken:"synthetic-preview"};
  }
  case 'external_import':qa.commits.push(args);return {document:{relativePath:"会议记录.markdown"},warnings:[]};
  case 'external_write':qa.writes.push(args);return {...doc, content:args.content,revision:"rev2"};
  default:qa.unexpected.push(command); throw new Error('Unexpected synthetic IPC: '+command);
 }
}};
const router = createRouter({history:createMemoryHistory(),routes:[{path:"/",component:External}]});
await router.push("/?id=synthetic");
createApp(External).use(createPinia()).use(router).mount("#app");
</script></html>`;
const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  plugins: [
    { name: "external-menu-test", transformIndexHtml: { order: "pre", handler: () => html } },
  ],
});
let browser;
const results = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  for (const [width, height] of [
    [1280, 820],
    [800, 600],
    [390, 640],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(7500);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const popup = page.getByRole("menu");
    const input = page.locator(".external-editor .cm-content[contenteditable=true]");
    await page.locator(".external-editor .cm-content[contenteditable=false]").waitFor();
    assert.equal(await button("阅读").getAttribute("aria-pressed"), "true");
    assert.equal(await button("插入").count(), 0);
    await button("行内").click();
    await input.waitFor();
    if (width === 800)
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    assert.equal(await page.locator(".external-workspace").count(), 0);
    assert.deepEqual(await page.evaluate(() => qa.scans), []);
    assert.equal(await page.locator(".external-toolbar .action-menu-trigger").count(), 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const toolbar = await page.locator(".external-toolbar").evaluate((el) => ({
      width: el.clientWidth,
      content: el.scrollWidth,
      children: [...el.children].map((item) => Math.ceil(item.getBoundingClientRect().width)),
    }));
    assert.ok(toolbar.content <= toolbar.width + 1, JSON.stringify(toolbar));
    await page.screenshot({ path: path.join(evidence, "header-" + width + ".png") });
    await button("插入").focus();
    await page.keyboard.press("ArrowDown");
    await popup.waitFor();
    assert.ok(
      await popup
        .getByRole("menuitem", { name: /插入链接/ })
        .evaluate((el) => document.activeElement === el),
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator("dialog.qn-table-insert[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog.qn-table-insert[open]").waitFor({ state: "hidden" });
    await input.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Shift+Home");
    await button("插入").click();
    await popup.getByRole("menuitem", { name: "插入链接", exact: true }).click();
    const linkText = page.getByLabel("显示文字", { exact: true });
    await linkText.waitFor();
    assert.equal(await linkText.inputValue(), "正文内容。");
    await page.keyboard.press("Escape");
    await linkText.waitFor({ state: "hidden" });
    await button("视图").click();
    await popup.getByRole("menuitemcheckbox", { name: /文档大纲/ }).click();
    await page.locator(".external-outline").waitFor();
    await button("视图").click();
    assert.equal(
      await popup.getByRole("menuitemcheckbox", { name: /文档大纲/ }).getAttribute("aria-checked"),
      "true",
    );
    await popup.getByRole("menuitemcheckbox", { name: /文档大纲/ }).click();
    await page.locator(".external-outline").waitFor({ state: "hidden" });
    await button("视图").click();
    await popup.getByRole("menuitem", { name: /定位标题/ }).click();
    await page.getByLabel("搜索当前文档标题").waitFor();
    await page.keyboard.press("Escape");
    await page.getByLabel("搜索当前文档标题").waitFor({ state: "hidden" });
    await button("更多").click();
    const actions = ["另存为…", "导出", "打印", "编辑命令", "编辑帮助"];
    assert.equal(await popup.getByRole("menuitem").count(), actions.length);
    for (const name of actions) {
      assert.equal(await popup.getByRole("menuitem", { name, exact: true }).count(), 1);
    }
    assert.ok(
      await popup.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      }),
    );
    await page.screenshot({ path: path.join(evidence, "more-" + width + ".png") });
    await page.keyboard.press("Escape");
    await button("源码").click();
    await input.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("合成修改");
    await page.getByText("未保存", { exact: true }).waitFor();
    const openImport = button("导入到工作区");
    await openImport.click();
    const target = page.locator(".external-workspace");
    await page.waitForFunction(() => typeof qa.resolveOld === "function");
    assert.ok(await target.evaluate((el) => el === document.activeElement));
    await page.getByText(/导入使用磁盘上已保存的版本/).waitFor();
    await target.selectOption("b");
    await page.locator(".external-parent").selectOption("资料/b");
    await page.evaluate(() => qa.resolveOld());
    await page.waitForFunction(
      () => document.querySelector(".external-parent")?.value === "资料/b",
    );
    await page.screenshot({ path: path.join(evidence, "choose-" + width + ".png") });
    await button("预览导入").click();
    const preview = page.locator(".import-preview");
    await preview.waitFor();
    assert.ok(await preview.innerText().then((text) => text.includes("资料/b")));
    assert.equal(await page.evaluate(() => qa.commits.length), 0);
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    assert.ok(await openImport.evaluate((el) => el === document.activeElement));
    assert.equal(await page.evaluate(() => qa.writes.length), 0);
    await openImport.click();
    await button("预览导入").click();
    await preview.getByRole("button", { name: "确认导入" }).click();
    await preview.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => qa.commits), [
      {
        id: "synthetic",
        workspaceId: "b",
        parentRelativePath: "资料/b",
        previewToken: "synthetic-preview",
      },
    ]);
    await page.getByText("未保存", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => qa.writes.length), 0);
    await button("保存").click();
    await page.getByText("已保存", { exact: true }).waitFor();
    assert.ok(
      await page.evaluate(
        () => qa.writes.length === 1 && qa.writes[0].content.endsWith("合成修改"),
      ),
    );
    assert.deepEqual(await page.evaluate(() => qa.unexpected), []);
    assert.deepEqual(errors, []);
    results.push({
      width,
      height,
      menus: true,
      keyboard: true,
      noOverflow: true,
      importPreview: true,
      retainedDraft: true,
    });
    console.log("PASS", width, height);
    await page.close();
  }
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

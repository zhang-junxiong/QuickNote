import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
const evidence = path.resolve("src-tauri/target/loading-qa/features");
await fs.mkdir(evidence, { recursive: true });
const html = `<!doctype html><meta charset="utf-8"><div id="editor"></div><div id="dialog"></div><script type="module">
import {createApp,h} from "vue";import {createPinia} from "pinia";
import {createCodeMirrorAdapter} from "/src/features/editor/editor-adapter.ts";
import LazyExport from "/src/features/export/LazyDocumentExportDialog.vue";
import "/src/styles/tokens.css";import "/src/styles/base.css";
const note={title:"合成",markdown:"正文 $x^2$",notePath:"test.md",workspaceId:"test",workspaceRoot:"D:/synthetic"};
window.qa={note,calls:[],adapter:createCodeMirrorAdapter({parent:document.querySelector('#editor'),initial:"普通合成笔记"})};
window.__TAURI_INTERNALS__={invoke:async(command,args)=>{qa.calls.push({command,args});return "D:/synthetic/export";}};
qa.showExport=()=>{qa.dialog=createApp({render:()=>h(LazyExport,{note,locked:false,onClose:()=>qa.dialog.unmount()})}).use(createPinia());qa.dialog.mount('#dialog');};
qa.export=async(format)=>{const {exportNote}=await import('/src/features/export/export-note.ts');return exportNote(note,format);};
</script>`;
const server = await createServer({
  cacheDir: path.join(evidence, "cache"),
  server: { host: "127.0.0.1", port: 0, hmr: false },
  plugins: [
    { name: "lazy-feature-test", transformIndexHtml: { order: "pre", handler: () => html } },
  ],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests = [];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => requests.push(r.url()));
  await page.route("**/*", (route) =>
    ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
      ? route.continue()
      : route.abort(),
  );
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.qa?.adapter);
  assert.ok(!requests.some((url) => /math-runtime|\/DocumentExportDialog\.vue/.test(url)));
  const formula =
    "正文 $x^2$ 和 $y^2$\n\n| 公式 |\n| --- |\n| $z^2$ |\n\n```mermaid\ngraph TD\nA-->B\n```";
  await page.evaluate((source) => {
    qa.adapter.setValue(source);
    qa.adapter.setSelection(0);
  }, formula);
  await page.waitForFunction(() => document.querySelectorAll("math").length === 3);
  await page.waitForFunction(
    () => document.querySelector('[data-preview-kind="mermaid"] img')?.complete,
  );
  assert.ok(requests.some((url) => url.includes("math-runtime")));
  await page.locator('[data-table-move-axis="row"][data-table-move-index="1"]').click();
  const copied = await page.evaluate(() => {
    const cell = document.querySelector('.cm-table-cell[data-row="1"]');
    const data = {};
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { clearData: () => {}, setData: (type, value) => (data[type] = value) },
    });
    cell.dispatchEvent(event);
    return data;
  });
  assert.ok(copied["text/html"]?.includes("<math"));
  assert.ok(copied["text/plain"]?.includes("$z^2$"));
  await page.evaluate(() => {
    qa.adapter.setRenderMode("source");
    qa.adapter.setSelection(0, qa.adapter.getValue().length);
  });
  const raw = await page.evaluate(() => {
    const data = {};
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { clearData: () => {}, setData: (t, v) => (data[t] = v) },
    });
    document.querySelector(".cm-content").dispatchEvent(event);
    return data;
  });
  assert.equal(raw["text/plain"], formula);
  await page.evaluate(() => qa.showExport());
  await page.getByRole("heading", { name: "导出笔记", exact: true }).waitFor();
  assert.ok(requests.some((url) => /\/DocumentExportDialog\.vue/.test(url)));
  for (const format of ["html", "pdf", "docx"])
    await page.evaluate((format) => qa.export(format), format);
  const calls = await page.evaluate(() => qa.calls);
  for (const command of ["document_export_html", "pdf_export"])
    assert.ok(calls.find((c) => c.command === command)?.args.html.includes("<math"));
  assert.ok(calls.find((c) => c.command === "document_export_docx")?.args.base64.startsWith("UEs"));
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(evidence, "formulas-export.png") });
  const result = {
    checks: 10,
    network: "Loopback only, no external origins allowed",
    nativeExports: "Synthetic IPC only; actual HTML/MathML and DOCX bytes checked",
    requests,
  };
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(result, null, 2));
  console.log(
    "PASS 10 lazy loading, formula/table clipboard, source clipboard, Mermaid and export checks",
  );
} finally {
  await browser?.close();
  await server.close();
}

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { build } from "vite";
import { chromium } from "playwright-core";
const repo = process.cwd();
const evidence = path.resolve("src-tauri/target/loading-qa/statistics-worker");
await fs.mkdir(evidence, { recursive: true });
const input = path.join(evidence, "entry.html");
const out = path.join(evidence, "dist");
await fs.writeFile(
  input,
  `<!doctype html><meta charset="utf-8"><div id="editor" style="height:600px"></div><script type="module">
import {createCodeMirrorAdapter} from '/src/features/editor/editor-adapter.ts';
import {EditorState} from '@codemirror/state';
import {markdownWritingStatistics} from '/src/features/editor/writing-statistics.ts';
window.qa={source:'合成\\n'.repeat(11000)+'\\n| 项目 | 公式 |\\n| --- | --- |\\n| 甲 | $x^2$ |\\n\\n$y^3$',reports:[]};
qa.expected=markdownWritingStatistics(EditorState.create({doc:qa.source}));
qa.adapter=createCodeMirrorAdapter({parent:document.querySelector('#editor'),initial:qa.source,trackStatistics:true,onStatistics:value=>qa.reports.push(value)});
</script>`,
);
await build({
  logLevel: "warn",
  build: { outDir: out, emptyOutDir: true, rollupOptions: { input } },
});
const asset = (await fs.readdir(path.join(out, "assets"))).find(
  (name) => name.startsWith("writing-statistics.worker-") && name.endsWith(".js"),
);
const worker = await fs.readFile(path.join(out, "assets", asset), "utf8");
assert.ok(
  !/KaTeX|katex|renderToString|document\.createElement|EditorView/.test(worker),
  "statistics worker imports visual rendering code",
);
const server = http.createServer(async (req, res) => {
  try {
    const file = path.resolve(
      out,
      "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname),
    );
    if (!file.startsWith(out + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      file.endsWith(".html")
        ? "text/html"
        : file.endsWith(".css")
          ? "text/css"
          : "application/javascript",
    );
    res.end(await fs.readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const requests = [];
  const workers = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => requests.push(request.url()));
  page.on("worker", (item) => workers.push(item));
  await page.goto(
    "http://127.0.0.1:" +
      server.address().port +
      "/" +
      path.relative(repo, input).split(path.sep).join("/"),
  );
  await page.waitForFunction(() => window.qa?.reports.length > 0);
  const result = await page.evaluate(() => ({
    length: qa.source.length,
    expected: qa.expected,
    actual: qa.reports.at(-1).document,
    source: qa.adapter.getValue(),
  }));
  assert.ok(result.length >= 32 * 1024);
  assert.deepEqual(result.actual, result.expected);
  // Existing counting semantics include TeX delimiters/content, but omit table separators.
  assert.equal(result.actual.characters, 22015);
  assert.equal(workers.length, 1);
  assert.equal(await workers[0].evaluate(() => typeof document), "undefined");
  assert.deepEqual(errors, []);
  assert.ok(!requests.some((url) => /math-runtime|KaTeX|katex/.test(url)));
  await page.evaluate(() => {
    qa.source += "\n补充";
    qa.adapter.setValue(qa.source);
  });
  await page.waitForFunction(() => qa.reports.at(-1).document.characters === 22017);
  assert.equal(workers.length, 1);
  assert.deepEqual(errors, []);
  assert.ok(!requests.some((url) => /math-runtime|KaTeX|katex/.test(url)));
  const summary = {
    worker: asset,
    bytes: Buffer.byteLength(worker),
    sourceCharacters: result.length,
    statistics: result.actual,
    checks: 7,
    workerHasDocument: false,
    containsKatex: false,
    initialKatexRequests: 0,
    errors,
  };
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
} finally {
  await browser?.close();
  server.close();
}

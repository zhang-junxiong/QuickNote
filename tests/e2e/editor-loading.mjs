import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { build } from "vite";
import { chromium } from "playwright-core";
const label = process.argv[2] ?? "current";
const repo = process.cwd();
const evidence = path.resolve("src-tauri/target/loading-qa", label);
await fs.mkdir(evidence, { recursive: true });
const input = path.join(evidence, "entry.html");
await fs.writeFile(
  input,
  `<!doctype html><meta charset="utf-8"><div id="editor"></div><script type="module">
import EditorPane from '/src/features/editor/EditorPane.vue';
import {createCodeMirrorAdapter} from '/src/features/editor/editor-adapter.ts';
import '/src/styles/tokens.css';import '/src/styles/base.css';
window.qa={EditorPane,adapter:createCodeMirrorAdapter({parent:document.getElementById('editor'),initial:'# 合成笔记\\n\\n普通正文，用于同机加载测量。'})};
qa.adapter.setSelection(qa.adapter.getValue().length);qa.adapter.focus();qa.ready=performance.now();
</script>`,
);
const out = path.join(evidence, "dist");
if (!process.argv.includes("--reuse"))
  await build({
    logLevel: "warn",
    build: { outDir: out, emptyOutDir: true, rollupOptions: { input } },
  });
const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};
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
    res.setHeader("Content-Type", types[path.extname(file)] ?? "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    res.end(await fs.readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url =
  "http://127.0.0.1:" +
  server.address().port +
  "/" +
  path.relative(repo, input).split(path.sep).join("/");
const samples = [];
let browser;
try {
  for (let i = 0; i < 5; i++) {
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(url);
    await page.waitForFunction(() => window.qa?.ready > 0);
    await page.keyboard.type("check");
    assert.ok(await page.evaluate(() => qa.adapter.getValue().endsWith("check")));
    assert.deepEqual(errors, []);
    samples.push(
      await page.evaluate(() => ({
        readyMs: qa.ready,
        resources: performance
          .getEntriesByType("resource")
          .map((e) => ({ name: new URL(e.name).pathname, bytes: e.decodedBodySize })),
      })),
    );
    if (label !== "before") {
      assert.ok(!samples.at(-1).resources.some((item) => /math-runtime/.test(item.name)));
      await page.evaluate(() => {
        qa.adapter.setValue("公式 $x^2$ 完成");
        qa.adapter.setSelection(0);
      });
      await page.waitForFunction(() => document.querySelector(".qn-inline-formula math") !== null);
      assert.ok(
        await page.evaluate(() =>
          performance.getEntriesByType("resource").some((item) => /math-runtime/.test(item.name)),
        ),
      );
    }
    await browser.close();
    browser = null;
  }
  const assets = await fs.readdir(path.join(out, "assets"));
  const sizes = await Promise.all(
    assets
      .filter((n) => /\.(js|css)$/.test(n))
      .map(async (name) => ({ name, bytes: (await fs.stat(path.join(out, "assets", name))).size })),
  );
  const sorted = samples.map((s) => s.readyMs).sort((a, b) => a - b);
  const result = {
    label,
    boundary:
      "Production editor dependency graph and real CodeMirror input in fresh Edge processes; synthetic note, no Tauri IPC/native startup",
    medianReadyMs: sorted[2],
    samples,
    assets: sizes,
  };
  await fs.writeFile(path.join(evidence, "results.json"), JSON.stringify(result, null, 2));
  console.log(
    JSON.stringify({
      label,
      medianReadyMs: result.medianReadyMs,
      loadedBytes: samples.map((s) => s.resources.reduce((v, e) => v + e.bytes, 0)),
      js: sizes
        .filter((s) => s.name.endsWith(".js"))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 3),
    }),
  );
} finally {
  await browser?.close();
  server.close();
}

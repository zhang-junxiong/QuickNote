// Run scripts/benchmark.ps1 from the project root. No real credentials, profiles or notes are used.
import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import assert from "node:assert/strict";
const folder = path.resolve("src-tauri/target/quicknote-perf");
const exe = path.join(folder, "quicknote-perf.exe");
const executable = fs.readFileSync(exe);
assert(
  executable.includes(Buffer.from("com.quicknote.perf.local")),
  "Only the isolated build is permitted",
);
function argument(flag, def, min, max) {
  const i = process.argv.indexOf(flag);
  const n = i < 0 ? def : Number(process.argv[i + 1]);
  assert(Number.isInteger(n) && n >= min && n <= max, flag);
  return n;
}
const rounds = argument("--runs", 3, 1, 20);
const count = argument("--operations", 100, 10, 300);
const now = () => performance.now();
const ms = (t) => Math.round((now() - t) * 100) / 100;
function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  return { n: samples.length, p50: quantile(0.5), p95: quantile(0.95), max: sorted.at(-1) };
}
const results = {
  createdAt: new Date().toISOString(),
  platform: os.version(),
  arch: os.arch(),
  cpu: os.cpus()[0].model,
  ramGiB: Math.round(os.totalmem() / 2 ** 30),
  version: JSON.parse(fs.readFileSync("package.json")).version,
  exeSha256: createHash("sha256").update(executable).digest("hex"),
  build: "release / WebView2",
  rounds,
  count,
  results: [],
};
const framesOnly = process.argv.includes("--frames-only");
const paired = process.argv.includes("--compare");
const previous = path.join(folder, "quicknote-before.exe");
if (paired) {
  assert(!framesOnly, "Comparison and frame sampling require separate runs");
  const before = fs.readFileSync(previous);
  assert(
    before.includes(Buffer.from("com.quicknote.perf.local")),
    "The comparison requires the previous isolated release",
  );
  results.previousSha256 = createHash("sha256").update(before).digest("hex");
  assert.notEqual(results.previousSha256, results.exeSha256, "Identical binaries");
}
const reportFile = path.join(
  folder,
  paired ? "comparison.json" : framesOnly ? "frames.json" : "results.json",
);
const persist = () => fs.writeFileSync(reportFile, JSON.stringify(results, null, 2));
const million = () => {
  let text = "行程记录\n\n";
  for (let i = 1; i <= 500; i++)
    text +=
      "# 第 " +
      i +
      " 节\n\n" +
      "春日的山路弯弯曲曲，河边的小镇渐渐清晰。\n\n".repeat(75) +
      "- [ ] 车票\n- 地图\n\n| 时间 | 地点 |\n| --- | --- |\n| 上午 | 南站 |\n\n```js\nconst section = " +
      i +
      ";\n```\n\n";
  assert(text.length < 1e6);
  const tail = "这是补充记录，保留段落与换行。\n\n".repeat(Math.ceil((1e6 - text.length) / 10));
  return (text + tail).slice(0, 1e6);
};
const memory = (pid) =>
  JSON.parse(
    execFileSync(
      "pwsh.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        path.resolve("scripts/perf-memory.ps1"),
        "-RootProcess",
        String(pid),
      ],
      { encoding: "utf8", windowsHide: true, timeout: 20_000 },
    ),
  );
const host = "127.0.0.1";
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, host, () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}
async function run(name, seed, measure, binary = exe) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-bench-"));
  const root = path.join(dir, "Notes"),
    config = path.join(dir, "Profile"),
    web = path.join(dir, "Webview");
  const record = { name, variant: binary === previous ? "before" : "after" };
  let app, browser, page;
  let stopFailed = false;
  try {
    for (const p of [root, config, web]) fs.mkdirSync(p);
    seed(root);
    fs.writeFileSync(
      path.join(config, "config.json"),
      JSON.stringify({
        workspaceRoot: root,
        theme: "light",
        noteListCollapsed: true,
        quickCaptureShortcut: "Ctrl+Alt+Shift+F6",
      }),
    );
    const port = await freePort();
    const endpoint = "http://" + host + ":" + port;
    const start = now();
    app = spawn(binary, [], {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        QUICKNOTE_CONFIG_DIR: config,
        WEBVIEW2_USER_DATA_FOLDER: web,
        QUICKNOTE_TEST_GITEE_VAULT_ID: randomUUID(),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=" +
          port +
          " --remote-debugging-address=" +
          host +
          " --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion",
      },
    });
    let origin;
    let lastConnectionError;
    while (now() - start < 45_000) {
      assert.equal(app.exitCode, null, "host exited early");
      try {
        const urls = await (
          await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(800) })
        ).json();
        origin = urls.find(
          (item) => item.type === "page" && /^https?:\/\/tauri\.localhost\//.test(item.url),
        )?.url;
        if (origin) break;
      } catch (reason) {
        // The WebView is not listening during the native part of startup.
        lastConnectionError = String(reason).slice(0, 160);
      }
      await wait(25);
    }
    assert(
      origin,
      "No isolated benchmark WebView2 page. " + (lastConnectionError ?? "No matching window"),
    );
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    const prefix = new URL(origin).origin + "/";
    for (let i = 0; i < 80 && !page; i++) {
      page = context.pages().find((p) => p.url().startsWith(prefix));
      if (!page) await wait(25);
    }
    assert(page, "WebView did not finish navigating");
    page.setDefaultTimeout(75_000);
    const invoke = (cmd, payload = {}) =>
      page.evaluate(
        ([cmd, payload]) => window.__TAURI_INTERNALS__.invoke(cmd, payload),
        [cmd, payload],
      );
    await page.locator(".tree-note").first().waitFor();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    record.readyMs = ms(start);
    const status = await invoke("workspace_get_status");
    assert.equal(fs.realpathSync(status.root), fs.realpathSync(root));
    record.webview = browser.version();
    record.viewport = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    const dismiss = page.getByRole("button", { name: "不再提示", exact: true });
    if (await dismiss.isVisible()) await dismiss.click();
    await wait(600);
    record.readyMemory = memory(app.pid);
    await measure({ root, page, invoke, status, record, memory: () => memory(app.pid) });
    results.results.push(record);
    persist();
    console.log(
      name,
      JSON.stringify(record, (k, v) => (k === "raw" ? undefined : v)),
    );
  } catch (error) {
    console.error(name, "measurement failed", String(error).slice(0, 420));
    throw error;
  } finally {
    if (page)
      await page
        .evaluate(() => window.__TAURI_INTERNALS__.invoke("system_request_quit"))
        .catch(() => {});
    await browser?.close().catch(() => {});
    if (app?.pid) {
      for (let i = 0; i < 60 && app.exitCode === null; i++) await wait(150);
      if (app.exitCode === null) {
        app.kill();
        stopFailed = true;
        await wait(400);
      } else stopFailed = app.exitCode !== 0;
    }
    const actual = fs.realpathSync(dir);
    if (
      path.dirname(actual) === fs.realpathSync(os.tmpdir()) &&
      /^quicknote-bench-[a-zA-Z0-9]{6}$/.test(path.basename(actual)) &&
      path.basename(actual) === path.basename(dir) &&
      !fs.lstatSync(dir).isSymbolicLink()
    ) {
      await fs.promises.rm(actual, { recursive: true, maxRetries: 8, retryDelay: 250 });
    }
  }
  if (stopFailed) throw new Error("Benchmark application did not exit cleanly");
}

async function openNote(page, filename) {
  const begin = now();
  await page.locator('.tree-note[title="' + filename + '"]').click();
  await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  return ms(begin);
}

async function edit({ root, page, record, memory }) {
  const file = path.join(root, "长文.md");
  const original = fs.readFileSync(file, "utf8");
  assert.equal(original.length, 1e6);
  record.characters = original.length;
  record.openMs = await openNote(page, "长文.md");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await wait(800);
  record.openMemory = memory();
  record.raw = {};
  const sample = async (key, act, scroll = false) => {
    const values = [];
    // Record requestAnimationFrame cadence on a separate run, never
    // mislabel it as the time the engine spent drawing a frame.
    if (framesOnly)
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            const gaps = [];
            let id;
            let last;
            const frame = () => {
              const time = performance.now();
              if (last !== undefined) gaps.push(Math.round((time - last) * 100) / 100);
              else resolve();
              last = time;
              id = requestAnimationFrame(frame);
            };
            window.finishFrameSample = () => {
              cancelAnimationFrame(id);
              return gaps;
            };
            id = requestAnimationFrame(frame);
          }),
      );
    for (let i = 0; i < count; i++) {
      const offset = scroll
        ? await page.locator(".cm-scroller").evaluate((el) => el.scrollTop)
        : null;
      const then = now();
      await act();
      await page.evaluate(
        (before) =>
          new Promise((resolve, reject) => {
            const begin = performance.now();
            const tick = () => {
              if (before === null || document.querySelector(".cm-scroller").scrollTop > before)
                return setTimeout(resolve, 0);
              if (performance.now() - begin > 4000) return reject(Error("Scroll was not applied"));
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
        offset,
      );
      values.push(ms(then));
    }
    if (framesOnly) {
      const gaps = await page.evaluate(() => window.finishFrameSample());
      assert(gaps.length > 0, "No animation frames observed");
      const metric = key.replace("Ms", "FrameGapMs");
      record.raw[metric] = gaps;
      record[metric] = stats(gaps);
    }
    record.raw[key] = values;
    record[key] = stats(values);
  };
  await sample("typeMs", () => page.keyboard.insertText("x"));
  assert((await page.locator(".cm-content").innerText()).includes("行程记录" + "x".repeat(count)));
  await sample("backspaceMs", () => page.keyboard.press("Backspace"));
  assert(!(await page.locator(".cm-content").innerText()).includes("行程记录x"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() =>
    document.querySelector(".save-badge")?.textContent.includes("已保存"),
  );
  assert.equal(fs.readFileSync(file, "utf8"), original, "round trip changed the document");
  const box = await page.locator(".cm-scroller").boundingBox();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height / 2);
  await sample("scrollMs", () => page.mouse.wheel(0, 95), true);
  record.afterMemory = memory();
}
function seedBig(root) {
  for (let i = 0; i < 100; i++) {
    const sub = path.join(root, "项目" + String(i).padStart(2, "0"));
    fs.mkdirSync(sub);
    for (let j = 0; j < 100; j++) {
      const id = i * 100 + j;
      fs.writeFileSync(
        path.join(sub, "笔记" + String(j).padStart(2, "0") + ".md"),
        "# 旅行记录 " +
          id +
          "\n\n" +
          "春天到河边漫步，记下每站的故事。\n".repeat(8) +
          (id === 9999 ? "末站暗号紫丁香" : ""),
      );
    }
  }
}
async function search({ page, invoke, status, record, memory }) {
  const measure = async (query) => {
    const begin = now();
    const hits = await invoke("search_query", {
      workspaceId: status.id,
      query,
      folderRelativePath: null,
      limit: 50,
    });
    const duration = ms(begin);
    if (query === "末站暗号紫丁香") {
      assert.equal(hits.length, 1);
      assert.equal(hits[0].relativePath, "项目99/笔记99.md");
    } else assert.equal(hits.length, 50);
    return duration;
  };
  assert.equal((await invoke("note_list", { workspaceId: status.id })).length, 10000);
  record.firstOpenMs = await openNote(page, "项目00/笔记00.md");
  record.firstSearchMs = await measure("末站暗号紫丁香");
  record.raw = { warmMs: [], commonMs: [] };
  for (let i = 0; i < Math.min(count, 30); i++) {
    record.raw.warmMs.push(await measure("末站暗号紫丁香"));
    record.raw.commonMs.push(await measure("春天到河边"));
  }
  record.warmMs = stats(record.raw.warmMs);
  record.commonMs = stats(record.raw.commonMs);
  await wait(2300);
  record.afterIdleMs = await measure("末站暗号紫丁香");
  record.afterMemory = memory();
}
const small = (binary) =>
  run(
    "small",
    (root) => {
      for (let n = 0; n < 10; n++) fs.writeFileSync(path.join(root, n + ".md"), "旅行记录 " + n);
    },
    async ({ page, record }) => {
      record.firstOpenMs = await openNote(page, "0.md");
    },
    binary,
  );
for (let i = 0; i < rounds; i++) {
  if (paired) {
    const order = i % 2 === 0 ? [previous, exe] : [exe, previous];
    for (const binary of order) await small(binary);
    for (const binary of order) await run("library", seedBig, search, binary);
    continue;
  }
  if (!framesOnly) await small(exe);
  await run("million", (root) => fs.writeFileSync(path.join(root, "长文.md"), million()), edit);
  if (!framesOnly) await run("library", seedBig, search);
}
console.log("Verified", results.results.length, "runs. See", reportFile);

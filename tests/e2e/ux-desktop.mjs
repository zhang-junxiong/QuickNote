// Isolated WebView2 smoke tests. Build the separate QA identity via
// scripts/test-ux.ps1. Do not attach to a running personal QuickNote instance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const qa = path.resolve("src-tauri/target/ux-qa");
const exe = path.join(qa, "quicknote.exe");
const host = "127.0.0.1";
const url = "http://127.0.0.1:35961/";
const binary = fs.readFileSync(exe);
assert(
  binary.includes(Buffer.from("com.quicknote.uxqa.local")) &&
    binary.includes(Buffer.from(url.slice(7, -1))),
  "Only run the dedicated QA build",
);

export async function desktop(name, seed, check) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-ux-"));
  const root = path.join(temp, "笔记"),
    data = path.join(temp, "data");
  for (const dir of [root, data, path.join(temp, "webview")]) fs.mkdirSync(dir);
  const config = {
    workspaceRoot: root,
    theme: "light",
    noteListCollapsed: false,
    quickCaptureShortcut: "Ctrl+Alt+Shift+F6",
  };
  await seed({ temp, root, data, config });
  fs.writeFileSync(path.join(data, "config.json"), JSON.stringify(config));
  const server = await createServer({
    cacheDir: path.join(qa, "cache"),
    server: { host, port: 35961, strictPort: true, hmr: false },
  });
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, host, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const vaultId = randomUUID();
  assert(
    binary.includes(Buffer.from("QUICKNOTE_GITHUB_API_BASE")),
    "Debug GitHub isolation required",
  );
  assert(
    binary.includes(Buffer.from("QUICKNOTE_TEST_GITEE_VAULT_ID")),
    "Debug credential isolation required",
  );
  const output = { checks: [], name };
  const pass = (step) => {
    output.checks.push(step);
    console.log("PASS", step);
  };
  let app, browser, main, invoke;
  async function quit() {
    if (invoke) await invoke("system_request_quit").catch(() => {});
    else if (browser)
      await browser
        .contexts()[0]
        ?.pages()[0]
        ?.evaluate(() => window.__TAURI_INTERNALS__?.invoke("system_request_quit"))
        .catch(() => {});
    await browser?.close().catch(() => {});
    if (app) {
      for (let i = 0; i < 60 && app.exitCode === null; i++) await wait(200);
      if (app.exitCode === null) {
        app.kill();
        throw Error("isolated test process failed to exit normally");
      }
      assert.equal(app.exitCode, 0);
    }
    app = browser = main = invoke = undefined;
  }
  async function launch(args = []) {
    app = spawn(exe, args, {
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        QUICKNOTE_CONFIG_DIR: data,
        ...(config.workspaceRoot ? {} : { QUICKNOTE_QA_PICK_ROOT: root }),
        QUICKNOTE_QA_IMPORT_SOURCE: path.join(temp, "vault-source"),
        QUICKNOTE_QA_IMPORT_PARENT: path.join(temp, "vault-copies"),
        QUICKNOTE_TEST_OPENAI_BASE: "http://127.0.0.1:18923/v1/",
        GITHUB_APP_CLIENT_ID: "synthetic-ux-test",
        GITHUB_APP_SLUG: "synthetic-ux-test",
        QUICKNOTE_GITHUB_API_BASE: "http://127.0.0.1:18921",
        QUICKNOTE_GITHUB_WEB_BASE: "http://127.0.0.1:18921",
        QUICKNOTE_GITEE_API_BASE: "http://127.0.0.1:18922",
        QUICKNOTE_TEST_GITEE_VAULT_ID: vaultId,
        WEBVIEW2_USER_DATA_FOLDER: path.join(temp, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=" +
          port +
          " --remote-debugging-address=" +
          host +
          " --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion",
      },
    });
    const target = "http://" + host + ":" + port;
    for (let i = 0; i < 150; i++) {
      if (app.exitCode !== null) throw Error("QA process exited early");
      try {
        const r = await fetch(target + "/json/list");
        if ((await r.json()).some((p) => p.url.startsWith(url))) break;
      } catch {}
      await wait(200);
    }
    browser = await chromium.connectOverCDP(target, { timeout: 6000 });
    const context = browser.contexts()[0];
    for (let i = 0; i < 100; i++) {
      main = context
        .pages()
        .find((p) => p.url().startsWith(url) && !p.url().includes("#/external"));
      if (main) break;
      await wait(100);
    }
    assert(main, "isolated WebView not found");
    main.setDefaultTimeout(12000);
    invoke = (command, args = {}) =>
      main.evaluate(
        ([cmd, payload]) => window.__TAURI_INTERNALS__.invoke(cmd, payload),
        [command, args],
      );
    await main.waitForFunction(() => !!window.__TAURI_INTERNALS__);
    const status = await invoke("workspace_get_status");
    if (!config.workspaceRoot && !status.configured) assert.equal(status.root, null);
    else assert.equal(status.root.toLowerCase(), root.toLowerCase());
    return { page: main, invoke, context, status };
  }
  try {
    await server.listen();
    const first = await launch();
    await check({
      ...first,
      root,
      data,
      temp,
      pass,
      quit,
      launch,
      qa,
      cli: path.join(path.dirname(exe), "quicknote-cli.exe"),
      vaultId,
      cdp: "http://" + host + ":" + port,
      match: url.slice(7, -1),
    });
    await quit();
    output.success = true;
  } catch (error) {
    console.error("QA failure", error);
    if (main) await main.screenshot({ path: path.join(qa, name + "-failure.png") }).catch(() => {});
    throw error;
  } finally {
    try {
      if (app) await quit();
    } finally {
      await server.close();
      fs.writeFileSync(path.join(qa, name + ".json"), JSON.stringify(output, null, 2));
      // Only remove the freshly allocated synthetic profile after the QA process stops.
      const real = fs.realpathSync(temp);
      if (
        !app &&
        !fs.lstatSync(temp).isSymbolicLink() &&
        path.dirname(real) === fs.realpathSync(os.tmpdir()) &&
        path.basename(real) === path.basename(temp) &&
        /^quicknote-ux-[A-Za-z0-9]{6}$/.test(path.basename(real))
      ) {
        // WebView2 may still be releasing the disposable profile after the host exits.
        try {
          await fs.promises.rm(real, { recursive: true, maxRetries: 6, retryDelay: 250 });
        } catch (error) {
          console.warn("QA temporary profile still in use", path.basename(real), error.code);
        }
      }
    }
  }
}

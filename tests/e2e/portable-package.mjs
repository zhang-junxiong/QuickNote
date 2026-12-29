// Verify a locally built, isolated ZIP, never a user installation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { unzipSync } from "fflate";

const version = process.argv[2];
assert(/^\d+\.\d+\.\d+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$/.test(version));
const base = path.resolve("src-tauri/target/portable");
const archive = path.join(base, "QuickNote_" + version + "_x64-portable.zip");
const bytes = fs.readFileSync(archive);
const hash = (data) => createHash("sha256").update(data).digest("hex");
assert.equal(
  hash(bytes),
  fs
    .readFileSync(archive + ".sha256", "utf8")
    .trim()
    .split(" ")[0]
    .toLowerCase(),
);
const files = unzipSync(bytes);
const ocr = JSON.parse(fs.readFileSync("scripts/ocr-payload.lock.json")).files;
const expected = [
  "quicknote.exe",
  "quicknote-cli.exe",
  "skills/quicknote/SKILL.md",
  "skills/quicknote/agents/openai.yaml",
  "LICENSE",
  "README.md",
  "docs/CLI.md",
  ...Object.keys(ocr).map((p) => "ocr/" + p),
];
assert.deepEqual(Object.keys(files).sort(), expected.sort());
for (const [name, checksum] of Object.entries(ocr))
  assert.equal(hash(files["ocr/" + name]), checksum);
for (const name of ["quicknote.exe", "quicknote-cli.exe"]) {
  assert.equal(hash(files[name]), hash(fs.readFileSync(path.join(base, "build/release", name))));
}
for (const name of [
  "skills/quicknote/SKILL.md",
  "skills/quicknote/agents/openai.yaml",
  "LICENSE",
  "docs/CLI.md",
])
  assert.equal(hash(files[name]), hash(fs.readFileSync(name)));
assert(Buffer.from(files["quicknote.exe"]).includes(Buffer.from("com.quicknote.portable")));
const run = fs.mkdtempSync(path.join(base, "smoke-"));
const unpack = path.join(run, "App");
for (const name of expected) {
  const item = path.resolve(unpack, name);
  assert(item.startsWith(unpack + path.sep));
  fs.mkdirSync(path.dirname(item), { recursive: true });
  fs.writeFileSync(item, files[name], { flag: "wx" });
}
const cli = path.join(unpack, "quicknote-cli.exe");
const command = (args, body = "") =>
  JSON.parse(
    execFileSync(cli, args, { input: body, encoding: "utf8", windowsHide: true, timeout: 12000 }),
  );
assert.equal(command(["--version"]).version, version);
const appData = path.join(run, "Profile");
const notes = path.join(run, "Notes");
fs.mkdirSync(appData);
fs.mkdirSync(path.join(notes, "assets"), { recursive: true });
fs.mkdirSync(path.join(notes, "记录"));
for (const [file, name] of [
  ["report.png", "合成错误记录"],
  ["model.jpg", "合成型号记录"],
]) {
  fs.copyFileSync(
    path.resolve("tests/e2e/bundled-ocr/input/fixture", file),
    path.join(notes, "assets", file),
  );
  fs.writeFileSync(
    path.join(notes, "记录", name + ".md"),
    "# " + name + "\n\n![截图](../assets/" + file + ")\n",
  );
}
fs.writeFileSync(
  path.join(appData, "config.json"),
  JSON.stringify({ theme: "light", quickCaptureShortcut: "Ctrl+Alt+Shift+F6" }),
);
const loopback = "127.0.0.1";
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, loopback, () => {
    const assigned = server.address().port;
    server.close(() => resolve(assigned));
  });
});
const endpoint = "http://" + loopback + ":" + port;
let app, browser, page, invoke;
const report = {
  version,
  files: expected.length,
  sha256: hash(bytes),
  archiveBytes: bytes.length,
  checked: [],
};
function pass(item) {
  report.checked.push(item);
  console.log("PASS", item);
}
pass("ZIP 校验、两份可执行文件、Skill、11 项离线 OCR 和说明文件");
try {
  app = spawn(path.join(unpack, "quicknote.exe"), [], {
    env: {
      ...process.env,
      QUICKNOTE_CONFIG_DIR: appData,
      WEBVIEW2_USER_DATA_FOLDER: path.join(run, "Webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" + port + " --remote-debugging-address=" + loopback,
    },
    windowsHide: true,
    cwd: unpack,
    stdio: "ignore",
  });
  for (let retry = 0; retry < 160; retry++) {
    assert.equal(app.exitCode, null, "isolated process exited early");
    try {
      const response = await (
        await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(900) })
      ).json();
      if (response.some((p) => p.url?.startsWith("http://tauri.localhost/"))) break;
    } catch {
      /* WebView2 is still starting */
    }
    await delay(150);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  for (let attempt = 0; attempt < 120 && !page; attempt++) {
    page = browser
      .contexts()[0]
      .pages()
      .find((p) => p.url().startsWith("http://tauri.localhost/"));
    if (!page) await delay(50);
  }
  assert(page, "WebView2 did not finish navigation");
  page.setDefaultTimeout(25000);
  invoke = (name, args = {}) =>
    page.evaluate(([name, args]) => window.__TAURI_INTERNALS__.invoke(name, args), [name, args]);
  await page.getByRole("heading", { name: "从一个文件夹开始" }).waitFor();
  assert.ok((await page.locator(".start-page").innerText()).includes("免安装版"));
  assert.ok((await page.locator(".start-page").innerText()).includes(version));
  assert.equal(await invoke("system_default_apps_prompt"), false);
  const health = await invoke("system_health_check");
  assert.equal(health.appVersion, version);
  assert.equal(fs.realpathSync(health.configDir), fs.realpathSync(appData));
  assert.equal((await invoke("workspace_list")).length, 0);
  await page.screenshot({ path: path.join(run, "first-launch.png") });
  pass("临时配置启动、免安装标识与版本一致、未提示设置文件关联");
  const status = await invoke("workspace_add_root", { path: notes });
  assert.equal(fs.realpathSync(status.root), fs.realpathSync(notes));
  const target = { workspaceId: status.id, expectedWorkspaceRoot: status.root };
  const grant = await invoke("agent_enable", { ...target, folder: "记录", allowCreate: true });
  try {
    const session = command(["status"]).data.session;
    assert.equal(session, grant.session);
    const reply = command(
      ["capture", "打包测试", "--session", session, "--stdin"],
      "只写入隔离样本",
    );
    assert.equal(reply.ok, true);
    assert.equal(
      fs.readFileSync(path.join(notes, "记录", "打包测试.md"), "utf8"),
      "只写入隔离样本",
    );
  } finally {
    await invoke("agent_revoke");
  }
  pass("解压的 CLI 与主程序联通、受控新建与撤销");
  for (const [query, file] of [
    ["QN7429", "report.png"],
    ["设备", "model.jpg"],
  ]) {
    const result = await invoke("screenshot_search", { ...target, query, cursor: null });
    assert.equal(result.bundled, true);
    assert(
      result.hits.some((h) => h.image.endsWith(file)),
      JSON.stringify(result),
    );
    pass("包内引擎识别 " + query + " · " + file);
  }
  await page.evaluate(() => {
    location.hash = "#/settings?section=software-update";
  });
  await page
    .locator("#software-update")
    .getByText(/手动下载新版 ZIP/)
    .waitFor();
  assert.equal(await page.getByRole("button", { name: "检查更新" }).count(), 0);
  pass("免安装版提示手动更新，无安装版更新入口");
  report.success = true;
} catch (error) {
  console.error("Portable check failed", String(error).slice(0, 560));
  await page?.screenshot({ path: path.join(run, "failure.png") }).catch(() => {});
  throw error;
} finally {
  if (invoke) await invoke("system_request_quit").catch(() => {});
  await browser?.close().catch(() => {});
  if (app) {
    for (let i = 0; i < 80 && app.exitCode === null; i++) await delay(150);
    if (app.exitCode === null) app.kill();
    report.exitCode = app.exitCode;
  }
  fs.writeFileSync(path.join(run, "results.json"), JSON.stringify(report, null, 2));
  console.log(path.basename(run));
}
assert.equal(report.exitCode, 0, "isolated application did not exit cleanly");

import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const results = [];

function record(name, ok, details) {
  results.push({ name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`, details ?? "");
}

const browser = await chromium.connectOverCDP(CDP_URL);
const page = browser
  .contexts()[0]
  .pages()
  .find((candidate) => candidate.url().includes("localhost:1420"));
if (!page) throw new Error("未找到 QuickNote 页面（http://localhost:1420）");
page.setDefaultTimeout(30000);

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m1-e2e-"));
fs.mkdirSync(path.join(workspaceDir, "Inbox"), { recursive: true });
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", "hello.md"),
  "# E2E 笔记\n\n这是前后端通信测试内容。\n",
  "utf8",
);

async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        const value = await window.__TAURI_INTERNALS__.invoke(command, args);
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error };
      }
    },
    { command, args },
  );
}

await page.evaluate(() => {
  location.hash = "#/";
});
await page.waitForSelector(".app-shell");
record("主窗口渲染", true);

// 1) 通过正式前端封装调用 Rust，并验证错误 DTO
await page.evaluate(() => {
  location.hash = "#/settings?section=software-update";
});
await page.getByRole("heading", { name: "设置" }).waitFor();
if (!(await page.locator("details.dev-panel").evaluate((element) => element.open))) {
  await page.locator("details.dev-panel summary").click();
}
await page.getByRole("button", { name: "运行前后端自检" }).click();
await page.locator(".diagnostics").waitFor();
const diagnostics = await page.locator(".diagnostics pre").allInnerTexts();
const health = JSON.parse(diagnostics[0]);
const probe = JSON.parse(diagnostics[1]);
record(
  "前端封装调用 system_health_check",
  health.appVersion === "0.1.0" && typeof health.tauriVersion === "string",
  {
    appVersion: health.appVersion,
    tauriVersion: health.tauriVersion,
    gitAvailable: health.gitAvailable,
  },
);
record(
  "统一错误 DTO 返回",
  probe.code === "WORKSPACE_NOT_CONFIGURED" || probe.code === "NOTE_NOT_FOUND",
  probe,
);

// 2) 原始 IPC：工作区、笔记读取、路径穿越、未实现命令
const setRoot = await invoke("workspace_set_root", { path: workspaceDir });
record(
  "workspace_set_root",
  setRoot.ok === true && setRoot.value?.configured === true,
  setRoot.ok ? { root: setRoot.value.root } : setRoot.error,
);

const list = await invoke("note_list", {});
record(
  "note_list",
  list.ok === true && Array.isArray(list.value) && list.value.length === 1,
  list.ok ? list.value : list.error,
);

const read = await invoke("note_read", { relativePath: "Inbox/hello.md" });
record(
  "note_read",
  read.ok === true && read.value.content.includes("前后端通信测试内容"),
  read.ok ? { revision: read.value.revision, chars: read.value.content.length } : read.error,
);

const traversal = await invoke("note_read", { relativePath: "../escape.md" });
record(
  "路径穿越错误 DTO",
  traversal.ok === false && traversal.error?.code === "PATH_OUTSIDE_WORKSPACE",
  traversal.error,
);

const notConfigured = await invoke("sync_execute", {});
record(
  "未启用同步返回明确错误",
  notConfigured.ok === false && notConfigured.error?.code === "SYNC_DISABLED",
  notConfigured.error,
);

// 3) UI：笔记列表 + 编辑器挂载
await page.evaluate(() => {
  location.hash = "#/";
});
await page.waitForSelector(".note-item");
await page.locator(".note-item").first().click();
await page.waitForSelector(".cm-editor");
record("编辑器挂载与只读预览", true);

fs.mkdirSync(".screenshots", { recursive: true });
await page.screenshot({ path: ".screenshots/m1-main.png" });

// 主题与配置持久化（浅色 -> 深色 -> 跟随系统）
const themeButton = page.locator('button[title^="主题："]');
await themeButton.click();
await themeButton.click();
await page.waitForTimeout(400);
const darkTheme = await page.evaluate(() => document.documentElement.dataset.theme);
const darkConfig = await invoke("config_get", {});
record(
  "暗色主题与配置持久化",
  darkTheme === "dark" && darkConfig.ok === true && darkConfig.value.theme === "dark",
  {
    effectiveTheme: darkTheme,
    savedTheme: darkConfig.ok ? darkConfig.value.theme : darkConfig.error,
  },
);
await page.screenshot({ path: ".screenshots/m1-main-dark.png" });
await themeButton.click();
await page.waitForTimeout(300);

await page.evaluate(() => {
  location.hash = "#/settings";
});
await page.waitForTimeout(600);
await page.screenshot({ path: ".screenshots/m1-settings.png" });

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
await browser.close();
if (failed.length > 0) process.exit(1);

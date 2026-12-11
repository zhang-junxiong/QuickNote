import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const cdpUrl = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const browser = await chromium.connectOverCDP(cdpUrl);
const pages = () => browser.contexts().flatMap((context) => context.pages());
const main = pages().find(
  (page) => page.url().includes("localhost:1420") && !page.url().includes("/external"),
);
assert.ok(main, "未找到测试用 QuickNote 主窗口");

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g1-quit-"));
const base = new URL(main.url());
base.hash = "";

async function invoke(page, command, args = {}) {
  return page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), {
    command,
    args,
  });
}

async function openExternal(name) {
  const file = path.join(temporary, name);
  fs.writeFileSync(file, "# 退出协调测试\n", "utf8");
  const { id } = await invoke(main, "external_open", { path: file });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const page = pages().find((candidate) => candidate.url().includes(`/external?id=${id}`));
    if (page) {
      await page.locator("textarea").waitFor({ timeout: 10000 });
      return { id, page };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("测试外部文档窗口未打开");
}

async function waitForLock(page, locked, timeout = 10000) {
  await page.waitForFunction((expected) => document.body.inert === expected, locked, { timeout });
}

try {
  const workspace = path.join(temporary, "workspace");
  fs.mkdirSync(workspace);
  await invoke(main, "workspace_set_root", { path: workspace });
  const external = await openExternal("ready.md");
  const silent = await openExternal("waiting.md");
  // 保留真实的 WebView 窗口，移除其页面监听器，模拟另一参与窗口尚未回报。
  await silent.page.goto("about:blank");
  await main.goto(`${base.href}#/settings`);
  await main.getByRole("heading", { name: "设置", exact: true }).waitFor({ timeout: 10000 });

  // 主窗口即使在设置页，也必须确认本代退出，并在其他窗口未回报时保持锁定。
  await invoke(main, "system_request_quit");
  await Promise.all([waitForLock(main, true, 4000), waitForLock(external.page, true, 4000)]);
  await external.page.waitForFunction(() => document.querySelector("textarea")?.readOnly === true);
  assert.equal(await external.page.locator("textarea").isEditable(), false);
  console.log("PASS 设置页与已就绪外部窗口在其他窗口等待期间保持锁定");

  await Promise.all([waitForLock(main, false, 12000), waitForLock(external.page, false, 12000)]);
  await external.page.waitForFunction(() => document.querySelector("textarea")?.readOnly === false);
  assert.equal(await external.page.locator("textarea").isEditable(), true);
  console.log("PASS 主进程超时取消后，主窗口和外部窗口同时恢复");

  // 对话框在 body 下，旧版仅冻结 #app 会让它在全局退出期间仍可提交。
  await main.goto(`${base.href}#/`);
  await main.getByRole("button", { name: "新建笔记", exact: true }).click();
  const dialog = main.locator('[role="dialog"][aria-label="新建笔记"]');
  const title = "退出等待期间的笔记";
  const note = path.join(workspace, "Inbox", `${title}.md`);
  await dialog.getByRole("textbox").fill(title);
  const create = dialog.getByRole("button", { name: "创建", exact: true });
  const position = await create.boundingBox();
  assert.ok(position, "已打开创建对话框");

  await invoke(main, "system_request_quit");
  await waitForLock(main, true, 4000);
  await main.mouse.click(position.x + position.width / 2, position.y + position.height / 2);
  await main.keyboard.press("Enter");
  await main.keyboard.press("Escape");
  assert.equal(await main.evaluate(() => document.body.inert), true);
  assert.equal(fs.existsSync(note), false, "退出仍在等待时，对话框不得写入文件");
  assert.equal(await dialog.count(), 1, "退出锁期间不应处理对话框快捷键");
  console.log("PASS 退出等待期间已打开的对话框无法通过鼠标或键盘写入");

  await waitForLock(main, false, 12000);
  assert.equal(await dialog.getByRole("textbox").inputValue(), title);
  await create.click();
  await main.waitForFunction(() => !document.querySelector('[aria-label="新建笔记"]'));
  for (let attempt = 0; attempt < 100 && !fs.existsSync(note); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(fs.existsSync(note), true, "退出取消后应保留输入并恢复正常提交");
  console.log("PASS 取消退出后对话框保留输入并能正常创建笔记");

  await invoke(main, "external_close_window", { id: silent.id });
  if (!silent.page.isClosed()) await silent.page.waitForEvent("close", { timeout: 8000 });
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("所有窗口回报后应用未退出")), 12000);
    browser.once("disconnected", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await invoke(main, "system_request_quit").catch((error) => {
    if (browser.isConnected()) throw error;
  });
  await exited;
  console.log("PASS 全部窗口完成保存后正常退出");
} finally {
  if (browser.isConnected()) await browser.close();
}

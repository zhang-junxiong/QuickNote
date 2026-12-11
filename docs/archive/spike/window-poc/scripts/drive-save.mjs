import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page =
  context.pages().find((p) => p.url().includes("localhost:1420") && !p.url().includes("note.html")) ??
  context.pages()[0];
page.setDefaultTimeout(30000);
const report = {};

function dump() {
  fs.writeFileSync(path.join(ARTIFACTS, "save-drive.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
process.on("uncaughtException", (err) => {
  report.error = String(err);
  dump();
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  report.error = String(err);
  dump();
  process.exit(1);
});

await page.getByRole("button", { name: /5 保存与冲突/ }).click();
await page.waitForTimeout(600);

await page.getByRole("button", { name: "重置共享笔记" }).click();
await page.waitForTimeout(500);
report.initial = await page.getByText(/当前 revision/).innerText();

// 自动保存
const textarea = page.locator("textarea");
await textarea.fill("# 自动保存测试\n\n第一行中文内容\n");
await page.waitForTimeout(2000);
report.autosavePanel = await page.locator("div.panel").first().locator("p.muted").allInnerTexts();

// 外部修改 → 保存应被拒绝
await page.getByRole("button", { name: "模拟外部设备修改" }).click();
await page.waitForTimeout(500);
report.externalStatus = await page.getByText(/已模拟外部修改/).innerText();
await page.getByRole("button", { name: "立即保存" }).click();
await page.waitForTimeout(1000);
report.conflict = await page.locator("p.error-text").first().innerText().catch(() => "");
await page.screenshot({ path: path.join(ARTIFACTS, "08-save-conflict.png"), fullPage: true });

// 重载后应看到外部内容，证明没有被静默覆盖
await page.getByRole("button", { name: "从磁盘重载" }).click();
await page.waitForTimeout(800);
report.reloadedContent = await textarea.inputValue();

// 乱序保存对照
await page.getByRole("button", { name: "并发保存（不排队）" }).click();
await page.waitForTimeout(2500);
report.race = await page
  .locator("p", { has: page.getByText("不排队：", { exact: true }) })
  .innerText();
await page.getByRole("button", { name: "排队保存" }).click();
await page.waitForTimeout(2500);
report.queue = await page
  .locator("p", { has: page.getByText("排队：", { exact: true }) })
  .innerText();

// 跨窗口冲突
await page.getByRole("button", { name: "重置共享笔记" }).click();
await page.waitForTimeout(500);
await page.getByRole("button", { name: "打开第二编辑窗口" }).click();
await page.waitForTimeout(2500);

let notePage = context.pages().find((p) => p.url().includes("note.html"));
if (!notePage) {
  // 某些 WebView2 环境不会自动推送新 target，重连一次
  await browser.close();
  const again = await chromium.connectOverCDP("http://127.0.0.1:9222");
  const ctx2 = again.contexts()[0];
  for (let i = 0; i < 20 && !notePage; i += 1) {
    notePage = ctx2.pages().find((p) => p.url().includes("note.html"));
    if (!notePage) await new Promise((r) => setTimeout(r, 500));
  }
}
if (notePage) {
  notePage.setDefaultTimeout(20000);
  await notePage.getByRole("button", { name: "从磁盘重载" }).click();
  await notePage.waitForTimeout(600);
  await notePage.getByRole("textbox").fill("# 来自第二窗口\n\n第二窗口保存的内容\n");
  await notePage.getByRole("button", { name: /保存（带 revision 校验）/ }).click();
  await notePage.waitForTimeout(1000);
  report.noteWindowStatus = await notePage.locator("p.muted").last().innerText();
  await page.bringToFront();
  await page.getByRole("button", { name: "立即保存" }).click();
  await page.waitForTimeout(1000);
  report.crossWindowConflict = await page.locator("p.error-text").first().innerText().catch(() => "");
} else {
  report.noteWindowStatus = "未找到第二编辑窗口 target";
}
await page.screenshot({ path: path.join(ARTIFACTS, "09-cross-window.png"), fullPage: true });

fs.writeFileSync(path.join(ARTIFACTS, "save-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

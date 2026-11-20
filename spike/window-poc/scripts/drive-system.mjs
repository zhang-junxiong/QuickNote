import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().includes("localhost:1420")) ?? context.pages()[0];
page.setDefaultTimeout(30000);
const report = {};

function dump() {
  fs.writeFileSync(path.join(ARTIFACTS, "system-drive.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
process.on("uncaughtException", (err) => {
  report.error = String(err);
  dump();
  process.exit(1);
});

await page.getByRole("button", { name: /6 快捷键与窗口/ }).click();
await page.waitForTimeout(800);
report.initialStatus = await page.getByText(/当前状态/).innerText();

await page.getByRole("button", { name: "注销" }).click();
await page.waitForTimeout(800);
report.afterUnregister = await page.getByText(/当前状态/).innerText();

await page.getByRole("button", { name: "注册" }).click();
await page.waitForTimeout(800);
report.afterReregister = await page.getByText(/当前状态/).innerText();

// 重复注册应在 UI 显示错误
await page.getByRole("button", { name: "注册" }).click();
await page.waitForTimeout(800);
report.duplicateRegister = await page.locator("p.error-text").first().innerText().catch(() => "");

// 快速记录窗口
await page.getByRole("button", { name: "打开快速记录窗口" }).click();
await page.waitForTimeout(2500);
let quick = context.pages().find((p) => p.url().includes("quick.html"));
if (!quick) {
  for (let i = 0; i < 10 && !quick; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    quick = context.pages().find((p) => p.url().includes("quick.html"));
  }
}
if (quick) {
  quick.setDefaultTimeout(20000);
  await quick.locator("textarea").fill("快速记录窗口测试：中文输入与保存到 Inbox。");
  await quick.getByRole("button", { name: "保存并继续" }).click();
  await quick.waitForTimeout(1200);
  report.quickStatus = await quick.locator("p.status").innerText();
  await quick.screenshot({ path: path.join(ARTIFACTS, "10-quick-window.png") });
} else {
  report.quickStatus = "未找到快速记录窗口 target";
}

await page.screenshot({ path: path.join(ARTIFACTS, "11-system.png"), fullPage: true });
dump();
await browser.close();

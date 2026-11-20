import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page =
  browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420")) ??
  browser.contexts()[0].pages()[0];
page.setDefaultTimeout(30000);

const report = {};
await page.getByRole("button", { name: /4 图片与附件/ }).click();
await page.getByRole("button", { name: "从剪贴板保存图片" }).click();
await page.waitForTimeout(1200);

const message = await page.locator("p.ok").first().innerText().catch(() => "");
const error = await page.locator("p.error-text").first().innerText().catch(() => "");
const resultText = await page.locator("div.result").first().innerText().catch(() => "");
report.saveResult = { message, error, resultText };

await page.getByRole("button", { name: "刷新附件列表" }).click();
await page.waitForTimeout(600);
const fileCount = await page.locator("ul.file-list li").count();
report.assetCount = fileCount;
report.assetList = await page.locator("ul.file-list li").allInnerTexts();

await page.getByRole("button", { name: "尝试读取 ../outside.md" }).click();
await page.waitForTimeout(800);
report.pathTraversal = await page.locator("div.panel:has-text('路径安全') p").first().innerText().catch(() => "");

await page.screenshot({ path: path.join(ARTIFACTS, "07-assets.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "assets-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

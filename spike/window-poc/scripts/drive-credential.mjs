import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page =
  context.pages().find((p) => p.url().includes("localhost:1420") && !p.url().includes("quick")) ??
  context.pages()[0];
page.setDefaultTimeout(20000);
const report = {};

await page.getByRole("button", { name: /7 凭据存储/ }).click();
await page.waitForTimeout(600);

await page.getByRole("button", { name: "写入/更新" }).click();
await page.waitForTimeout(800);
report.stored = await page.locator("p", { hasText: "已写入：" }).innerText().catch(() => "");

await page.getByRole("button", { name: "读取" }).click();
await page.waitForTimeout(800);
report.read = await page.locator("p", { hasText: "读取结果：" }).innerText().catch(() => "");

await page.getByRole("button", { name: "删除" }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "读取" }).click();
await page.waitForTimeout(800);
report.afterDelete = await page.locator("p", { hasText: "读取结果：" }).innerText().catch(() => "");

await page.screenshot({ path: path.join(ARTIFACTS, "12-credential.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "credential-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

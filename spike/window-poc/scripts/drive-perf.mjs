import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().includes("localhost:1420")) ?? context.pages()[0];
page.setDefaultTimeout(20000);
const report = {};

async function trigger(label) {
  await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(text),
    );
    if (button) setTimeout(() => button.click(), 0);
  }, label);
}

async function prepare() {
  await page.reload();
  await page.getByText("QuickNote 技术验证 Spike").first().waitFor();
  await page.getByRole("button", { name: /2 编辑器往返/ }).click();
  await page.getByRole("button", { name: "Typora 式 IR" }).click();
  await page.locator(".vditor").first().waitFor({ state: "visible" });
  await page.waitForTimeout(1200);
}

// 100KB
await prepare();
await trigger("100KB");
try {
  await page.getByText(/100KB 测试完成/).waitFor({ timeout: 180000 });
  report.perf100 = await page.getByText(/100KB 测试完成/).innerText();
} catch (err) {
  report.perf100 = `未完成：${String(err).slice(0, 200)}`;
}
await page.screenshot({ path: path.join(ARTIFACTS, "13-perf-100kb.png"), fullPage: true }).catch(() => {});

// 1MB：单独刷新后测试，失败时记录为无响应
await prepare();
await trigger("1MB");
try {
  await page.getByText(/1MB 测试完成/).waitFor({ timeout: 240000 });
  report.perf1m = await page.getByText(/1MB 测试完成/).innerText();
} catch (err) {
  report.perf1m = `未完成（超过 240 秒或页面无响应）：${String(err).slice(0, 200)}`;
}
await page.screenshot({ path: path.join(ARTIFACTS, "14-perf-1mb.png"), fullPage: true }).catch(() => {});

fs.writeFileSync(path.join(ARTIFACTS, "perf-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close().catch(() => {});

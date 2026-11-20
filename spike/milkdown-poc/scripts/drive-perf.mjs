import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9224");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(60000);
const report = {};

await page.getByRole("button", { name: /4 大文档性能/ }).click();
await page.waitForTimeout(500);

async function trigger(label) {
  await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
    if (button) setTimeout(() => button.click(), 0);
  }, label);
}

await trigger("100KB");
try {
  await page.getByText(/100KB 完成/).waitFor({ timeout: 180000 });
  report.perf100 = await page.getByText(/100KB 完成/).innerText();
} catch (err) {
  report.perf100 = `未完成：${String(err).slice(0, 160)}`;
}
await page.screenshot({ path: path.join(ARTIFACTS, "06-milkdown-perf-100kb.png"), fullPage: true });

await trigger("1MB");
try {
  await page.getByText(/1MB 完成/).waitFor({ timeout: 300000 });
  report.perf1m = await page.getByText(/1MB 完成/).innerText();
} catch (err) {
  report.perf1m = `未完成（超过 300 秒或页面无响应）：${String(err).slice(0, 160)}`;
}
await page.screenshot({ path: path.join(ARTIFACTS, "07-milkdown-perf-1mb.png"), fullPage: true }).catch(() => {});

report.table = await page.locator("div.panel table.grid tbody tr").evaluateAll((trs) =>
  trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())),
).catch(() => []);
fs.writeFileSync(path.join(ARTIFACTS, "milkdown-perf.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close().catch(() => {});

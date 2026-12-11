import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9224");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
if (!page) throw new Error("Milkdown page not found");
page.setDefaultTimeout(60000);
const report = {};

await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
await page.locator(".ProseMirror").first().waitFor({ state: "visible" });
await page.waitForTimeout(800);

await page.getByRole("button", { name: /运行往返测试/ }).click();
await page.getByText(/完成：24 个样本/).waitFor({ timeout: 180000 });
report.summary = await page.getByText(/完成：24 个样本/).innerText();
report.rows = await page.locator('div.panel:has-text("往返结果") table.grid tbody tr').evaluateAll((trs) =>
  trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())),
);
await page.getByRole("button", { name: "导出报告" }).click();
await page.waitForTimeout(500);
report.exportLine = await page.getByText(/证据文件：/).innerText();
await page.screenshot({ path: path.join(ARTIFACTS, "01-milkdown-roundtrip.png"), fullPage: true });

// 源码模式
await page.getByRole("button", { name: /2 源码模式与历史/ }).click();
await page.locator(".ProseMirror").first().waitFor({ state: "visible" });
await page.getByRole("button", { name: "WYSIWYG → 源码区" }).click();
await page.waitForTimeout(400);
report.sourceText = await page.locator("textarea").inputValue();
await page.screenshot({ path: path.join(ARTIFACTS, "02-milkdown-source.png"), fullPage: true });
await page.getByRole("button", { name: "源码区 → WYSIWYG" }).click();
await page.waitForTimeout(500);
report.sourceApplyStatus = await page.locator("p.muted").last().innerText();

// 图片
await page.getByRole("button", { name: /5 图片与附件/ }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "从剪贴板保存图片" }).click();
await page.waitForTimeout(800);
report.assetText = await page.locator("div.panel p.muted").first().innerText().catch(() => "");
report.assetCount = await page.locator("ul.log li").count();
await page.screenshot({ path: path.join(ARTIFACTS, "03-milkdown-assets.png"), fullPage: true });

fs.writeFileSync(path.join(ARTIFACTS, "milkdown-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

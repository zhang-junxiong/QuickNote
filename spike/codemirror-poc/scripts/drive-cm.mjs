import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9225");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1430"));
if (!page) throw new Error("CodeMirror page not found");
page.setDefaultTimeout(60000);
const report = {};

await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
await page.locator(".cm-content").first().waitFor({ state: "visible" });
await page.waitForTimeout(600);

await page.getByRole("button", { name: /运行往返测试/ }).click();
await page.getByText(/完成：24 个样本/).waitFor({ timeout: 120000 });
report.summary = await page.getByText(/完成：24 个样本/).innerText();
report.rows = await page.locator('div.panel:has-text("往返结果") table.grid tbody tr').evaluateAll((trs) =>
  trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())),
);

await page.getByRole("button", { name: "验证行内渲染不改源码" }).click();
await page.waitForTimeout(1500);
report.integrityStatus = await page.getByText(/通过：行内渲染|失败：渲染切换/).innerText().catch(() => "");
report.integrityRows = await page.locator('div.panel:has-text("渲染完整性检查") table.grid tbody tr').evaluateAll((trs) =>
  trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())),
);
await page.getByRole("button", { name: "导出报告" }).click();
await page.waitForTimeout(500);
report.exportLine = await page.getByText(/证据文件：/).innerText();
await page.screenshot({ path: path.join(ARTIFACTS, "01-cm-roundtrip.png"), fullPage: true });

// 行内渲染开关
await page.getByRole("button", { name: /2 行内渲染/ }).click();
await page.locator(".cm-content").first().waitFor({ state: "visible" });
await page.waitForTimeout(400);
await page.getByRole("button", { name: "关闭行内渲染" }).click();
await page.waitForTimeout(500);
report.renderOffMessage = await page.getByText(/通过：渲染关闭后源码完全一致|失败：渲染切换/).innerText().catch(() => "");
await page.getByRole("button", { name: "开启行内渲染" }).click();
await page.waitForTimeout(500);
report.renderOnMessage = await page.getByText(/通过：渲染开启后源码完全一致|失败：渲染切换/).innerText().catch(() => "");
await page.screenshot({ path: path.join(ARTIFACTS, "02-cm-inline.png"), fullPage: true });

// 图片
await page.getByRole("button", { name: /5 图片与附件/ }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: "从剪贴板保存图片" }).click();
await page.waitForTimeout(800);
report.assetText = await page.locator("div.panel p.muted").first().innerText().catch(() => "");
report.assetCount = await page.locator("ul.log li").count();
await page.screenshot({ path: path.join(ARTIFACTS, "03-cm-assets.png"), fullPage: true });

fs.writeFileSync(path.join(ARTIFACTS, "cm-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

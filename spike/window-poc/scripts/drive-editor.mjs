import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page =
  context.pages().find((p) => p.url().includes("localhost:1420")) ?? context.pages()[0];
page.setDefaultTimeout(90000);
await page.getByText("QuickNote 技术验证 Spike").first().waitFor();

const report = { steps: [], roundtrip: {}, modes: [], consoleErrors: [] };

function dumpReport() {
  fs.writeFileSync(
    path.join(ARTIFACTS, "editor-drive.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
}

process.on("uncaughtException", (err) => {
  report.error = String(err);
  dumpReport();
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  report.error = String(err);
  dumpReport();
  process.exit(1);
});
page.on("console", (msg) => {
  if (msg.type() === "error") report.consoleErrors.push(msg.text());
});

async function shot(name) {
  const file = path.join(ARTIFACTS, name);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

report.steps.push({ step: "启动页面", url: page.url(), ok: true });
await shot("01-environment.png");

// 进入编辑器页
await page.getByRole("button", { name: /2 编辑器往返/ }).click();
await page.getByRole("button", { name: "Typora 式 IR" }).click();
await page.locator(".vditor").first().waitFor({ state: "visible" });
await page.waitForTimeout(1500);
await shot("02-editor-ir.png");

async function runRoundTrip(modeLabel, screenshotName) {
  const runButton = page.getByRole("button", { name: /运行往返测试/ });
  if (await runButton.isDisabled()) {
    await page.waitForTimeout(1000);
  }
  await runButton.click();
  await page.getByText(/完成：24 个样本/).waitFor({ timeout: 120000 });
  const status = await page.getByText(/完成：24 个样本/).innerText();
  const rows = await page.locator('div.panel:has-text("往返结果") table.grid tbody tr').evaluateAll((trs) =>
    trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())),
  );
  await page.getByRole("button", { name: "导出报告" }).click();
  const exportLine = await page.getByText(/证据文件/).innerText();
  const shotPath = await shot(screenshotName);
  return { modeLabel, status, rows, exportLine, screenshot: shotPath };
}

// IR 模式
const ir = await runRoundTrip("IR", "03-roundtrip-ir.png");
report.roundtrip = ir;
report.modes.push({ mode: "ir", status: ir.status, rows: ir.rows });

// SV 源码模式
await page.getByRole("button", { name: "源码 SV" }).click();
await page.waitForTimeout(1200);
const sv = await runRoundTrip("SV", "04-roundtrip-sv.png");
report.modes.push({ mode: "sv", status: sv.status, rows: sv.rows });

// WYSIWYG 模式
await page.getByRole("button", { name: "WYSIWYG" }).click();
await page.waitForTimeout(1200);
const wysiwyg = await runRoundTrip("WYSIWYG", "05-roundtrip-wysiwyg.png");
report.modes.push({ mode: "wysiwyg", status: wysiwyg.status, rows: wysiwyg.rows });

dumpReport();
await browser.close();

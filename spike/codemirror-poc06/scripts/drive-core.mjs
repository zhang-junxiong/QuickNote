import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("0.6 page not found");
page.setDefaultTimeout(60000);
page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack || String(e)).slice(0, 800)));
const report = {};
const getDoc = () => page.evaluate(() => window.__cmView?.state.doc.toString() ?? "");

await page.getByText("QuickNote Phase 0.6").first().waitFor();
await page.screenshot({ path: path.join(ARTIFACTS, "01-start.png"), fullPage: true });

// 1. 24 样本
await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "运行 24 样本往返" }).click();
const done = page.locator("p.muted", { hasText: /完成：24 个样本/ });
await done.waitFor({ timeout: 180000 });
report.roundtrip = await done.innerText();
await page.getByRole("button", { name: "验证 Widget/选区不改源码" }).click();
const integrityText = page.locator("p.ok, p.bad", { hasText: /Widget、Decoration|渲染或选区/ });
await integrityText.waitFor({ timeout: 60000 });
report.integrity = await integrityText.innerText();
await page.getByRole("button", { name: "导出报告" }).click();
const exportLine = page.locator("p.muted", { hasText: /证据：/ });
await exportLine.waitFor({ timeout: 20000 });
report.exportLine = await exportLine.innerText();
await page.screenshot({ path: path.join(ARTIFACTS, "02-roundtrip.png"), fullPage: true });

// 2. 表格
await page.getByRole("button", { name: /2 表格 Widget/ }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "载入表格样本" }).click();
await page.waitForTimeout(800);
report.tableWidgetCount = await page.locator(".cm-table-widget").count();
const beforeTable = await getDoc();
const cell = page.locator('.cm-table-cell[data-row="1"][data-col="0"]');
await cell.fill("香蕉");
await cell.press("Tab");
await page.waitForTimeout(800);
const afterCell = await getDoc();
report.tableCellEdit = {
  sourceChanged: beforeTable !== afterCell,
  containsEditedCell: afterCell.includes("| 香蕉 |"),
  changedOnlyCellRange:
    beforeTable.split("\n").filter((l, i) => l !== afterCell.split("\n")[i]).length === 1,
  activeCell: await page.evaluate(() => {
    const el = document.activeElement;
    return el && el.dataset ? { row: el.dataset.row, col: el.dataset.col, value: el.value } : null;
  }),
};
await page.locator('.cm-table-widget button[data-action="add-row"]').click();
await page.waitForTimeout(600);
const afterAddRow = await getDoc();
report.tableAfterAddRow = {
  tableLines: afterAddRow.split("\n").filter((l) => l.startsWith("|")).length,
};
await page.locator('.cm-table-widget button[data-action="add-column"]').click();
await page.waitForTimeout(600);
const afterAddColumn = await getDoc();
report.tableAfterAddColumn = {
  header: afterAddColumn.split("\n").find((l) => l.startsWith("|")),
};
await page.locator('.cm-table-widget button[data-action="delete-row"]').click();
await page.waitForTimeout(400);
await page.locator('.cm-table-widget button[data-action="delete-column"]').click();
await page.waitForTimeout(600);
report.tableAfterDelete = (await getDoc()).split("\n").filter((l) => l.startsWith("|"));
await page.screenshot({ path: path.join(ARTIFACTS, "03-table.png"), fullPage: true });

// 3. 图片
await page.getByRole("button", { name: /3 图片 Widget/ }).click();
await page.waitForTimeout(700);
await page.getByRole("button", { name: "粘贴剪贴板图片" }).click();
await page.waitForTimeout(2000);
const images = page.locator(".cm-image-widget img");
report.imageWidgetCount = await page.locator(".cm-image-widget").count();
report.imageLoaded = await images
  .first()
  .evaluate((img) => ({ width: img.naturalWidth, height: img.naturalHeight, src: img.src }))
  .catch(() => null);
report.imageMeta = await page.locator(".cm-image-meta").first().innerText().catch(() => "");
await page.getByRole("button", { name: "插入越界路径" }).click();
await page.waitForTimeout(800);
report.imageUnsafeTraversal = await page
  .locator(".cm-image-error", { hasText: "../secret.png" })
  .innerText()
  .catch(() => "");
await page.getByRole("button", { name: "插入远程 URL" }).click();
await page.waitForTimeout(800);
report.imageUnsafeProtocol = await page
  .locator(".cm-image-error", { hasText: "evil.example" })
  .innerText()
  .catch(() => "");
await page.getByRole("button", { name: "插入不存在文件" }).click();
await page.waitForTimeout(1200);
report.imageMissing = await page
  .locator(".cm-image-error", { hasText: "not-exist.png" })
  .innerText()
  .catch(() => "");
await page.screenshot({ path: path.join(ARTIFACTS, "04-image.png"), fullPage: true });

// 4. 代码块
await page.getByRole("button", { name: /4 代码块/ }).click();
await page.waitForTimeout(700);
await page.getByRole("button", { name: "载入代码块样本" }).click();
await page.waitForTimeout(1200);
report.codeHeaders = await page.locator(".cm-code-header").count();
report.codeLangs = await page.locator(".cm-code-lang").allInnerTexts();
report.codeHighlightSpans = await page.evaluate(() => {
  const content = document.querySelector(".cm-content");
  if (!content) return 0;
  let count = 0;
  content.querySelectorAll("span").forEach((span) => {
    const color = getComputedStyle(span).color;
    const parentColor = span.parentElement ? getComputedStyle(span.parentElement).color : "";
    if (color && color !== parentColor) count += 1;
  });
  return count;
});
const codeBefore = await getDoc();
await page.locator(".cm-code-header button").first().click();
await page.waitForTimeout(600);
report.copyButtonText = await page.locator(".cm-code-header button").first().innerText();
report.codeDocUnchanged = codeBefore === (await getDoc());
report.fenceSourcePreserved = codeBefore.includes("```ts") && codeBefore.includes("```python");
await page.screenshot({ path: path.join(ARTIFACTS, "05-code.png"), fullPage: true });

fs.writeFileSync(path.join(ARTIFACTS, "core-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

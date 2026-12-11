import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("0.6 page not found");
page.setDefaultTimeout(45000);
const report = {};
const getDoc = () => page.evaluate(() => window.__cmView?.state.doc.toString() ?? "");

// 表格 Shift+Tab
await page.getByRole("button", { name: /2 表格 Widget/ }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "载入表格样本" }).click();
await page.waitForTimeout(800);
const before = await getDoc();
await page.locator('.cm-table-cell[data-row="1"][data-col="1"]').focus();
await page.keyboard.press("Shift+Tab");
await page.waitForTimeout(600);
report.shiftTab = {
  active: await page.evaluate(() => {
    const el = document.activeElement;
    return el && el.dataset ? { row: el.dataset.row, col: el.dataset.col, value: el.value } : null;
  }),
  docUnchanged: (await getDoc()) === before,
};

// 代码块内编辑
await page.getByRole("button", { name: /4 代码块/ }).click();
await page.waitForTimeout(700);
await page.getByRole("button", { name: "载入代码块样本" }).click();
await page.waitForTimeout(1000);
const codeDoc = await getDoc();
const pos = await page.evaluate(() => window.__cmView.state.doc.toString().indexOf("const answer"));
const coords = await page.evaluate((p) => {
  const c = window.__cmView.coordsAtPos(p + 3);
  return c ? { x: c.left, y: c.top } : null;
}, pos);
await page.mouse.click(coords.x + 1, coords.y + 8);
await page.waitForTimeout(300);
await page.keyboard.press("End");
await page.keyboard.type(" // edited");
await page.waitForTimeout(600);
const editedDoc = await getDoc();
report.codeEdit = {
  inserted: editedDoc.includes("const answer: number = 42; // edited"),
  fenceIntact: editedDoc.split("\n").filter((l) => /^\s*(```|~~~)/.test(l)).length === 6,
  headers: await page.locator(".cm-code-header").count(),
  langs: await page.locator(".cm-code-lang").allInnerTexts(),
};
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
report.codeEdit.undoRestored = (await getDoc()) === codeDoc;

await page.screenshot({ path: path.join(ARTIFACTS, "12-code-edit.png") });
fs.writeFileSync(path.join(ARTIFACTS, "code-edit-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

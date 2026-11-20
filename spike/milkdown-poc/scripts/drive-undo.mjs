import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9224");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(30000);
const report = {};

await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
const editable = page.locator(".ProseMirror").first();
await editable.waitFor({ state: "visible" });
await editable.click();
await page.keyboard.press("Control+End");
await page.keyboard.type(" UNDO-MD-123", { delay: 40 });
report.afterType = await editable.innerText();
await page.keyboard.press("Control+z");
await page.waitForTimeout(600);
report.afterUndo = await editable.innerText();
await page.keyboard.press("Control+y");
await page.waitForTimeout(600);
report.afterRedo = await editable.innerText();
report.undoWorked = !report.afterUndo.includes("UNDO-MD-123");
report.redoWorked = report.afterRedo.includes("UNDO-MD-123");

// 源码模式往返后历史是否保留
await page.getByRole("button", { name: /2 源码模式与历史/ }).click();
await page.waitForTimeout(500);
await page.getByRole("button", { name: "WYSIWYG → 源码区" }).click();
await page.waitForTimeout(300);
const source = await page.locator("textarea").inputValue();
await page.getByRole("button", { name: "源码区 → WYSIWYG" }).click();
await page.waitForTimeout(600);
await page.locator(".ProseMirror").first().click();
await page.keyboard.press("Control+End");
await page.keyboard.type(" AFTER-SOURCE", { delay: 40 });
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
const afterSourceUndo = await page.locator(".ProseMirror").first().innerText();
report.sourceRoundTrip = {
  sourceTail: source.slice(-60),
  historyPreserved: !afterSourceUndo.includes("AFTER-SOURCE"),
};

await page.screenshot({ path: path.join(ARTIFACTS, "05-milkdown-undo.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "milkdown-undo.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

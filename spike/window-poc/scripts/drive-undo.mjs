import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(30000);
const report = {};

await page.getByRole("button", { name: /2 编辑器往返/ }).click();
await page.getByRole("button", { name: "Typora 式 IR" }).click();
await page.locator(".vditor-ir .vditor-reset").first().waitFor({ state: "visible" });
await page.waitForTimeout(800);
const editable = page.locator(".vditor-ir .vditor-reset").first();
await editable.click();
await page.keyboard.type("undo-redo-test-123", { delay: 40 });
report.afterType = await editable.innerText();
await page.keyboard.press("Control+z");
await page.waitForTimeout(400);
report.afterUndo = await editable.innerText();
await page.keyboard.press("Control+y");
await page.waitForTimeout(400);
report.afterRedo = await editable.innerText();
report.undoRestored = report.afterUndo !== report.afterType;
report.redoRestored = report.afterRedo === report.afterType;

await page.screenshot({ path: path.join(ARTIFACTS, "17-undo-redo.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "undo-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

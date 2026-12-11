import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9225");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1430"));
page.setDefaultTimeout(30000);
const report = {};

await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
const content = page.locator(".cm-content").first();
await content.waitFor({ state: "visible" });
await content.click();
await page.keyboard.press("Control+End");
await page.keyboard.type(" UNDO-CM-123", { delay: 40 });
report.afterType = await content.innerText();
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
report.afterUndo = await content.innerText();
await page.keyboard.press("Control+y");
await page.waitForTimeout(500);
report.afterRedo = await content.innerText();
report.undoWorked = !report.afterUndo.includes("UNDO-CM-123");
report.redoWorked = report.afterRedo.includes("UNDO-CM-123");

// 行内渲染开关后历史是否保留
await page.getByRole("button", { name: /2 行内渲染/ }).click();
const inlineContent = page.locator(".cm-content").first();
await inlineContent.waitFor({ state: "visible" });
await inlineContent.click();
await page.keyboard.press("Control+End");
await page.keyboard.type(" RENDER-TOGGLE", { delay: 40 });
await page.getByRole("button", { name: "关闭行内渲染" }).click();
await page.waitForTimeout(300);
await page.getByRole("button", { name: "开启行内渲染" }).click();
await page.waitForTimeout(300);
await inlineContent.click();
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
const afterToggleUndo = await inlineContent.innerText();
report.renderToggle = {
  historyPreserved: !afterToggleUndo.includes("RENDER-TOGGLE"),
  textTail: afterToggleUndo.slice(-80),
};

await page.screenshot({ path: path.join(ARTIFACTS, "05-cm-undo.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "cm-undo.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "..", "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().includes("localhost:1420")) ?? context.pages()[0];
page.setDefaultTimeout(30000);
const report = {};

await page.reload();
await page.getByText("QuickNote 技术验证 Spike").first().waitFor();
await page.getByRole("button", { name: /2 编辑器往返/ }).click();
await page.getByRole("button", { name: "Typora 式 IR" }).click();
await page.locator(".vditor-ir .vditor-reset").waitFor({ state: "visible" });
await page.waitForTimeout(1000);

const editable = page.locator(".vditor-ir .vditor-reset").first();
await editable.click();
await page.keyboard.type("undo-test-abc", { delay: 40 });
report.afterType = await editable.innerText();
await page.keyboard.press("Control+z");
await page.waitForTimeout(400);
report.afterUndo1 = await editable.innerText();
await page.keyboard.press("Control+y");
await page.waitForTimeout(400);
report.afterRedo = await editable.innerText();

// 合成 composition 事件（仅验证事件处理，不等同真实输入法）
report.composition = await page.evaluate(async () => {
  const el = document.querySelector(".vditor-ir .vditor-reset");
  if (!el) return "no editable";
  el.focus();
  const before = el.innerText;
  el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  el.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "zhong" }));
  document.execCommand("insertText", false, "中文");
  el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
  await new Promise((r) => setTimeout(r, 200));
  return { before, after: el.innerText };
});

await page.screenshot({ path: path.join(ARTIFACTS, "15-undo-ime.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "ime-undo-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

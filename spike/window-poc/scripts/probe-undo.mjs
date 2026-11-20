import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(20000);

const labels = await page.$$eval(".vditor-toolbar button", (bs) =>
  bs.map((b) => ({ label: b.getAttribute("aria-label") || b.title, cls: b.className })),
);
console.log("toolbar:", labels);

const editable = page.locator(".vditor-ir .vditor-reset").first();
await editable.click();
await page.keyboard.type("-undo2", { delay: 40 });
console.log("typed:", await editable.innerText());

const undo = page.locator('.vditor-toolbar button[aria-label="撤销"]');
console.log("undo buttons:", await undo.count());
if (await undo.count()) {
  await undo.first().click();
  await page.waitForTimeout(500);
  console.log("after toolbar undo:", await editable.innerText());
}

await page.keyboard.press("Control+z");
await page.waitForTimeout(300);
console.log("after ctrl+z:", await editable.innerText());
await page.keyboard.press("Control+y");
await page.waitForTimeout(300);
console.log("after ctrl+y:", await editable.innerText());

await browser.close();

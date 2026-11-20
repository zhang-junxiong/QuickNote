import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(20000);

const editable = page.locator(".vditor-ir .vditor-reset").first();
const text = () => editable.innerText();

await editable.click();
await page.keyboard.type("AAA", { delay: 60 });
console.log("after AAA:", await text());
await page.waitForTimeout(1500);
await page.keyboard.press("Control+z");
await page.waitForTimeout(600);
console.log("after ctrl+z (1.5s):", await text());

await page.keyboard.type("BBB", { delay: 60 });
await page.waitForTimeout(1500);
const undoButton = page.locator('.vditor-toolbar button[aria-label^="撤销"]');
console.log("undo button count:", await undoButton.count());
if (await undoButton.count()) {
  await undoButton.first().click();
  await page.waitForTimeout(600);
  console.log("after toolbar undo:", await text());
}
await page.keyboard.press("Control+y");
await page.waitForTimeout(600);
console.log("after ctrl+y:", await text());

await browser.close();

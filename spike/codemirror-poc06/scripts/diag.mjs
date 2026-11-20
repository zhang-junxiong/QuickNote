import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const ctx = browser.contexts()[0];
const pages = ctx.pages().map((p) => p.url());
console.log("pages:", pages);
const page = ctx.pages().find((p) => p.url().includes("localhost:1440"));
if (!page) {
  console.log("no 0.6 page");
  process.exit(1);
}
page.on("console", (m) => console.log("CONSOLE", m.type(), m.text().slice(0, 400)));
page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 800)));
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
console.log("title:", await page.title());
console.log("hasView:", await page.evaluate(() => !!window.__cmView));
console.log("bodyText:", (await page.locator("body").innerText()).slice(0, 1200));
await browser.close();

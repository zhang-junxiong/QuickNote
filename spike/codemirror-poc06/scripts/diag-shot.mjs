import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("no page");
console.log("url:", page.url());
console.log("viewport:", page.viewportSize());
console.log("doc:", await page.evaluate(() => window.__cmView?.state.doc.length ?? -1));
console.log("body:", await page.evaluate(() => ({
  scrollHeight: document.body.scrollHeight,
  innerHeight: window.innerHeight,
  tabs: document.querySelectorAll("nav.tabs button").length,
})));
await page.screenshot({ path: "artifacts/diag-shot.png" });
console.log("screenshot ok (viewport)");
try {
  await page.screenshot({ path: "artifacts/diag-shot-full.png", fullPage: true });
  console.log("screenshot ok (full)");
} catch (err) {
  console.log("full screenshot failed:", String(err).slice(0, 200));
}
await browser.close();

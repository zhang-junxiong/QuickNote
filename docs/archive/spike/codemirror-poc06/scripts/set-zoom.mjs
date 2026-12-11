import { chromium } from "playwright-core";

const factor = process.argv[2] ?? "200";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("no page");
await page.getByRole("button", { name: /6 性能与 DPI/ }).click();
await page.waitForTimeout(400);
await page.getByRole("button", { name: `${factor}%`, exact: true }).click();
await page.waitForTimeout(1500);
await page.evaluate(() => window.__cmView?.focus());
await page.bringToFront();
console.log("zoom set", factor);
await browser.close();

import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9225");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1430"));
page.setDefaultTimeout(20000);
await page.getByRole("button", { name: /3 中文输入法/ }).click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "开始记录" }).click();
await page.waitForTimeout(400);
await page.locator(".cm-content").first().click();
console.log("codemirror IME ready");
await browser.close();

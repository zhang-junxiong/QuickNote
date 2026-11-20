import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1420"));
page.setDefaultTimeout(20000);
await page.getByRole("button", { name: /3 中文输入法/ }).click();
await page.waitForTimeout(1000);
await page.getByRole("button", { name: "开始记录" }).click();
await page.waitForTimeout(500);
const editable = page.locator(".vditor-ir .vditor-reset").first();
await editable.click();
console.log("IME ready; logging active");
await browser.close();

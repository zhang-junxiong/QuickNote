import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9225");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1430"));
page.setDefaultTimeout(30000);

await page.getByRole("button", { name: /1 编辑器与往返/ }).click();
await page.waitForTimeout(700);
await page.getByRole("button", { name: "验证行内渲染不改源码" }).click();
await page.waitForTimeout(2000);
console.log("STATUS:", await page.getByText(/通过：行内渲染|失败：渲染切换/).innerText().catch(() => ""));
const rows = await page
  .locator('div.panel:has-text("渲染完整性检查") table.grid tbody tr')
  .allInnerTexts()
  .catch(() => []);
console.log("ROWS:", JSON.stringify(rows, null, 2));

await page.getByRole("button", { name: /F02 强调与删除线/ }).click();
await page.waitForTimeout(400);
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.waitForTimeout(500);
await page.screenshot({ path: "artifacts/02b-cm-marker-hide.png", fullPage: true });
await browser.close();

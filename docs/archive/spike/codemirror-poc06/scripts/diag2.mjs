import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("no page");
page.on("console", (m) => {
  if (m.type() !== "debug") console.log("CONSOLE", m.type(), m.text().slice(0, 400));
});
page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack || String(e)).slice(0, 1200)));
page.setDefaultTimeout(180000);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "运行 24 样本往返" }).click();
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(1000);
  const texts = await page.locator("p.muted").allInnerTexts();
  const status = texts.find((t) => t.startsWith("完成") || t.startsWith("正在执行")) ?? "";
  console.log(i, "status:", status);
  if (status.startsWith("完成")) break;
}
await page.screenshot({ path: "artifacts/diag-roundtrip.png", fullPage: true });
await browser.close();

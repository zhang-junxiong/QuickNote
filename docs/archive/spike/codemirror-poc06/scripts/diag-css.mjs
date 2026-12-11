import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
const info = await page.evaluate(() => {
  const ed = document.querySelector(".cm-editor");
  const rules = [];
  for (const sheet of document.styleSheets) {
    let list;
    try { list = sheet.cssRules; } catch { continue; }
    for (const rule of list) {
      const text = rule.cssText || "";
      if (text.includes("cm-editor") && text.includes("height")) rules.push(text.slice(0, 300));
    }
  }
  return { className: ed?.className, rules: rules.slice(0, 10) };
});
console.log(JSON.stringify(info, null, 2));
await browser.close();

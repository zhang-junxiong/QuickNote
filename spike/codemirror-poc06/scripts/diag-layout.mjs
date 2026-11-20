import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
const info = await page.evaluate(() => {
  const ed = document.querySelector(".cm-editor");
  const sc = document.querySelector(".cm-scroller");
  const host = document.querySelector(".cm-host");
  const main = document.querySelector("main.tab-body");
  const r = (el) => el ? { h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width), cssH: getComputedStyle(el).height, overflow: getComputedStyle(el).overflow } : null;
  return { editor: r(ed), scroller: r(sc), host: r(host), main: r(main), bodyScroll: document.body.scrollHeight, active: document.querySelector("nav.tabs button.active")?.textContent };
});
console.log(JSON.stringify(info, null, 2));
await browser.close();

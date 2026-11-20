import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("0.6 page not found");
page.setDefaultTimeout(180000);
page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack || String(e)).slice(0, 800)));

const report = { perf: [], dpi: [] };
const status = () => page.locator("p.muted", { hasText: /^(1MB|连续 200|200 个表格|500 个图片|撤销栈|长时间编辑)/ });

async function runStep(buttonName, statusPrefix, screenshot) {
  await page.getByRole("button", { name: buttonName }).click();
  const target = page.locator("p.muted", { hasText: statusPrefix });
  await target.first().waitFor({ timeout: 180000 });
  await page.waitForTimeout(500);
  report.perf.push({ step: buttonName, status: await target.first().innerText() });
  if (screenshot) {
    await page.screenshot({ path: path.join(ARTIFACTS, screenshot) });
  }
}

await page.getByRole("button", { name: /6 性能与 DPI/ }).click();
await page.waitForTimeout(800);
await page.locator(".cm-content").scrollIntoViewIfNeeded();

await runStep("1MB 文档", /^1MB：/, "06-perf-1mb.png");
report.pageHeightAfter1mb = await page.evaluate(() => document.body.scrollHeight);
report.editorHeightAfter1mb = await page.evaluate(() =>
  Math.round(document.querySelector(".cm-editor")?.getBoundingClientRect().height ?? -1),
);
await runStep("连续输入 200 次", /^连续 200 次插入/, null);
await runStep("1MB 单次输入 20 次", /^1MB 单次输入：/, null);
await runStep("200 个表格", /^200 个表格完成/, "07-perf-tables.png");
await runStep("500 个图片引用", /^500 个图片引用完成/, "08-perf-images.png");
await runStep("500 次编辑 + 撤销栈", /^撤销栈压力完成/, null);
await runStep("长时间编辑 5000 次", /^长时间编辑完成/, null);

report.resultTable = await page.locator("table.grid tbody tr").allInnerTexts();
report.heapAvailable = await page.evaluate(() => typeof performance.memory !== "undefined");

// DPI 代理测试：缩放后点击定位 + 输入
const dpiFactors = [1.25, 1.5, 2, 1];
for (const factor of dpiFactors) {
  const label = `${Math.round(factor * 100)}%`;
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const view = window.__cmView;
    const text = "# DPI 点击定位测试\n\n这段文字用于缩放后的光标定位验证。\n";
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    view.focus();
  });
  await page.waitForTimeout(500);
  const geometry = await page.evaluate(() => {
    const view = window.__cmView;
    const pos = view.state.doc.toString().indexOf("这段文字");
    const coords = view.coordsAtPos(pos + 1);
    const rect = document.querySelector(".cm-content")?.getBoundingClientRect();
    const line = document.querySelector(".cm-line");
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      contentRect: rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null,
      fontSize: line ? getComputedStyle(line).fontSize : "",
      clickPoint: coords ? { x: Math.round(coords.left), y: Math.round(coords.top) } : null,
    };
  });
  let typed = "";
  if (geometry.clickPoint) {
    await page.mouse.click(geometry.clickPoint.x + 2, geometry.clickPoint.y + 8);
    await page.waitForTimeout(300);
    await page.keyboard.insertText("甲");
    await page.waitForTimeout(500);
    typed = await page.evaluate(() => {
      const view = window.__cmView;
      const head = view.state.selection.main.head;
      return view.state.sliceDoc(Math.max(0, head - 3), head);
    });
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
  }
  report.dpi.push({ factor: label, ...geometry, typedTail: typed });
  await page.screenshot({ path: path.join(ARTIFACTS, `09-dpi-${Math.round(factor * 100)}.png`) });
}

fs.writeFileSync(path.join(ARTIFACTS, "perf-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

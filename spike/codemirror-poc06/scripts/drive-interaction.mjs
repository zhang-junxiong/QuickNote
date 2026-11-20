import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
fs.mkdirSync(ARTIFACTS, { recursive: true });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("0.6 page not found");
page.setDefaultTimeout(45000);
page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack || String(e)).slice(0, 800)));

const report = {};
const getDoc = () => page.evaluate(() => window.__cmView?.state.doc.toString() ?? "");
const getHead = () => page.evaluate(() => window.__cmView?.state.selection.main.head ?? -1);
const getSelection = () =>
  page.evaluate(() => {
    const view = window.__cmView;
    if (!view) return null;
    const s = view.state.selection.main;
    return { from: s.from, to: s.to, head: s.head, text: view.state.sliceDoc(s.from, s.to) };
  });
const domHasMarkers = () =>
  page.evaluate(() => {
    const text = document.querySelector(".cm-content")?.textContent ?? "";
    return { strong: text.includes("**"), strike: text.includes("~~"), docText: text.slice(0, 200) };
  });

await page.getByRole("button", { name: /5 光标与交互/ }).click();
await page.waitForTimeout(800);
await page.locator(".cm-content").scrollIntoViewIfNeeded();
const doc = await getDoc();
report.docLength = doc.length;
report.positions = {
  bold: doc.indexOf("**粗体**"),
  italic: doc.indexOf("*斜体*"),
  strike: doc.indexOf("~~删除线~~"),
  inlineCode: doc.indexOf("`行内代码`"),
};

// 1) 初始光标在文档开头：强调标记应隐藏
await page.evaluate(() => {
  window.__cmView.dispatch({ selection: { anchor: 0 } });
  window.__cmView.focus();
});
await page.waitForTimeout(400);
report.hiddenAtStart = await domHasMarkers();

// 2) 点击粗体文字：标记显示，光标落在粗体范围内
const boldStart = doc.indexOf("粗体");
const coords = await page.evaluate((pos) => {
  const view = window.__cmView;
  const c = view.coordsAtPos(pos + 1);
  return c ? { x: c.left, y: c.top } : null;
}, boldStart);
if (!coords) throw new Error("无法定位粗体文字坐标");
await page.mouse.click(coords.x + 1, coords.y + 8);
await page.waitForTimeout(500);
report.afterClickBold = {
  selection: await getSelection(),
  markers: await domHasMarkers(),
};

// 3) 左右移动光标：每一步位移 1，且不改变源码
const leftSteps = [];
for (let i = 0; i < 2; i += 1) {
  const before = await getHead();
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(150);
  const after = await getHead();
  leftSteps.push({ before, after, delta: after - before });
}
report.arrowLeft = { steps: leftSteps, docUnchanged: (await getDoc()) === doc };

// 4) Shift 选择：从粗体内部向右选中 2 个字符
await page.evaluate((pos) => {
  window.__cmView.dispatch({ selection: { anchor: pos } });
  window.__cmView.focus();
}, boldStart);
await page.waitForTimeout(200);
await page.keyboard.press("Shift+ArrowRight");
await page.keyboard.press("Shift+ArrowRight");
await page.waitForTimeout(300);
report.shiftSelection = await getSelection();
report.docAfterSelection = (await getDoc()) === doc;

// 5) 部分选中删除：只删除“粗体”两个字符
await page.keyboard.press("Backspace");
await page.waitForTimeout(400);
const afterDelete = await getDoc();
report.partialDelete = {
  removed: afterDelete.length === doc.length - 2 && !afterDelete.includes("粗体"),
  restIntact: afterDelete === doc.replace("**粗体**", "****"),
};

// 6) 撤销 / 重做
await page.keyboard.press("Control+z");
await page.waitForTimeout(400);
report.undoRestored = (await getDoc()) === doc;
await page.keyboard.press("Control+y");
await page.waitForTimeout(400);
report.redoReapplied = (await getDoc()) === afterDelete;
await page.keyboard.press("Control+z");
await page.waitForTimeout(400);
report.undoAgainRestored = (await getDoc()) === doc;

// 7) 光标离开强调节点：标记重新隐藏
await page.evaluate(() => {
  window.__cmView.dispatch({ selection: { anchor: 0 } });
});
await page.waitForTimeout(400);
report.hiddenAfterLeave = await domHasMarkers();

// 8) 键盘上下移动：进入/离开粗体段落时标记恢复/隐藏
await page.evaluate((pos) => {
  window.__cmView.dispatch({ selection: { anchor: pos } });
  window.__cmView.focus();
}, boldStart + 1);
await page.waitForTimeout(300);
const visibleInside = await domHasMarkers();
await page.keyboard.press("ArrowUp");
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(400);
const hiddenOutside = await domHasMarkers();
await page.keyboard.press("ArrowDown");
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(400);
const visibleAgain = await domHasMarkers();
report.markerToggleByKeyboard = {
  visibleInside: visibleInside.strong,
  hiddenOutside: hiddenOutside.strong,
  visibleAgain: visibleAgain.strong,
  docUnchanged: (await getDoc()) === doc,
};

// 9) 点击标记区域（** 所在位置）不崩溃、不丢失内容
const markerCoords = await page.evaluate((pos) => {
  const c = window.__cmView.coordsAtPos(pos);
  return c ? { x: c.left, y: c.top } : null;
}, doc.indexOf("**粗体**"));
if (markerCoords) {
  await page.mouse.click(markerCoords.x + 1, markerCoords.y + 8);
  await page.waitForTimeout(400);
}
report.clickMarkerArea = {
  selection: await getSelection(),
  docUnchanged: (await getDoc()) === doc,
};

// 10) 中文 IME 组合输入（CDP 模拟 composition + commit）
await page.evaluate(() => {
  window.__imeEvents = [];
  const record = (name) => () => window.__imeEvents.push(name);
  document.addEventListener("compositionstart", record("start"), true);
  document.addEventListener("compositionupdate", record("update"), true);
  document.addEventListener("compositionend", record("end"), true);
});
await page.evaluate(() => {
  const view = window.__cmView;
  view.focus();
  view.dispatch({ selection: { anchor: view.state.doc.length } });
});
await page.waitForTimeout(200);
const beforeIme = await getDoc();
let imeError = "";
try {
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", {
    text: "zhongwen",
    selectionStart: 8,
    selectionEnd: 8,
  });
  await page.waitForTimeout(300);
  await client.send("Input.insertText", { text: "中文" });
  await page.waitForTimeout(500);
} catch (err) {
  imeError = String(err);
}
report.chineseIme = {
  error: imeError,
  events: await page.evaluate(() => window.__imeEvents ?? []),
  appended: (await getDoc()).slice(beforeIme.length),
  docGrew: (await getDoc()).length > beforeIme.length,
  headAfter: await getHead(),
};

// 11) 选区变化不修改源码
const beforeSelectionOnly = await getDoc();
await page.evaluate(() => {
  const view = window.__cmView;
  view.dispatch({ selection: { anchor: 0 } });
  view.dispatch({ selection: { anchor: view.state.doc.length } });
});
await page.waitForTimeout(300);
report.selectionOnlyUnchanged = (await getDoc()) === beforeSelectionOnly;

await page.screenshot({ path: path.join(ARTIFACTS, "10-interaction.png"), fullPage: true });
fs.writeFileSync(path.join(ARTIFACTS, "interaction-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

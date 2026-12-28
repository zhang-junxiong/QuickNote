import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "localhost:1420";
const results = [];
function record(name, ok, details) {
  results.push({ name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`, details ?? "");
}

const browser = await chromium.connectOverCDP(CDP_URL);
const context = browser.contexts()[0];
const page = context.pages().find((candidate) => candidate.url().includes(PAGE_MATCH));
if (!page) throw new Error(`未找到 QuickNote 页面（${PAGE_MATCH}）`);
page.setDefaultTimeout(30000);
try {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
} catch {
  // 部分 WebView2 版本不支持该权限；复制按钮会显示失败状态。
}

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m3-e2e-"));
fs.mkdirSync(path.join(workspaceDir, "Inbox"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "assets", "images"), { recursive: true });
const demoImagePath = path.join(workspaceDir, "assets", "images", "demo.png");
const demoImageScript = [
  "Add-Type -AssemblyName System.Drawing",
  "$bmp=New-Object System.Drawing.Bitmap 320,200",
  "$g=[System.Drawing.Graphics]::FromImage($bmp)",
  "$g.Clear([System.Drawing.Color]::FromArgb(79,70,229))",
  "$brush=New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)",
  "$font=New-Object System.Drawing.Font('Segoe UI',24)",
  "$g.DrawString('QuickNote', $font, $brush, 55, 78)",
  `$bmp.Save('${demoImagePath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
  "$g.Dispose()",
  "$bmp.Dispose()",
].join("; ");
const demoImageResult = spawnSync(
  "powershell",
  ["-STA", "-NoProfile", "-Command", demoImageScript],
  {
    encoding: "utf8",
  },
);
if (demoImageResult.status !== 0 || !fs.existsSync(demoImagePath)) {
  fs.writeFileSync(
    demoImagePath,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
}

const renderNote = [
  "# 行内渲染标题",
  "",
  "这是 **粗体**、*斜体*、~~删除线~~、`行内代码` 和 [QuickNote](https://example.com)。",
  "",
  "> 引用文字",
  "",
  "| 名称 | 数量 | 说明 |",
  "| :--- | ---: | :---: |",
  "| 苹果 | 3 | 水果 |",
  "| 白菜 | 12 | 蔬菜 |",
  "",
  '![示例](../assets/images/demo.png "示例图")',
  "",
  "```ts",
  "const answer: number = 42;",
  "console.log(answer);",
  "```",
  "",
  "危险链接：[不要点](javascript:alert(1))。",
  "",
].join("\n");
fs.writeFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), renderNote, "utf8");
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", "危险图片.md"),
  "# 危险图片\n\n![](../assets/images/missing.png)\n\n![](../../../outside.png)\n",
  "utf8",
);
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", "普通笔记.md"),
  "# 普通笔记\n\n初始内容\n",
  "utf8",
);

async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        const value = await window.__TAURI_INTERNALS__.invoke(command, args);
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error };
      }
    },
    { command, args },
  );
}

async function openNote(title) {
  await page.locator(".note-item", { hasText: title }).first().click();
  await page.waitForSelector(".cm-editor");
  await page.waitForTimeout(500);
}

await invoke("workspace_set_root", { path: workspaceDir });
await page.evaluate(() => {
  location.hash = "#/";
});
await page.reload();
await page.waitForSelector(".app-shell");
await page.waitForSelector(".note-item");

await openNote("渲染测试");
await page.waitForSelector(".cm-table-widget");
await page.waitForSelector(".cm-code-header");
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.waitForTimeout(500);
await page.locator(".cm-scroller").evaluate((element) => {
  element.scrollTop = 0;
});
await page.waitForTimeout(300);
await page.screenshot({ path: ".screenshots/m3-inline.png" });

// 光标移动到末尾，隐藏标题/强调/链接标记
const hiddenText = await page.locator(".cm-content").innerText();
record(
  "行内渲染隐藏 Markdown 标记",
  !hiddenText.includes("**粗体**") &&
    !hiddenText.includes("```ts") &&
    !hiddenText.includes("| :---") &&
    !hiddenText.includes("# 行内渲染标题") &&
    hiddenText.includes("粗体"),
  {
    hasBoldMarkers: hiddenText.includes("**粗体**"),
    hasHeadingMarker: hiddenText.includes("# 行内渲染标题"),
    hasFence: hiddenText.includes("```ts"),
    hasTableSource: hiddenText.includes("| :---"),
  },
);

await page.locator(".cm-md-h1").first().click();
await page.waitForTimeout(300);
const headingMarkerText = await page.locator(".cm-content").innerText();
record("光标进入标题时恢复 # 标记", headingMarkerText.includes("# 行内渲染标题"), {});
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");

const headingFont = await page
  .locator(".cm-md-h1")
  .first()
  .evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      underlined: [element, ...element.querySelectorAll("span")].some((node) =>
        getComputedStyle(node).textDecorationLine.includes("underline"),
      ),
    };
  });
record(
  "标题行内样式",
  Number.parseFloat(headingFont.fontSize) > 20 &&
    Number(headingFont.fontWeight) >= 600 &&
    !headingFont.underlined,
  headingFont,
);

const writingArea = await page.locator(".cm-content").evaluate((content) => ({
  width: content.getBoundingClientRect().width,
  available: content.closest(".cm-scroller")?.clientWidth ?? 0,
  maxWidth: getComputedStyle(content).maxWidth,
}));
record(
  "正文宽度跟随编辑区",
  writingArea.available > 0 &&
    Math.abs(writingArea.width - writingArea.available) <= 2 &&
    writingArea.maxWidth === "none",
  writingArea,
);

const image = page.locator(".cm-image-widget img").first();
await image.waitFor();
await page.waitForFunction(() => {
  const element = document.querySelector(".cm-image-widget img");
  return element instanceof HTMLImageElement && element.naturalWidth > 0;
});
const imageInfo = await image.evaluate((element) => ({
  width: element.naturalWidth,
  height: element.naturalHeight,
  src: element.src,
}));
const imageMeta = await page.locator(".cm-image-meta").first().innerText();
record(
  "图片 Widget 通过 qnasset 加载父级相对路径并显示尺寸",
  imageInfo.width > 0 &&
    imageInfo.src.includes("qnasset.localhost") &&
    imageMeta.includes("320×200"),
  { imageInfo, imageMeta },
);

await image.click();
await page.waitForTimeout(300);
const imageSourceText = await page.locator(".cm-content").innerText();
record("点击图片进入 Markdown 源码编辑", imageSourceText.includes("![示例]"), {
  snippet: imageSourceText.slice(0, 80),
});
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.waitForTimeout(300);

const codeLang = await page.locator(".cm-code-lang").first().innerText();
const highlightSpans = await page.locator(".cm-md-codeblock span").count();
record("代码块语言标识与语法高亮", codeLang.includes("ts") && highlightSpans > 0, {
  codeLang,
  highlightSpans,
});

await page.locator(".cm-md-strong").first().click();
await page.waitForTimeout(300);
const markerText = await page.locator(".cm-content").innerText();
record("光标进入粗体时恢复标记", markerText.includes("**粗体**"), {
  snippet: markerText.slice(0, 80),
});
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");

// 表格单元格直接编辑
const cell = page
  .locator(".cm-table-widget tbody tr")
  .first()
  .locator("td")
  .first()
  .locator(".cm-table-cell");
await cell.fill("香蕉");
await page.waitForTimeout(1300);
let disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "表格单元格编辑写入 Markdown",
  disk.includes("| 香蕉 | 3 | 水果 |") && disk.includes("| 白菜 | 12 | 蔬菜 |"),
  { line: disk.split("\n").find((line) => line.includes("香蕉")) },
);

const singleLineHeight = await cell.evaluate((element) => element.clientHeight);
const longCellValue = `中文长说明${"测试内容".repeat(50)} https://example.com/${"a".repeat(300)}`;
await cell.fill(longCellValue);
const liveHeight = await cell.evaluate((element) => element.clientHeight);
await page.waitForTimeout(1300);
await cell.blur();
const displayHeight = await cell.evaluate((element) => element.clientHeight);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "表格长中文和链接在编辑及显示时自动折行，保持 Markdown 源码单行",
  liveHeight > singleLineHeight &&
    displayHeight > singleLineHeight &&
    disk.includes(`| ${longCellValue} | 3 | 水果 |`),
  { singleLineHeight, liveHeight, displayHeight },
);
await cell.fill("第一行\n第二行|竖线");
await cell.press("Enter");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "单元格多行输入保留换行且不会破坏表格行",
  disk.includes("| 第一行<br>第二行\\|竖线 | 3 | 水果 |"),
);
await cell.fill("香蕉");
await page.waitForTimeout(1300);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");

await cell.focus();
await page.keyboard.press("Tab");
await page.waitForTimeout(200);
const tabFocus = await page.evaluate(() => {
  const active = document.activeElement;
  if (!(active instanceof HTMLTextAreaElement)) return null;
  return { row: active.dataset.row, col: active.dataset.col, value: active.value };
});
record("表格 Tab 切换单元格", tabFocus?.row === "1" && tabFocus?.col === "1", tabFocus);

await page.keyboard.press("Shift+Tab");
await page.waitForTimeout(200);
const shiftFocus = await page.evaluate(() => {
  const active = document.activeElement;
  if (!(active instanceof HTMLTextAreaElement)) return null;
  return { row: active.dataset.row, col: active.dataset.col };
});
record("表格 Shift+Tab 切换单元格", shiftFocus?.row === "1" && shiftFocus?.col === "0", shiftFocus);

// 末单元格 Tab 新增行
const rowsBefore = disk.split("\n").filter((line) => line.startsWith("|")).length;
const lastCell = page
  .locator(".cm-table-widget tbody tr")
  .last()
  .locator("td")
  .last()
  .locator(".cm-table-cell");
await lastCell.focus();
await page.keyboard.press("Tab");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
const rowsAfter = disk.split("\n").filter((line) => line.startsWith("|")).length;
record("表格末单元格 Tab 自动新增行", rowsAfter === rowsBefore + 1, { rowsBefore, rowsAfter });

// 新增列
await page.locator('.cm-table-widget button[data-action="add-column"]').first().click();
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "表格新增列",
  disk
    .split("\n")
    .find((line) => line.startsWith("| 名称"))
    ?.split("|").length === 6,
  { header: disk.split("\n").find((line) => line.startsWith("| 名称")) },
);

// 对齐
const firstCell = page
  .locator(".cm-table-widget tbody tr")
  .first()
  .locator("td")
  .first()
  .locator(".cm-table-cell");
await firstCell.focus();
await page.locator('.cm-table-widget button[data-align="center"]').first().click();
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record("表格列对齐写入分隔行", disk.split("\n")[7]?.includes(":---:"), {
  delimiter: disk.split("\n")[7],
});

// 删除新增列与删除/新增行
const addedColumnCell = page
  .locator(".cm-table-widget tbody tr")
  .first()
  .locator("td")
  .nth(1)
  .locator(".cm-table-cell");
await addedColumnCell.focus();
await page.locator('.cm-table-widget button[data-action="delete-column"]').first().click();
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "表格删除列",
  disk
    .split("\n")
    .find((line) => line.startsWith("| 名称"))
    ?.split("|").length === 5,
  { header: disk.split("\n").find((line) => line.startsWith("| 名称")) },
);

const lastRowCell = page
  .locator(".cm-table-widget tbody tr")
  .last()
  .locator("td")
  .first()
  .locator(".cm-table-cell");
await lastRowCell.focus();
const rowsBeforeDelete = disk.split("\n").filter((line) => line.startsWith("|")).length;
await page.locator('.cm-table-widget button[data-action="delete-row"]').first().click();
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
const rowsAfterDelete = disk.split("\n").filter((line) => line.startsWith("|")).length;
record("表格删除行", rowsAfterDelete === rowsBeforeDelete - 1, {
  rowsBeforeDelete,
  rowsAfterDelete,
});

await page.locator('.cm-table-widget button[data-action="add-row"]').first().click();
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
const rowsAfterAdd = disk.split("\n").filter((line) => line.startsWith("|")).length;
record("表格工具栏新增行", rowsAfterAdd === rowsAfterDelete + 1, {
  rowsAfterDelete,
  rowsAfterAdd,
});
await page.screenshot({ path: ".screenshots/m3-table.png" });

// 撤销 / 重做表格编辑
const undoCell = page
  .locator(".cm-table-widget tbody tr")
  .first()
  .locator("td")
  .first()
  .locator(".cm-table-cell");
await undoCell.fill("撤销测试");
await page.waitForTimeout(700);
await page.keyboard.press("Control+z");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record("表格单元格编辑可撤销", disk.includes("| 香蕉 |") && !disk.includes("撤销测试"), {
  firstRow: disk.split("\n").find((line) => line.startsWith("| 香蕉")),
});
await page.keyboard.press("Control+y");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record("表格单元格编辑可重做", disk.includes("撤销测试"), {
  firstRow: disk.split("\n").find((line) => line.includes("撤销测试")),
});
await page.keyboard.press("Control+z");
await page.waitForTimeout(900);

// 模式切换源码一致
const revisionBefore = await invoke("note_stat", { relativePath: "Inbox/渲染测试.md" });
await page.locator(".cm-content").focus();
await page.keyboard.press("Control+/");
await page.waitForFunction(
  () => document.querySelector(".mode-switch button.active")?.textContent?.trim() === "源码",
);
const sourceText = await page.locator(".cm-content").innerText();
const tableWidgetsInSource = await page.locator(".cm-table-widget").count();
record(
  "源码模式显示表格源码且不写文件",
  sourceText.includes("| :---") && tableWidgetsInSource === 0,
  { tableWidgetsInSource },
);
await page.screenshot({ path: ".screenshots/m3-source.png" });
await page.keyboard.press("Control+/");
await page.waitForSelector(".cm-table-widget");
const revisionAfter = await invoke("note_stat", { relativePath: "Inbox/渲染测试.md" });
record(
  "行内/源码切换不改变 revision",
  revisionBefore.ok &&
    revisionAfter.ok &&
    revisionBefore.value.revision === revisionAfter.value.revision,
  { before: revisionBefore.value?.revision, after: revisionAfter.value?.revision },
);

// 代码块复制与内部编辑
await page.locator(".cm-code-copy").first().click();
await page.waitForTimeout(300);
const copyLabel = await page.locator(".cm-code-copy").first().innerText();
record("代码块复制按钮", copyLabel.includes("已复制") || copyLabel.includes("失败"), { copyLabel });
await page.locator(".cm-code-header").first().scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await page.screenshot({ path: ".screenshots/m3-code.png" });

const codeLine = page.locator(".cm-md-codeblock", { hasText: "const answer" }).first();
await codeLine.click();
await page.keyboard.press("End");
await page.keyboard.insertText(" // edited");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record(
  "代码块内部编辑保留围栏",
  disk.includes("// edited") && (disk.match(/```/g) ?? []).length === 2 && disk.includes("```ts"),
  {
    fences: (disk.match(/```/g) ?? []).length,
    keepsLanguage: disk.includes("```ts"),
  },
);
await page.keyboard.press("Control+z");
await page.waitForTimeout(900);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
record("代码块编辑可撤销", !disk.includes("// edited"), {});

// 链接交互
const link = page.locator(".cm-md-link").first();
const linkTitle = await link.getAttribute("title");
record("链接悬停 URL", linkTitle === "https://example.com", { linkTitle });
await link.click();
await page.waitForTimeout(300);
const linkEditingText = await page.locator(".cm-content").innerText();
record("普通点击链接进入编辑状态", linkEditingText.includes("](https://example.com)"), {
  snippet: linkEditingText.slice(0, 80),
});
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.waitForTimeout(300);
await page.locator(".cm-md-link").first().click({ button: "right" });
const contextMenu = page.getByRole("menu", { name: "文档编辑菜单" });
const menuUrl = await contextMenu.getByText("https://example.com", { exact: true }).innerText();
record("链接右键菜单", menuUrl.includes("https://example.com"), { menuUrl });
await contextMenu.getByRole("menuitem", { name: "链接操作" }).click();
await page
  .getByRole("menu", { name: "链接操作" })
  .getByRole("menuitem", { name: "复制链接地址" })
  .click();
await page.getByText("链接已复制", { exact: true }).waitFor();
record("复制链接", !(await contextMenu.isVisible()));

const dangerLink = page.locator(".cm-md-link-danger").first();
await dangerLink.click({ modifiers: ["Control"] });
await page.waitForSelector(".toast.error");
const dangerToast = await page.locator(".toast.error").last().innerText();
record("危险协议拒绝打开", dangerToast.includes("不允许打开"), { dangerToast });

// 剪贴板图片粘贴
const demoImagePathForClipboard = path.join(workspaceDir, "assets", "images", "demo.png");
const clipboardScript = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  `$img=[System.Drawing.Image]::FromFile('${demoImagePathForClipboard.replace(/'/g, "''")}')`,
  "[System.Windows.Forms.Clipboard]::SetImage($img)",
  "$img.Dispose()",
].join("; ");
const clipboardSetup = spawnSync(
  "powershell",
  ["-STA", "-NoProfile", "-Command", clipboardScript],
  {
    encoding: "utf8",
  },
);
record("写入系统剪贴板图片", clipboardSetup.status === 0, {
  stderr: clipboardSetup.stderr?.slice(0, 200),
});

const assetsDir = path.join(workspaceDir, "assets", "images");
const assetsBefore = fs.readdirSync(assetsDir).length;
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.locator(".editor-toolbar").getByRole("button", { name: "插入", exact: true }).click();
await page.getByRole("menuitem", { name: "粘贴图片", exact: true }).click();
await page.waitForTimeout(1600);
disk = fs.readFileSync(path.join(workspaceDir, "Inbox", "渲染测试.md"), "utf8");
const assetsAfter = fs.readdirSync(assetsDir).length;
record(
  "工具栏粘贴剪贴板图片并插入相对路径",
  assetsAfter === assetsBefore + 1 && disk.includes("assets/images/image-"),
  { assetsBefore, assetsAfter },
);

const assetsBeforeCtrlV = fs.readdirSync(assetsDir).length;
spawnSync("powershell", ["-STA", "-NoProfile", "-Command", clipboardScript], {
  encoding: "utf8",
});
await page.locator(".cm-content").focus();
await page.keyboard.press("Control+End");
await page.keyboard.press("Control+V");
await page.waitForTimeout(1800);
const assetsAfterCtrlV = fs.readdirSync(assetsDir).length;
record("Ctrl+V 粘贴剪贴板图片", assetsAfterCtrlV > assetsBeforeCtrlV, {
  assetsBeforeCtrlV,
  assetsAfterCtrlV,
});

// 文件拖放事件链路
const dropSource = path.join(os.tmpdir(), `quicknote-m3-drop-${Date.now()}.png`);
fs.copyFileSync(demoImagePath, dropSource);
const assetsBeforeDrop = fs.readdirSync(assetsDir).length;
const emitDrop = await page.evaluate(
  async ({ event, payload }) => {
    try {
      const value = await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event,
        payload,
      });
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error };
    }
  },
  { event: "quicknote-file-drop", payload: [dropSource] },
);
await page.waitForTimeout(1800);
const assetsAfterDrop = fs.readdirSync(assetsDir).length;
record("文件拖放事件导入图片", emitDrop.ok === true && assetsAfterDrop > assetsBeforeDrop, {
  emitOk: emitDrop.ok,
  assetsBeforeDrop,
  assetsAfterDrop,
});

// 中文 IME composition
await openNote("普通笔记");
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
const cdp = await context.newCDPSession(page);
await cdp.send("Input.imeSetComposition", { text: "中", selectionStart: 1, selectionEnd: 1 });
await cdp.send("Input.imeSetComposition", { text: "中文", selectionStart: 2, selectionEnd: 2 });
await cdp.send("Input.insertText", { text: "中文" });
await page.waitForTimeout(1400);
const imeDisk = fs.readFileSync(path.join(workspaceDir, "Inbox", "普通笔记.md"), "utf8");
const imeCount = (imeDisk.match(/中文/g) ?? []).length;
record("中文 IME composition 输入", imeCount >= 1 && imeCount <= 2, {
  imeCount,
  tail: imeDisk.slice(-40),
});
await cdp.detach();

// 恢复中心
const normalPath = "Inbox/普通笔记.md";
const normalStat = await invoke("note_stat", { relativePath: normalPath });
await invoke("recovery_put", {
  relativePath: normalPath,
  content: "# 恢复测试\n\n恢复草稿内容\n",
  baseRevision: normalStat.value.revision,
});
await page.locator(".sidebar-nav").getByRole("button", { name: "更多", exact: true }).click();
await page.getByRole("menuitem", { name: /^恢复中心/ }).click();
await page.waitForSelector(".recovery-item");
const recoveryText = await page.locator(".recovery-item").first().innerText();
await page.waitForTimeout(4500);
await page.screenshot({ path: ".screenshots/m3-recovery.png" });
await page.locator(".recovery-item .recovery-actions .btn-primary").first().click();
await page.getByRole("button", { name: "恢复到原笔记", exact: true }).click();
await page.waitForTimeout(1800);
const recoveredDisk = fs.readFileSync(path.join(workspaceDir, "Inbox", "普通笔记.md"), "utf8");
record(
  "恢复中心展示并恢复草稿",
  recoveryText.includes("普通笔记") && recoveredDisk.includes("恢复草稿内容"),
  { recoveryText: recoveryText.slice(0, 80) },
);

const normalStat2 = await invoke("note_stat", { relativePath: normalPath });
await invoke("recovery_put", {
  relativePath: normalPath,
  content: "# 第二条草稿\n",
  baseRevision: normalStat2.value.revision,
});
await page.locator(".sidebar-nav").getByRole("button", { name: "更多", exact: true }).click();
await page.getByRole("menuitem", { name: /^恢复中心/ }).click();
await page.waitForSelector(".recovery-item");
await page.locator(".recovery-item .recovery-actions .btn").first().click();
await page.getByRole("button", { name: "确认删除草稿", exact: true }).click();
await page.waitForTimeout(600);
record("删除恢复草稿", (await page.locator(".recovery-item").count()) === 0, {});

// 性能：1MB、200 个表格、500 个图片引用
const bigBlock = [
  "## 大文档段落",
  "",
  "这是一段中文内容，包含 **粗体**、*斜体*、`行内代码` 与 [链接](https://example.com)。",
  "",
  "- 列表项一",
  "- 列表项二",
  "",
  "| 列 A | 列 B |",
  "| --- | --- |",
  "| 值 1 | 值 2 |",
  "",
  "```js",
  "console.log('stress');",
  "```",
  "",
].join("\n");
let bigContent = "";
while (Buffer.byteLength(bigContent, "utf8") < 1_100_000) bigContent += bigBlock;
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 1MB",
  content: bigContent,
});
const tablesContent = Array.from(
  { length: 200 },
  (_, index) =>
    `## 表格 ${index}\n\n| 名称 | 数量 |\n| --- | ---: |\n| 项目 ${index} | ${index} |\n`,
).join("\n");
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 200表格",
  content: tablesContent,
});
const imagesContent =
  "# 图片压力\n\n" +
  Array.from({ length: 500 }, () => "![](../assets/images/demo.png)\n").join("\n");
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 500图片",
  content: imagesContent,
});
const longTableContent =
  "# 长表格\n\n| 序号 | 内容 |\n| ---: | --- |\n" +
  Array.from({ length: 150 }, (_, index) => `| ${index + 1} | 第 ${index + 1} 行 |\n`).join("");
const longTable = await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 长表格",
  content: longTableContent,
});
if (!longTable.ok) throw new Error("Create long table fixture failed");
const longCodeContent =
  "# 长代码\n\n```js\n" +
  Array.from({ length: 5000 }, (_, index) => `console.log(${index});\n`).join("") +
  "```\n";
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 长代码",
  content: longCodeContent,
});
await page.reload();
await page.waitForSelector(".note-item");

const bigStart = Date.now();
await page.locator(".note-item", { hasText: "M3 1MB" }).first().click();
await page.waitForFunction(
  () => document.querySelector(".cm-content")?.textContent?.includes("大文档段落") ?? false,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(300);
const bigLoadMs = Date.now() - bigStart;
record("1MB 文档载入", bigLoadMs < 15000, {
  bigLoadMs,
  bytes: Buffer.byteLength(bigContent, "utf8"),
});

const bigStatBefore = await invoke("note_stat", { relativePath: "Inbox/M3 1MB.md" });
await page.locator(".cm-content").focus();
await page.keyboard.press("Control+End");
await page.keyboard.insertText("X");
let bigStatAfter = bigStatBefore;
for (let attempt = 0; attempt < 40; attempt += 1) {
  await page.waitForTimeout(500);
  bigStatAfter = await invoke("note_stat", { relativePath: "Inbox/M3 1MB.md" });
  if (
    bigStatAfter.ok &&
    bigStatBefore.ok &&
    bigStatAfter.value.revision !== bigStatBefore.value.revision
  ) {
    break;
  }
}
const bigRead = await invoke("note_read", { relativePath: "Inbox/M3 1MB.md" });
record("1MB 文档编辑后自动保存", bigRead.ok === true && bigRead.value.content.endsWith("X"), {
  revisionChanged: bigStatAfter.value?.revision !== bigStatBefore.value?.revision,
});

const tablesStart = Date.now();
await page.locator(".note-item", { hasText: "M3 200表格" }).first().click();
await page.waitForSelector(".cm-table-widget");
await page.waitForTimeout(500);
const visibleTables = await page.locator(".cm-table-widget").count();
const tablesLoadMs = Date.now() - tablesStart;
record("200 个表格按视口渲染", visibleTables > 0 && visibleTables < 200 && tablesLoadMs < 15000, {
  visibleTables,
  tablesLoadMs,
});
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.waitForTimeout(400);
await page.locator(".cm-scroller").evaluate((element) => {
  element.scrollTop = 0;
});
await page.waitForTimeout(300);
await page.screenshot({ path: ".screenshots/m3-performance.png" });

const imagesStart = Date.now();
await page.locator(".note-item", { hasText: "M3 500图片" }).first().click();
await page.waitForSelector(".cm-image-widget");
await page.waitForTimeout(600);
const visibleImages = await page.locator(".cm-image-widget").count();
const imagesLoadMs = Date.now() - imagesStart;
record(
  "500 个图片引用按视口渲染",
  visibleImages > 0 && visibleImages < 500 && imagesLoadMs < 15000,
  { visibleImages, imagesLoadMs },
);

// 长表格分页与长代码块视口渲染
const longTableStart = Date.now();
await page.locator(".note-item", { hasText: "M3 长表格" }).first().click();
await page.waitForSelector(".cm-table-widget");
await page.waitForSelector(".cm-table-footer");
const pageLabel = await page.locator(".cm-table-page").first().innerText();
const longTableLoadMs = Date.now() - longTableStart;
record("长表格分页渲染", pageLabel.includes("第 1–100 行") && pageLabel.includes("共 150 行"), {
  pageLabel,
  longTableLoadMs,
});
await page.locator(".cm-table-footer button", { hasText: "下一页" }).first().click();
await page.waitForTimeout(300);
const secondPageRow = await page.locator('.cm-table-cell[data-row="101"]').first().count();
record("长表格翻页到第 101 行", secondPageRow > 0, { secondPageRow });

await page.locator(".cm-table-footer button", { hasText: "上一页" }).first().click();
const boundaryCell = page.locator('.cm-table-cell[data-row="100"][data-col="0"]');
await boundaryCell.click();
await page.keyboard.press("End");
await page.keyboard.insertText("【跨页草稿】");
await page.keyboard.press("Alt+Shift+ArrowRight");
await page.keyboard.press("Alt+Shift+ArrowDown");
await page.waitForFunction(() => {
  const active = document.activeElement;
  const selected = active?.closest(".cm-table-widget");
  return (
    active?.classList.contains("cm-table-cell") &&
    active.dataset.row === "101" &&
    active.dataset.col === "1" &&
    selected?.querySelectorAll('[data-table-row="101"] > [data-table-region]').length === 2 &&
    selected.querySelector(".cm-table-selection-status")?.textContent === "已选 2 行 × 2 列"
  );
});
await page.keyboard.press("Control+s");
await page.waitForFunction(
  async ({ relativePath, expected }) => {
    const note = await window.__TAURI_INTERNALS__.invoke("note_read", { relativePath });
    return note.content === expected;
  },
  {
    relativePath: longTable.value.relativePath,
    expected: longTableContent.replace("| 100 |", "| 100【跨页草稿】 |"),
  },
);
record("真实键盘跨页框选保留原格草稿和新页选区", true);

const longCodeStart = Date.now();
await page.locator(".note-item", { hasText: "M3 长代码" }).first().click();
await page.waitForSelector(".cm-code-header");
await page.waitForTimeout(600);
const renderedCodeLines = await page.locator(".cm-md-codeblock").count();
const longCodeLoadMs = Date.now() - longCodeStart;
record(
  "长代码块按视口渲染",
  renderedCodeLines > 0 && renderedCodeLines < 2000 && longCodeLoadMs < 15000,
  { renderedCodeLines, longCodeLoadMs },
);

// Real pointer navigation catches collapsed inline button geometry missed by jsdom.
const footnoteSource = "# M3 脚注\n\n第一处[^来源]。\n\n第二处[^来源]。\n\n[^来源]: 详细说明。\n";
const footnotePath = "Inbox/M3 脚注.md";
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 脚注",
  content: footnoteSource,
});
await page.reload();
await openNote("M3 脚注");
const secondFootnote = page.locator(".cm-content .qn-footnote-ref button").nth(1);
await secondFootnote.click();
await page.locator(".cm-content .qn-footnote-definition button").click();
await page.keyboard.insertText("已返回");
await page.keyboard.press("Control+s");
const expectedFootnote = footnoteSource.replace("第二处[^来源]", "第二处已返回[^来源]");
await page.waitForFunction(
  async ({ relativePath, expected }) => {
    const note = await window.__TAURI_INTERNALS__.invoke("note_read", { relativePath });
    return note.content === expected;
  },
  { relativePath: footnotePath, expected: expectedFootnote },
);
record("脚注可点击并返回第二处引用", true);

const typographySource = [
  "# M3 块旁排版",
  "",
  "[TOC]",
  "",
  "表格旁文字",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
].join("\n");
const typographyPath = "Inbox/M3 块旁排版.md";
await invoke("note_create", {
  parentRelativePath: null,
  title: "M3 块旁排版",
  content: typographySource,
});
await page.reload();
await openNote("M3 块旁排版");
await page.waitForSelector(".qn-document-contents");
await page.waitForSelector(".cm-table-widget");
const prose = page.locator(".cm-line", { hasText: /^表格旁文字$/ });
const hit = await prose.evaluate((line) => {
  const range = document.createRange();
  range.selectNodeContents(line);
  const { top, height, left, right } = range.getBoundingClientRect();
  return { y: top + height / 2, left, right };
});
await page.mouse.move(hit.left + 1, hit.y);
await page.mouse.down();
await page.mouse.move(hit.right + 2, hit.y, { steps: 6 });
await page.mouse.up();
await page.mouse.click((hit.left + hit.right) / 2, hit.y, { button: "right" });
await page.getByRole("menuitem", { name: "文字格式", exact: true }).click();
await page.getByRole("menuitem", { name: "高亮", exact: true }).click();
await page.keyboard.press("Control+s");
await page.waitForFunction(
  async ({ relativePath, expected }) => {
    const note = await window.__TAURI_INTERNALS__.invoke("note_read", { relativePath });
    return note.content === expected;
  },
  {
    relativePath: typographyPath,
    expected: typographySource.replace("表格旁文字", "==表格旁文字=="),
  },
);
record("表格和目录旁的指针选区及右键格式精确保存", true);

// 缩放
await openNote("渲染测试");
for (const factor of [1.25, 1.5, 2.0]) {
  const zoom = await invoke("system_set_zoom", { factor });
  await page.waitForTimeout(500);
  const editorBox = await page.locator(".cm-editor").boundingBox();
  const tableWidgets = await page.locator(".cm-table-widget").count();
  record(`缩放 ${Math.round(factor * 100)}%`, zoom.ok === true && (editorBox?.width ?? 0) > 0, {
    width: editorBox?.width,
    tableWidgets,
  });
}
await invoke("system_set_zoom", { factor: 1.0 });

// 图片路径安全：监听 qnasset 响应状态
const assetResponses = [];
page.on("response", (response) => {
  if (response.url().includes("qnasset.localhost")) {
    assetResponses.push({ url: response.url(), status: response.status() });
  }
});
await openNote("危险图片");
await page.waitForSelector(".cm-image-error");
await page.waitForTimeout(800);
const imageError = await page.locator(".cm-image-error").first().innerText();
const statuses = assetResponses.map((item) => item.status);
record("图片越界/缺失显示错误", imageError.includes("无法加载") || imageError.includes("拒绝"), {
  imageError,
});
record("资源协议拒绝越界与缺失", statuses.includes(403) && statuses.includes(404), { statuses });
const backendReject = await invoke("system_open_url", { url: "javascript:alert(1)" });
record(
  "后端拒绝危险 URL",
  backendReject.ok === false && backendReject.error?.code === "INVALID_ARGUMENT",
  backendReject.error,
);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
await browser.close();
if (failed.length > 0) process.exit(1);

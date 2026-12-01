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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeout = 15000, interval = 200, label = "条件" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return true;
    } catch {
      // 页面重建过程中忽略瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return false;
}

const browser = await chromium.connectOverCDP(CDP_URL);
const context = browser.contexts()[0];
function mainPage() {
  return context
    .pages()
    .find(
      (candidate) =>
        candidate.url().includes(PAGE_MATCH) && !candidate.url().includes("quick-capture"),
    );
}
function quickPages() {
  return context
    .pages()
    .filter((candidate) => candidate.url().includes("quick-capture") && !candidate.isClosed());
}
async function quickPage() {
  return quickPages()[0] ?? null;
}
async function waitQuickPage(timeout = 15000) {
  await waitFor(() => quickPages().length > 0, { timeout, label: "快速记录窗口" });
  return quickPage();
}

let page = mainPage();
if (!page) throw new Error(`未找到 QuickNote 主页面（${PAGE_MATCH}）`);
page.setDefaultTimeout(30000);
try {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
} catch {
  // 某些 WebView2 版本不支持。
}

async function invoke(target, command, args) {
  return target.evaluate(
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
async function invokeMain(command, args) {
  return invoke(page, command, args);
}

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m4-e2e-"));
const inboxDir = path.join(workspaceDir, "Inbox");
fs.mkdirSync(inboxDir, { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "assets", "images"), { recursive: true });

function listQuickFiles() {
  return fs
    .readdirSync(inboxDir)
    .filter((name) => name.startsWith("快速记录") && name.toLowerCase().endsWith(".md"))
    .sort();
}
function newestQuickFile(before = []) {
  const created = listQuickFiles().filter((name) => !before.includes(name));
  if (!created.length) return null;
  const withTime = created.map((name) => ({
    name,
    mtime: fs.statSync(path.join(inboxDir, name)).mtimeMs,
  }));
  withTime.sort((left, right) => right.mtime - left.mtime);
  return withTime[0].name;
}
async function chooseQuickFile(before) {
  let file = null;
  await waitFor(
    () => {
      file = newestQuickFile(before);
      return Boolean(file);
    },
    { timeout: 10000, label: "新的快速记录文件" },
  );
  return file;
}

// 清理上次失败运行遗留的快速窗口与快捷键，保证用例从默认状态开始。
if (quickPages().length > 0) {
  await invokeMain("system_close_quick_window");
  await waitFor(() => quickPages().length === 0, { timeout: 5000, label: "清理遗留快速窗口" });
}
await invokeMain("system_register_shortcut", { accelerator: "Ctrl+Shift+N" });

await invokeMain("workspace_set_root", { path: workspaceDir });
await page.evaluate(() => {
  location.hash = "#/";
});
await page.reload();
await page.waitForSelector(".app-shell");
await page.waitForSelector(".statusbar");
await page.waitForTimeout(800);

// 1. 启动快捷键注册状态
const initialStatus = await invokeMain("system_shortcut_status");
record(
  "启动时全局快捷键已注册",
  initialStatus.ok === true &&
    initialStatus.value.registered === true &&
    initialStatus.value.accelerator === "Ctrl+Shift+N",
  initialStatus.value ?? initialStatus.error,
);

// 2. 创建快速窗口并聚焦
const filesBeforeFirst = listQuickFiles();
await invokeMain("system_show_quick_window");
let quick = await waitQuickPage();
await quick.waitForSelector(".quick-capture");
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(800);
const focused = await waitFor(
  () =>
    quick.evaluate(() => {
      const active = document.activeElement;
      return Boolean(
        active && (active.classList.contains("cm-content") || active.closest(".cm-editor")),
      );
    }),
  { timeout: 6000, label: "快速窗口编辑器聚焦" },
);
const focusDetail = await quick.evaluate(() => {
  const active = document.activeElement;
  return { tag: active?.tagName, className: active?.className, hasFocus: document.hasFocus() };
});
const firstQuickFile = await chooseQuickFile(filesBeforeFirst);
record(
  "快速窗口创建、默认 Inbox 笔记并聚焦编辑器",
  Boolean(quick) && focused && Boolean(firstQuickFile),
  {
    focused,
    focusDetail,
    firstQuickFile,
  },
);
await quick.waitForTimeout(500);
await quick.screenshot({ path: ".screenshots/m4-quick-capture.png" });

// 3. 重复触发复用窗口
const filesBeforeRepeat = listQuickFiles();
await invokeMain("system_show_quick_window");
await invokeMain("system_show_quick_window");
await quick.waitForTimeout(900);
record(
  "连续触发快捷键复用同一快速窗口",
  quickPages().length === 1 && listQuickFiles().length === filesBeforeRepeat.length,
  {
    windows: quickPages().length,
    notesBefore: filesBeforeRepeat.length,
    notesAfter: listQuickFiles().length,
  },
);

// 4. 快捷键参数校验与修改
const invalidShortcut = await invokeMain("system_register_shortcut", { accelerator: "Ctrl+" });
record(
  "非法快捷键被拒绝",
  invalidShortcut.ok === false && invalidShortcut.error?.code === "INVALID_ARGUMENT",
  invalidShortcut.error,
);
const changedShortcut = await invokeMain("system_register_shortcut", { accelerator: "Ctrl+Alt+K" });
const changedStatus = await invokeMain("system_shortcut_status");
record(
  "修改全局快捷键并注销旧快捷键",
  changedShortcut.ok === true &&
    changedStatus.value.registered === true &&
    changedStatus.value.accelerator === "Ctrl+Alt+K",
  changedStatus.value,
);
const restoredShortcut = await invokeMain("system_register_shortcut", {
  accelerator: "Ctrl+Shift+N",
});
record(
  "恢复默认快捷键",
  restoredShortcut.ok === true && restoredShortcut.value.registered === true,
  restoredShortcut.value,
);

// 5. 真实系统保留快捷键冲突：Ctrl+Alt+Delete 由 Windows 安全序列占用
const conflictResult = await invokeMain("system_register_shortcut", {
  accelerator: "Ctrl+Alt+Delete",
});
const afterConflict = await invokeMain("system_shortcut_status");
record(
  "快捷键被占用时返回 SHORTCUT_CONFLICT 并恢复旧快捷键",
  conflictResult.ok === false &&
    conflictResult.error?.code === "SHORTCUT_CONFLICT" &&
    afterConflict.value.registered === true &&
    afterConflict.value.accelerator === "Ctrl+Shift+N",
  { error: conflictResult.error, status: afterConflict.value },
);

// 6. 关闭快速窗口后使用真实 OS 快捷键呼出
await quick.getByRole("button", { name: "保存并关闭", exact: true }).click();
await waitFor(() => quick.isClosed(), { timeout: 10000, label: "快速窗口关闭" });
record("保存并关闭销毁快速窗口", quick.isClosed(), {});

const sendKeys = spawnSync(
  "powershell",
  [
    "-NoProfile",
    "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+n')",
  ],
  { encoding: "utf8" },
);
quick = await waitQuickPage(12000);
record("真实全局快捷键 Ctrl+Shift+N 呼出快速窗口", Boolean(quick) && quickPages().length === 1, {
  sendKeysStatus: sendKeys.status,
  windows: quickPages().length,
});
if (!quick) {
  // 继续执行其余用例；OS 热键结果已单独记录。
  await invokeMain("system_show_quick_window");
  quick = await waitQuickPage();
}
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(1200);

// 7. 快速窗口自动保存
const quickFileForAutosave = newestQuickFile();
await quick.locator(".cm-content").click();
await quick.keyboard.press("Control+End");
await quick.keyboard.insertText("快速记录自动保存 M4");
await quick.waitForTimeout(1500);
let quickDisk = quickFileForAutosave
  ? fs.readFileSync(path.join(inboxDir, quickFileForAutosave), "utf8")
  : "";
record("快速窗口自动保存到 Markdown 文件", quickDisk.includes("快速记录自动保存 M4"), {
  file: quickFileForAutosave,
});

// 8. 主窗口收到 workspace-changed 并刷新列表
const quickTitle = quickFileForAutosave.replace(/\.md$/i, "");
const listed = await waitFor(
  () =>
    page.evaluate(
      (title) =>
        Array.from(document.querySelectorAll(".note-item")).some((element) =>
          element.textContent?.includes(title),
        ),
      quickTitle,
    ),
  { timeout: 6000, label: "主窗口刷新快速笔记" },
);
record("主窗口自动刷新快速窗口创建的新笔记", listed, { quickTitle });

// 9. 快速窗口图片粘贴
const demoImagePath = path.join(workspaceDir, "assets", "images", "demo.png");
fs.writeFileSync(
  demoImagePath,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const clipboardScript = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  `$img=[System.Drawing.Image]::FromFile('${demoImagePath.replace(/'/g, "''")}')`,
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
const assetsDir = path.join(workspaceDir, "assets", "images");
const assetsBeforePaste = fs.readdirSync(assetsDir).length;
await quick.locator(".cm-content").click();
await quick.keyboard.press("Control+End");
await quick.keyboard.press("Control+V");
await quick.waitForTimeout(2000);
const assetsAfterPaste = fs.readdirSync(assetsDir).length;
quickDisk = fs.readFileSync(path.join(inboxDir, quickFileForAutosave), "utf8");
record(
  "快速窗口 Ctrl+V 粘贴图片并写入相对路径",
  clipboardSetup.status === 0 &&
    assetsAfterPaste > assetsBeforePaste &&
    quickDisk.includes("assets/images/image-"),
  { assetsBeforePaste, assetsAfterPaste },
);

// 10. 快速窗口表格编辑 + 关闭前提交
await quick.locator(".cm-content").click();
await quick.keyboard.press("Control+End");
await quick.keyboard.insertText("\n| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 3 |\n");
await quick.waitForSelector(".cm-table-widget");
const tableCell = quick
  .locator(".cm-table-widget tbody tr")
  .first()
  .locator("td")
  .first()
  .locator(".cm-table-cell");
await tableCell.fill("香蕉M4");
await quick.getByRole("button", { name: "保存并关闭", exact: true }).click();
await waitFor(() => quick.isClosed(), { timeout: 10000, label: "表格关闭提交后关闭窗口" });
quickDisk = fs.readFileSync(path.join(inboxDir, quickFileForAutosave), "utf8");
record(
  "关闭前提交表格单元格输入且窗口关闭",
  quick.isClosed() && quickDisk.includes("| 香蕉M4 | 3 |"),
  { closed: quick.isClosed(), hasCell: quickDisk.includes("香蕉M4") },
);

// 11. 保存失败阻止关闭
const filesBeforeFailure = listQuickFiles();
await invokeMain("system_show_quick_window");
quick = await waitQuickPage();
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(700);
const failureFile = await chooseQuickFile(filesBeforeFailure);
await quick.locator(".cm-content").click();
await quick.keyboard.insertText("保存失败仍保留 M4");
fs.chmodSync(path.join(inboxDir, failureFile), 0o444);
await quick.getByRole("button", { name: "保存并关闭", exact: true }).click();
await quick.waitForTimeout(1800);
const blockedToast = await quick
  .locator(".toast.error")
  .last()
  .innerText()
  .catch(() => "");
record(
  "保存失败阻止关闭并保留窗口内容",
  !quick.isClosed() &&
    (await quick.locator(".cm-content").innerText()).includes("保存失败仍保留 M4"),
  { toast: blockedToast.slice(0, 80) },
);

// 12. 恢复写权限后保存并关闭
fs.chmodSync(path.join(inboxDir, failureFile), 0o666);
await quick.getByRole("button", { name: "保存并关闭", exact: true }).click();
await waitFor(() => quick.isClosed(), { timeout: 10000, label: "恢复后关闭快速窗口" });
const failureDisk = fs.readFileSync(path.join(inboxDir, failureFile), "utf8");
record("恢复写入后保存并关闭成功", quick.isClosed() && failureDisk.includes("保存失败仍保留 M4"), {
  closed: quick.isClosed(),
});

// 13. 主窗口关闭按钮隐藏到托盘
const visibleBefore = await invokeMain("plugin:window|is_visible", { label: "main" });
const closeResult = await invokeMain("plugin:window|close", { label: "main" });
await page.waitForTimeout(1200);
const visibleHidden = await invokeMain("plugin:window|is_visible", { label: "main" });
await invokeMain("system_show_main_window");
await page.waitForTimeout(900);
const visibleShown = await invokeMain("plugin:window|is_visible", { label: "main" });
record(
  "主窗口关闭按钮隐藏到托盘并可重新打开",
  visibleBefore.value === true &&
    closeResult.ok === true &&
    visibleHidden.value === false &&
    visibleShown.value === true,
  {
    visibleBefore: visibleBefore.value,
    visibleHidden: visibleHidden.value,
    visibleShown: visibleShown.value,
  },
);

// 14. 主窗口与快速窗口同时编辑不同文件
await invokeMain("note_create", {
  parentRelativePath: null,
  title: "M4 并行主窗口",
  content: "# 并行主窗口\n\n",
});
await page.reload();
await page.waitForSelector(".note-item");
await page.locator(".note-item", { hasText: "M4 并行主窗口" }).first().click();
await page.waitForSelector(".cm-editor");
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.keyboard.insertText("主窗口并行内容");

const filesBeforeParallel = listQuickFiles();
await invokeMain("system_show_quick_window");
quick = await waitQuickPage();
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(700);
const parallelQuickFile = await chooseQuickFile(filesBeforeParallel);
await quick.locator(".cm-content").click();
await quick.keyboard.insertText("快速窗口并行内容");
await page.waitForTimeout(1600);
const mainDisk = fs.readFileSync(path.join(inboxDir, "M4 并行主窗口.md"), "utf8");
const parallelQuickDisk = fs.readFileSync(path.join(inboxDir, parallelQuickFile), "utf8");
record(
  "主窗口与快速窗口同时编辑不同文件互不覆盖",
  mainDisk.includes("主窗口并行内容") && parallelQuickDisk.includes("快速窗口并行内容"),
  {
    main: mainDisk.includes("主窗口并行内容"),
    quick: parallelQuickDisk.includes("快速窗口并行内容"),
  },
);

// 15. 同一文件双 WebView revision 冲突
await invokeMain("note_create", {
  parentRelativePath: null,
  title: "M4 冲突文件",
  content: "# 冲突文件\n\n初始\n",
});
const conflictPath = "Inbox/M4 冲突文件.md";
const staleRead = await invokeMain("note_read", { relativePath: conflictPath });
const staleRevision = staleRead.value.revision;
await invokeMain("note_write", {
  relativePath: conflictPath,
  content: "# 冲突文件\n\n主窗口已保存\n",
  expectedRevision: staleRevision,
  expectedWorkspaceRoot: workspaceDir,
});
const staleWrite = await invoke(quick, "note_write", {
  relativePath: conflictPath,
  content: "# 冲突文件\n\n旧的快速窗口内容\n",
  expectedRevision: staleRevision,
  expectedWorkspaceRoot: workspaceDir,
});
const conflictDisk = fs.readFileSync(path.join(inboxDir, "M4 冲突文件.md"), "utf8");
record(
  "同一文件旧 revision 写入被拒绝，不静默覆盖",
  staleWrite.ok === false &&
    staleWrite.error?.code === "EXTERNAL_MODIFICATION_CONFLICT" &&
    conflictDisk.includes("主窗口已保存"),
  { error: staleWrite.error, disk: conflictDisk.slice(0, 40) },
);

// 16. SVG 附件安全
await invokeMain("note_create", {
  parentRelativePath: null,
  title: "M4 SVG",
  content: "# SVG 安全\n",
});
const svgPath = path.join(assetsDir, "evil.svg");
fs.writeFileSync(
  svgPath,
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>window.__svgPwned=true</script><circle cx="50" cy="50" r="40" fill="red"/></svg>',
  "utf8",
);
const svgCdp = await context.newCDPSession(page);
await svgCdp.send("Network.enable");
let svgHeaders = null;
svgCdp.on("Network.responseReceived", (event) => {
  if (event.response.url.includes("evil.svg")) svgHeaders = event.response.headers;
});
const svgImage = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const image = new Image();
      image.onload = () =>
        resolve({ loaded: true, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve({ loaded: false, width: 0, height: 0 });
      image.src =
        "http://qnasset.localhost/?note=Inbox%2FM4%20SVG.md&src=..%2Fassets%2Fimages%2Fevil.svg";
      document.body.appendChild(image);
    }),
);
await page.waitForTimeout(500);
const svgPwned = await page.evaluate(() => window.__svgPwned === true);
await svgCdp.detach();
const svgHeaderMap = Object.fromEntries(
  Object.entries(svgHeaders ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
);
record(
  "SVG 附件以限制性 CSP 返回且不执行脚本",
  svgImage.loaded === true &&
    svgPwned === false &&
    String(svgHeaderMap["content-type"]).includes("image/svg+xml") &&
    svgHeaderMap["x-content-type-options"] === "nosniff" &&
    String(svgHeaderMap["content-security-policy"]).includes("default-src 'none'"),
  { svgImage, svgPwned, headers: svgHeaderMap },
);

// 17. 200% 缩放
const zoomResult = await invoke(quick, "system_set_zoom", { factor: 2.0 });
await quick.waitForTimeout(900);
const zoomLayout = await quick.evaluate(() => {
  const shell = document.querySelector(".quick-capture");
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    shellWidth: shell?.getBoundingClientRect().width ?? 0,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
await quick.screenshot({ path: ".screenshots/m4-quick-capture-200.png" });
await invoke(quick, "system_set_zoom", { factor: 1.0 });
record(
  "200% 缩放下快速窗口布局正常",
  zoomResult.ok === true &&
    zoomLayout.shellWidth > 0 &&
    zoomLayout.shellWidth <= zoomLayout.innerWidth + 1 &&
    zoomLayout.overflowX <= 1,
  zoomLayout,
);

// 18. 快速窗口保存并继续
const filesBeforeContinue = listQuickFiles();
await quick.getByRole("button", { name: "保存并继续", exact: true }).click();
await quick.waitForTimeout(1200);
const continuedFile = await chooseQuickFile(filesBeforeContinue);
record("保存并继续创建下一条 Inbox 笔记", Boolean(continuedFile) && quickPages().length === 1, {
  continuedFile,
});

// 19. 快速窗口右上角关闭（X）同样先提交再销毁
await quick.locator(".cm-content").click();
await quick.keyboard.insertText("右上角关闭 M4");
await invoke(quick, "plugin:window|close", { label: "quick-capture" });
await waitFor(() => quick.isClosed(), { timeout: 10000, label: "快速窗口 X 关闭" });
const xCloseDisk = fs.readFileSync(path.join(inboxDir, continuedFile), "utf8");
record("快速窗口右上角关闭前提交内容", quick.isClosed() && xCloseDisk.includes("右上角关闭 M4"), {
  closed: quick.isClosed(),
  saved: xCloseDisk.includes("右上角关闭 M4"),
});

// 20. 退出被保存失败阻止
await invokeMain("system_show_quick_window");
quick = await waitQuickPage();
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(900);
await quick.locator(".cm-content").click();
await quick.keyboard.insertText("退出阻止 M4");
const quitFile = newestQuickFile();
fs.chmodSync(path.join(inboxDir, quitFile), 0o444);
const blockedQuit = await invokeMain("system_request_quit");
await page.waitForTimeout(2200);
const quitBlockedToast = await page
  .locator(".toast.error")
  .last()
  .innerText()
  .catch(() => "");
const appAlive = !(await page.isClosed());
record(
  "保存失败时退出被阻止并提示用户",
  blockedQuit.ok === true && appAlive && Boolean(quitBlockedToast),
  { toast: quitBlockedToast.slice(0, 80) },
);

// 20. 恢复后托盘退出协调成功（应用退出，测试结束）
fs.chmodSync(path.join(inboxDir, quitFile), 0o666);
await invokeMain("system_request_quit");
let exited = false;
await waitFor(
  () => {
    exited = !browser.isConnected();
    return exited;
  },
  { timeout: 15000, interval: 500, label: "应用退出" },
);
record("所有窗口保存成功后退出应用", exited, { connected: browser.isConnected() });

const failed = results.filter((item) => !item.ok);
console.log(`\nM4 E2E 结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const item of failed) console.log(`FAILED ${item.name}`);
  process.exitCode = 1;
}
try {
  await browser.close();
} catch {
  // 应用退出后 CDP 已断开。
}

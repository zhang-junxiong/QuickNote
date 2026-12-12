import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "localhost:1420";
const APP_EXE =
  process.env.QUICKNOTE_APP_EXE ??
  path.join(process.cwd(), "src-tauri", "target", "debug", "quicknote.exe");
const results = [];

function record(name, ok, details) {
  results.push({ name, ok });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}`,
    details === undefined ? "" : JSON.stringify(details),
  );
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

async function waitForValue(predicate, { timeout = 15000, interval = 200, label = "值" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      // 页面重建过程中忽略瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return null;
}

const browser = await chromium.connectOverCDP(CDP_URL);
const context = browser.contexts()[0];

function mainPage() {
  return context
    .pages()
    .find(
      (candidate) =>
        candidate.url().includes(PAGE_MATCH) &&
        !candidate.url().includes("quick-capture") &&
        !candidate.url().includes("#/external") &&
        !candidate.isClosed(),
    );
}
function externalPages() {
  return context
    .pages()
    .filter((candidate) => candidate.url().includes("#/external") && !candidate.isClosed());
}
/** 从外部窗口 URL 中取出会话 ID。 */
function externalIdOf(candidate) {
  const hash = candidate.url().split("#")[1] ?? "";
  return new URLSearchParams(hash.split("?")[1] ?? "").get("id") ?? "";
}

let page = mainPage();
if (!page) throw new Error(`未找到 QuickNote 主页面（${PAGE_MATCH}）`);
page.setDefaultTimeout(30000);
// 清空上一次运行留在内存中的编辑会话与标签，保证批量打开断言从干净状态开始。
await page.goto(new URL("/#/", page.url()).href);
await page.reload();
await page.waitForSelector(".app-shell");
await page.waitForTimeout(500);

async function invoke(target, command, args) {
  return target.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },
    { command, args },
  );
}
const invokeMain = (command, args = {}) => invoke(page, command, args);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g1-rework-"));
// 清理上一次运行遗留的外部窗口，保证“只打开一个窗口”的断言有效。
for (const leftover of externalPages()) {
  const id = externalIdOf(leftover);
  if (id) await invoke(page, "external_close_window", { id });
}
await waitFor(() => externalPages().length === 0, { label: "清理遗留外部窗口" });

const workspaceA = path.join(temp, "alpha");
const workspaceB = path.join(temp, "beta");
const externalDir = path.join(temp, "外部 目录");
fs.mkdirSync(path.join(workspaceA, "Inbox"), { recursive: true });
fs.mkdirSync(path.join(workspaceB, "Inbox"), { recursive: true });
fs.mkdirSync(path.join(externalDir, "images"), { recursive: true });

// ---------------------------------------------------------------- 准备两个工作区
const setA = await invokeMain("workspace_set_root", { path: workspaceA });
record("注册工作区 A", setA.ok === true, setA.ok ? setA.value.root : setA.error);
const addB = await invokeMain("workspace_add_root", { path: workspaceB });
record("注册工作区 B", addB.ok === true, addB.ok ? addB.value.root : addB.error);
const listBoth = await invokeMain("workspace_list");
const findByRoot = (list, root) =>
  (list ?? []).find(
    (item) =>
      item.root.replace(/[\\/]+$/, "").toLowerCase() === root.replace(/[\\/]+$/, "").toLowerCase(),
  );
const idA = listBoth.ok ? findByRoot(listBoth.value, workspaceA)?.id : null;
const idB = listBoth.ok ? findByRoot(listBoth.value, workspaceB)?.id : null;
record("两个工作区拥有独立本机 UUID", Boolean(idA && idB && idA !== idB), { idA, idB });
await invokeMain("workspace_switch", { workspaceId: idA });

// ------------------------------------------------- F06：工作区内 .markdown 全链路
fs.writeFileSync(
  path.join(workspaceA, "Inbox", "扩展名笔记.markdown"),
  "# 扩展名笔记\n\nmarkdown 扩展名正文\n",
  "utf8",
);
const listMarkdown = await invokeMain("note_list", { workspaceId: idA });
record(
  "工作区枚举包含 .markdown 文件",
  listMarkdown.ok &&
    listMarkdown.value.some((note) => note.relativePath === "Inbox/扩展名笔记.markdown"),
  listMarkdown.ok ? listMarkdown.value.map((note) => note.relativePath) : listMarkdown.error,
);
const readMarkdown = await invokeMain("note_read", {
  relativePath: "Inbox/扩展名笔记.markdown",
  workspaceId: idA,
});
record(
  "工作区内 .markdown 可读取",
  readMarkdown.ok && readMarkdown.value.content.includes("markdown 扩展名正文"),
  readMarkdown.ok ? readMarkdown.value.relativePath : readMarkdown.error,
);

await page.evaluate(() => {
  location.hash = "#/";
});
await page.waitForSelector(".app-shell");
const markdownItem = page.locator(".note-item", { hasText: "扩展名笔记" });
const markdownVisible = await waitFor(async () => (await markdownItem.count()) > 0, {
  label: "笔记列表中的 .markdown 条目",
});
record("界面笔记列表显示 .markdown 条目", markdownVisible);
if (markdownVisible) {
  await markdownItem.first().click();
  const opened = await waitFor(
    async () => {
      const status = await page.locator(".status-path").first().innerText();
      return status.includes("扩展名笔记.markdown");
    },
    { label: "编辑器打开 .markdown" },
  );
  record("界面可打开工作区内 .markdown", opened);
}

// ------------------------------------------- F06：外部会话复用（同一文件只开一个窗口）
const externalFile = path.join(externalDir, "外部 笔记.md");
fs.writeFileSync(externalFile, "# 外部笔记\n\n原始内容\n", "utf8");
const openOnce = await invokeMain("external_open", { path: externalFile });
record(
  "外部文件首次打开建立会话",
  openOnce.ok === true,
  openOnce.ok ? openOnce.value : openOnce.error,
);
const openTwice = await invokeMain("external_open", { path: externalFile });
record(
  "重复打开同一外部文件复用同一会话",
  openTwice.ok === true &&
    openTwice.value.id === openOnce.value.id &&
    openTwice.value.reused === true,
  openTwice.ok ? openTwice.value : openTwice.error,
);
const hasExternalWindow = await waitFor(() => externalPages().length > 0, {
  label: "外部文档窗口",
});
record("外部文件只打开一个窗口", hasExternalWindow && externalPages().length === 1, {
  windows: externalPages().length,
});

const externalPage = externalPages()[0];
externalPage.setDefaultTimeout(30000);
await externalPage.waitForSelector(".external-editor", { timeout: 15000 });
const externalTitle = await externalPage.locator(".external-title strong").innerText();
record("外部窗口显示文件名", externalTitle.includes("外部 笔记"), externalTitle);

// ------------------------------------------- F06：外部窗口未保存内容受保护（关闭拦截）
await externalPage.getByRole("button", { name: "行内", exact: true }).click();
await externalPage.locator(".external-editor .cm-content[contenteditable=true]").click();
await externalPage.keyboard.press("Control+A");
await externalPage.keyboard.insertText("# 外部笔记\n\n未保存的新内容\n");
const diskBeforeClose = fs.readFileSync(externalFile, "utf8");
record("外部窗口输入不会直接写回原文件", !diskBeforeClose.includes("未保存的新内容"));
const closeRequest = await externalPage.evaluate(async () => {
  try {
    // 外部窗口 label 由会话 ID 派生：external-<前 8 位>。
    const id = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("id") ?? "";
    await window.__TAURI_INTERNALS__.invoke("plugin:window|close", {
      label: `external-${id.slice(0, 8)}`,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
});
record("触发原生关闭请求", closeRequest.ok === true, closeRequest.error);
const promptVisible = await waitFor(
  async () => (await externalPage.locator(".external-warn").count()) > 0,
  {
    label: "未保存内容关闭提示",
  },
);
record("未保存内容时关闭被拦截并提示", promptVisible);
record(
  "拦截期间原文件内容未被改写",
  !fs.readFileSync(externalFile, "utf8").includes("未保存的新内容"),
);

// 保存并关闭：内容写回原文件，窗口关闭。
await externalPage.getByRole("button", { name: "保存并关闭" }).click();
const savedToDisk = await waitFor(
  () => fs.readFileSync(externalFile, "utf8").includes("未保存的新内容"),
  { label: "外部文件写回" },
);
record("确认保存后写回原文件", savedToDisk);
const windowClosed = await waitFor(() => externalPages().length === 0, { label: "外部窗口关闭" });
record("保存后外部窗口关闭", windowClosed);

// ------------------------------------------------------- F07：外部窗口导入到工作区
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const importFile = path.join(externalDir, "附件 测试.md");
fs.mkdirSync(path.join(workspaceA, "Inbox", "导入"), { recursive: true });
fs.writeFileSync(path.join(externalDir, "images", "plain.png"), PNG_1PX);
fs.writeFileSync(path.join(externalDir, "images", "angle space.png"), PNG_1PX);
fs.writeFileSync(path.join(externalDir, "images", "space name.png"), PNG_1PX);
fs.writeFileSync(path.join(externalDir, "images", "hash#name.png"), PNG_1PX);
fs.writeFileSync(
  importFile,
  "# 附件测试\n\n![普通](images/plain.png)\n\n![尖括号](<images/angle space.png>)\n\n![百分号](images/space%20name.png)\n\n![井号](images/hash%23name.png)\n",
  "utf8",
);
const originalImportText = fs.readFileSync(importFile, "utf8");
const openImport = await invokeMain("external_open", { path: importFile });
record(
  "打开待导入的外部文件",
  openImport.ok === true,
  openImport.ok ? openImport.value : openImport.error,
);
const importWindowReady = await waitFor(() => externalPages().length > 0, {
  label: "导入用外部窗口",
});
const importPage = externalPages()[0] ?? null;
record("外部窗口出现导入入口", importWindowReady && Boolean(importPage));
if (importPage) {
  await importPage.getByRole("button", { name: "导入到工作区" }).click();
  await importPage.waitForSelector(".external-workspace", { timeout: 15000 });
  const options = await importPage.locator(".external-workspace option").allInnerTexts();
  record("外部窗口可选择目标工作区", options.length >= 1, options);
  await importPage.locator(".external-workspace").selectOption(idA);
  const folderReady = await waitFor(
    async () => {
      const folders = await importPage.locator(".external-parent option").allInnerTexts();
      return folders.some((text) => text.includes("Inbox/导入"));
    },
    { label: "目标目录下拉加载" },
  );
  record("外部窗口可选择工作区内已存在的目标目录", folderReady);
  await importPage.locator(".external-parent").selectOption("Inbox/导入");

  // 提交前预览：取消不得写入任何文件。
  await importPage.getByRole("button", { name: "预览导入" }).click();
  const previewVisible = await waitFor(
    async () => (await importPage.locator(".import-preview").count()) > 0,
    { label: "导入预览面板" },
  );
  record("导入前展示目标与附件预览", previewVisible);
  if (previewVisible) {
    const previewText = await importPage.locator(".import-preview").innerText();
    record(
      "预览显示目标目录、目标笔记与四类附件",
      previewText.includes("Inbox") &&
        previewText.includes("附件 测试.md") &&
        previewText.includes("plain.png") &&
        previewText.includes("angle space.png") &&
        previewText.includes("space name.png") &&
        previewText.includes("hash#name.png"),
      previewText,
    );
    record(
      "预览阶段尚未写入目标文件",
      !fs.existsSync(path.join(workspaceA, "Inbox", "导入", "附件 测试.md")),
    );
    await importPage.locator(".import-preview").getByRole("button", { name: "取消" }).click();
    const cancelledPreview = await waitFor(
      async () => (await importPage.locator(".import-preview").count()) === 0,
      { label: "取消导入预览" },
    );
    record(
      "取消导入不产生任何写入",
      cancelledPreview &&
        !fs.existsSync(path.join(workspaceA, "Inbox", "导入", "附件 测试.md")) &&
        !fs.existsSync(path.join(workspaceA, "assets", "imported", "plain.png")),
    );
  }

  await importPage.getByRole("button", { name: "导入到工作区" }).click();
  await importPage.getByRole("button", { name: "预览导入" }).click();
  await waitFor(async () => (await importPage.locator(".import-preview").count()) > 0, {
    label: "再次打开导入预览",
  });
  await importPage.locator(".import-preview").getByRole("button", { name: "确认导入" }).click();
  const importedPath = path.join(workspaceA, "Inbox", "导入", "附件 测试.md");
  const imported = await waitFor(() => fs.existsSync(importedPath), {
    label: "导入到指定目标目录",
  });
  record("确认导入后文件进入目标工作区子目录", imported);
  if (imported) {
    const importedText = fs.readFileSync(importedPath, "utf8");
    const assetsDir = path.join(workspaceA, "assets", "imported");
    record(
      "普通附件链接被重写到工作区附件目录",
      importedText.includes("../../assets/imported/plain.png") &&
        fs.existsSync(path.join(assetsDir, "plain.png")),
      importedText,
    );
    record(
      "尖括号内带空格的附件路径被完整重写并复制",
      importedText.includes("../../assets/imported/angle%20space.png") &&
        !importedText.includes("<images/angle space.png>") &&
        fs.existsSync(path.join(assetsDir, "angle space.png")),
      importedText,
    );
    record(
      "百分号编码附件链接被重写为有效目标并复制",
      importedText.includes("../../assets/imported/space%20name.png") &&
        fs.existsSync(path.join(assetsDir, "space name.png")),
      importedText,
    );
    record(
      "编码的井号保留为文件名而不是链接片段",
      importedText.includes("../../assets/imported/hash%23name.png") &&
        fs.existsSync(path.join(assetsDir, "hash#name.png")),
      importedText,
    );
    record("导入保留原件及原始内容", fs.readFileSync(importFile, "utf8") === originalImportText);

    // 同名再次导入：预览显示重名处理，确认后生成不覆盖的新文件。
    await importPage.getByRole("button", { name: "导入到工作区" }).click();
    await importPage.getByRole("button", { name: "预览导入" }).click();
    const duplicatePreview = await waitFor(
      async () => (await importPage.locator(".import-preview").count()) > 0,
      { label: "重名导入预览" },
    );
    if (duplicatePreview) {
      const duplicateText = await importPage.locator(".import-preview").innerText();
      record(
        "重名导入在预览中显示自动后缀",
        duplicateText.includes("附件 测试-2.md") && duplicateText.includes("重名"),
        duplicateText,
      );
    }
    await importPage.locator(".import-preview").getByRole("button", { name: "确认导入" }).click();
    const duplicateImported = await waitFor(
      () => fs.existsSync(path.join(workspaceA, "Inbox", "导入", "附件 测试-2.md")),
      { label: "重名导入生成新文件" },
    );
    record("重复导入重名时保留两个文件", duplicateImported);

    // 选择「工作区根目录」必须写入实际根目录，而不是默认 Inbox。
    await importPage.getByRole("button", { name: "导入到工作区" }).click();
    await importPage.locator(".external-parent").selectOption("");
    await importPage.getByRole("button", { name: "预览导入" }).click();
    await waitFor(async () => (await importPage.locator(".import-preview").count()) > 0, {
      label: "根目录导入预览",
    });
    const rootPreviewText = await importPage.locator(".import-preview").innerText();
    record(
      "根目录导入预览显示实际工作区根",
      rootPreviewText.includes(workspaceA) && rootPreviewText.includes("附件 测试.md"),
      rootPreviewText,
    );
    await importPage.locator(".import-preview").getByRole("button", { name: "确认导入" }).click();
    const rootImported = await waitFor(() => fs.existsSync(path.join(workspaceA, "附件 测试.md")), {
      label: "根目录导入",
    });
    record(
      "选择工作区根目录时导入到根而不是 Inbox",
      rootImported && !fs.existsSync(path.join(workspaceA, "Inbox", "附件 测试.md")),
    );

    // 预览后目标被占用：确认必须要求重新预览，不能偷偷写成 -2。
    const staleSource = path.join(externalDir, "并发预览.md");
    fs.writeFileSync(staleSource, "# 并发预览\n", "utf8");
    fs.mkdirSync(path.join(workspaceA, "Inbox", "预览"), { recursive: true });
    await invokeMain("external_open", { path: staleSource });
    const stalePage = await waitForValue(
      () => externalPages().find((item) => item !== importPage) ?? null,
      { label: "并发预览外部窗口" },
    );
    if (stalePage) {
      await stalePage.getByRole("button", { name: "导入到工作区" }).click();
      await stalePage.waitForSelector(".external-workspace", { timeout: 15000 });
      await stalePage.locator(".external-workspace").selectOption(idA);
      await stalePage.locator(".external-parent").selectOption("Inbox/预览");
      await stalePage.getByRole("button", { name: "预览导入" }).click();
      await waitFor(async () => (await stalePage.locator(".import-preview").count()) > 0, {
        label: "并发预览面板",
      });
      const staleTarget = path.join(workspaceA, "Inbox", "预览", "并发预览.md");
      fs.writeFileSync(staleTarget, "被其他操作占用", "utf8");
      await stalePage.locator(".import-preview").getByRole("button", { name: "确认导入" }).click();
      const staleToast = await waitFor(
        async () => {
          const toasts = await stalePage
            .locator(".toast")
            .allInnerTexts()
            .catch(() => []);
          return toasts.find((text) => text.includes("预览已过期")) ?? null;
        },
        { label: "预览失效提示" },
      );
      record(
        "预览后目标被占用时确认要求重新预览",
        Boolean(staleToast) &&
          fs.readFileSync(staleTarget, "utf8") === "被其他操作占用" &&
          !fs.existsSync(path.join(workspaceA, "Inbox", "预览", "并发预览-2.md")),
        staleToast,
      );
      await stalePage.locator(".import-preview").getByRole("button", { name: "取消" }).click();
      fs.unlinkSync(staleTarget);
      await stalePage.getByRole("button", { name: "导入到工作区" }).click();
      await stalePage.getByRole("button", { name: "预览导入" }).click();
      await waitFor(async () => (await stalePage.locator(".import-preview").count()) > 0, {
        label: "重新预览",
      });
      await stalePage.locator(".import-preview").getByRole("button", { name: "确认导入" }).click();
      record(
        "重新预览后可正常导入",
        await waitFor(() => fs.existsSync(staleTarget), { label: "重新预览导入" }),
      );
      await invokeMain("external_close_window", { id: externalIdOf(stalePage) });
    }

    // 附件目录被普通文件占用：失败不得留下笔记或残留，修复后可重试。
    const failedSource = path.join(externalDir, "附件 失败.md");
    fs.writeFileSync(failedSource, "# 附件失败\n\n![x](images/plain.png)\n", "utf8");
    fs.mkdirSync(path.join(workspaceB, "assets"), { recursive: true });
    fs.writeFileSync(path.join(workspaceB, "assets", "imported"), "not a directory", "utf8");
    await invokeMain("external_open", { path: failedSource });
    const failurePage = await waitForValue(
      () => externalPages().find((item) => item !== importPage) ?? null,
      { label: "附件失败外部窗口" },
    );
    if (failurePage) {
      await failurePage.getByRole("button", { name: "导入到工作区" }).click();
      await failurePage.waitForSelector(".external-workspace", { timeout: 15000 });
      await failurePage.locator(".external-workspace").selectOption(idB);
      await failurePage.locator(".external-parent").selectOption("");
      await failurePage.getByRole("button", { name: "预览导入" }).click();
      await waitFor(async () => (await failurePage.locator(".import-preview").count()) > 0, {
        label: "附件失败预览",
      });
      await failurePage
        .locator(".import-preview")
        .getByRole("button", { name: "确认导入" })
        .click();
      const failureToast = await waitFor(
        async () => {
          const toasts = await failurePage
            .locator(".toast")
            .allInnerTexts()
            .catch(() => []);
          return toasts.find((text) => text.includes("复制附件失败")) ?? null;
        },
        { label: "附件复制失败提示" },
      );
      record(
        "附件复制失败不留下笔记或残留",
        Boolean(failureToast) &&
          !fs.existsSync(path.join(workspaceB, "附件 失败.md")) &&
          fs.readFileSync(path.join(workspaceB, "assets", "imported"), "utf8") ===
            "not a directory",
        failureToast,
      );
      await failurePage.locator(".import-preview").getByRole("button", { name: "取消" }).click();
      fs.unlinkSync(path.join(workspaceB, "assets", "imported"));
      await failurePage.getByRole("button", { name: "导入到工作区" }).click();
      await failurePage.getByRole("button", { name: "预览导入" }).click();
      await waitFor(async () => (await failurePage.locator(".import-preview").count()) > 0, {
        label: "修复后重新预览",
      });
      await failurePage
        .locator(".import-preview")
        .getByRole("button", { name: "确认导入" })
        .click();
      const failedTarget = path.join(workspaceB, "附件 失败.md");
      record(
        "修复附件目录后重试只生成一篇笔记",
        await waitFor(() => fs.existsSync(failedTarget), { label: "附件失败重试" }),
      );
      const failedCount = fs
        .readdirSync(workspaceB)
        .filter((name) => name.startsWith("附件 失败")).length;
      record("附件失败重试没有重复笔记", failedCount === 1, { failedCount });
      await invokeMain("external_close_window", { id: externalIdOf(failurePage) });
    }

    // 用真实编辑器解析导入后的 Markdown，并确认附件实际加载。
    await page.evaluate(() => {
      location.hash = "#/settings";
    });
    await page.getByRole("heading", { name: "设置" }).waitFor();
    await page.getByRole("link", { name: "返回主窗口" }).click();
    await page.waitForSelector(".app-shell");
    const importedItem = page.locator(".note-item", { hasText: "附件 测试" });
    await waitFor(async () => (await importedItem.count()) > 0, { label: "导入笔记出现在列表" });
    if (await importedItem.count()) {
      await importedItem.first().click();
      const imagesReady = await waitFor(
        async () => (await page.locator(".cm-image-widget img").count()) >= 4,
        { label: "编辑器渲染四张图片" },
      );
      record("导入后的 Markdown 被解析并渲染图片", imagesReady);
      if (imagesReady) {
        const loaded = await waitFor(
          async () =>
            page.evaluate(() =>
              Array.from(document.querySelectorAll(".cm-image-widget img")).every(
                (img) => img.complete && img.naturalWidth > 0,
              ),
            ),
          { label: "附件实际加载" },
        );
        record("导入后的附件实际可加载", loaded);
        const noErrors = (await page.locator(".cm-image-error").count()) === 0;
        record("导入后的图片链接没有解析错误", noErrors);
        const sources = await page
          .locator(".cm-image-widget")
          .evaluateAll((nodes) => nodes.map((node) => node.dataset.src ?? ""));
        record(
          "图片路径指向工作区附件目录",
          sources.every((source) => source.includes("assets/imported/")),
          sources,
        );
      }
    }
  }
  await invokeMain("external_close_window", { id: externalIdOf(importPage) });
  await waitFor(() => externalPages().length === 0, { label: "关闭导入窗口" });
}

// ------------------------------------------------ F02：旧远端归属与按工作区隔离
const remoteA = path.join(temp, "remote-a.git");
const remoteB = path.join(temp, "remote-b.git");
execFileSync("git", ["init", "--bare", remoteA], { stdio: "ignore" });
execFileSync("git", ["init", "--bare", remoteB], { stdio: "ignore" });
await invokeMain("workspace_switch", { workspaceId: idA });
const configureA = await invokeMain("git_configure_remote", {
  remoteUrl: remoteA,
  username: "user-a",
  branch: "main",
  deviceName: "PC-A",
});
record(
  "为工作区 A 配置远端",
  configureA.ok === true,
  configureA.ok ? configureA.value : configureA.error,
);
await invokeMain("workspace_switch", { workspaceId: idB });
const statusB = await invokeMain("sync_get_status");
record(
  "B 的同步状态不继承 A 的远端",
  statusB.ok &&
    statusB.value.configured === false &&
    statusB.value.remoteUrl == null &&
    statusB.value.tokenConfigured === false,
  statusB.ok ? statusB.value : statusB.error,
);
for (const command of ["git_test_remote", "sync_preview", "sync_execute"]) {
  const blocked = await invokeMain(command);
  record(`B 不能使用 A 的远端（${command}）`, blocked.ok === false, blocked.error);
}
const configureB = await invokeMain("git_configure_remote", {
  remoteUrl: remoteB,
  username: "user-b",
  branch: "dev",
  deviceName: "PC-B",
});
record(
  "为工作区 B 配置自己的远端",
  configureB.ok === true,
  configureB.ok ? configureB.value : configureB.error,
);
const statusB2 = await invokeMain("sync_get_status");
record(
  "B 的重新配置只作用于 B",
  statusB2.ok && statusB2.value.remoteUrl === remoteB,
  statusB2.ok ? statusB2.value : statusB2.error,
);
await invokeMain("workspace_switch", { workspaceId: idA });
const statusA = await invokeMain("sync_get_status");
record(
  "A 的远端未被 B 覆盖",
  statusA.ok && statusA.value.remoteUrl === remoteA,
  statusA.ok ? statusA.value : statusA.error,
);
await invokeMain("workspace_switch", { workspaceId: idB });
const disconnectB = await invokeMain("git_disconnect_remote");
record(
  "B 断开自己的远端",
  disconnectB.ok === true,
  disconnectB.ok ? disconnectB.value : disconnectB.error,
);
await invokeMain("workspace_switch", { workspaceId: idA });
const statusA2 = await invokeMain("sync_get_status");
record(
  "B 断开后 A 的远端仍然可用",
  statusA2.ok && statusA2.value.remoteUrl === remoteA,
  statusA2.ok ? statusA2.value : statusA2.error,
);
const disconnectA = await invokeMain("git_disconnect_remote");
record(
  "清理 A 的远端配置",
  disconnectA.ok === true,
  disconnectA.ok ? disconnectA.value : disconnectA.error,
);

// F02：从正常入口显式选择远端、克隆并注册新库后，新副本保留本次选择的绑定。
await invokeMain("workspace_switch", { workspaceId: idA });
const configureCloneSource = await invokeMain("git_configure_remote", {
  remoteUrl: remoteA,
  username: "user-a",
  branch: "main",
  deviceName: "PC-A",
});
record("克隆前为 A 显式选择远端", configureCloneSource.ok === true);
await invokeMain("sync_set_mode", { workspaceId: idA, mode: "enabled" });
const cloneTarget = path.join(temp, "clone-target");
const cloned = await invokeMain("sync_clone_repository", {
  targetPath: cloneTarget,
  workspaceId: idA,
  expectedRemoteUrl: remoteA,
});
record("从显式选择的远端克隆", cloned.ok === true, cloned.ok ? cloned.value : cloned.error);
if (cloned.ok) {
  await invokeMain("workspace_set_root", { path: cloneTarget });
  const cloneList = await invokeMain("workspace_list");
  const idClone = cloneList.ok ? findByRoot(cloneList.value, cloneTarget)?.id : null;
  record("克隆目录已注册为独立工作区", Boolean(idClone) && idClone !== idA);
  const configureClone = idClone
    ? await (async () => {
        // 模拟用户在克隆等待期间切回原库：绑定仍按新登记 UUID 写入克隆库。
        await invokeMain("workspace_switch", { workspaceId: idA });
        return invokeMain("git_configure_remote", {
          remoteUrl: remoteA,
          username: "user-a",
          branch: "main",
          deviceName: "PC-A",
          workspaceId: idClone,
        });
      })()
    : null;
  if (idClone) await invokeMain("workspace_switch", { workspaceId: idClone });
  const cloneStatus = await invokeMain("sync_get_status");
  record(
    "新副本在注册后保留本次选择的远端绑定",
    configureClone?.ok === true && cloneStatus.ok && cloneStatus.value.remoteUrl === remoteA,
    cloneStatus.ok ? cloneStatus.value.remoteUrl : cloneStatus.error,
  );
  await invokeMain("workspace_switch", { workspaceId: idA });
  const sourceStatus = await invokeMain("sync_get_status");
  record(
    "克隆新库的绑定不覆盖原工作区配置",
    sourceStatus.ok && sourceStatus.value.remoteUrl === remoteA,
    sourceStatus.ok ? sourceStatus.value.remoteUrl : sourceStatus.error,
  );
  if (idClone) await invokeMain("workspace_remove", { workspaceId: idClone });
  await invokeMain("workspace_switch", { workspaceId: idA });
  await invokeMain("git_disconnect_remote");
}

// F02：克隆命令发出前存在异步保存/刷新窗口；从 A 切到 B 后，
// 实际克隆源、分支与最终绑定仍必须是发起时确认的 A/R1。
function createRemoteWithCommit(remotePath, workPath, branch, fileName, content) {
  execFileSync("git", ["init", "--bare", `--initial-branch=${branch}`, remotePath], {
    stdio: "ignore",
  });
  fs.mkdirSync(workPath, { recursive: true });
  execFileSync("git", ["init", "-b", branch, workPath], { stdio: "ignore" });
  fs.writeFileSync(path.join(workPath, fileName), content, "utf8");
  execFileSync("git", ["-C", workPath, "add", "."], { stdio: "ignore" });
  execFileSync(
    "git",
    [
      "-C",
      workPath,
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.com",
      "commit",
      "-m",
      "init",
    ],
    { stdio: "ignore" },
  );
  execFileSync("git", ["-C", workPath, "remote", "add", "origin", remotePath], {
    stdio: "ignore",
  });
  execFileSync("git", ["-C", workPath, "push", "origin", branch], { stdio: "ignore" });
}

const sourceR1 = path.join(temp, "source-r1.git");
const sourceR2 = path.join(temp, "source-r2.git");
createRemoteWithCommit(
  sourceR1,
  path.join(temp, "source-r1-work"),
  "release",
  "来源.md",
  "# R1 来源\n",
);
createRemoteWithCommit(
  sourceR2,
  path.join(temp, "source-r2-work"),
  "main",
  "来源.md",
  "# R2 来源\n",
);
await invokeMain("workspace_switch", { workspaceId: idA });
await invokeMain("git_configure_remote", {
  remoteUrl: sourceR1,
  username: "user-r1",
  branch: "release",
  deviceName: "PC-R1",
});
await invokeMain("sync_set_mode", { workspaceId: idA, mode: "enabled" });
await invokeMain("workspace_switch", { workspaceId: idB });
await invokeMain("git_configure_remote", {
  remoteUrl: sourceR2,
  username: "user-r2",
  branch: "main",
  deviceName: "PC-R2",
});
// 当前工作区已是 B，但克隆来源于发起时确认的 A。
const raceTarget = path.join(temp, "source-race-clone");
const raceClone = await invokeMain("sync_clone_repository", {
  targetPath: raceTarget,
  branch: "release",
  workspaceId: idA,
  expectedRemoteUrl: sourceR1,
});
const raceContent = raceClone.ok ? fs.readFileSync(path.join(raceTarget, "来源.md"), "utf8") : "";
record(
  "克隆命令使用发起来源 A 的远端与分支",
  raceClone.ok === true && raceContent.includes("R1 来源"),
  raceClone.ok ? raceContent : raceClone.error,
);
if (raceClone.ok) {
  await invokeMain("workspace_set_root", { path: raceTarget });
  const raceList = await invokeMain("workspace_list");
  const raceId = raceList.ok ? findByRoot(raceList.value, raceTarget)?.id : null;
  if (raceId) {
    await invokeMain("git_configure_remote", {
      remoteUrl: sourceR1,
      username: "user-r1",
      branch: "release",
      deviceName: "PC-R1",
      workspaceId: raceId,
    });
    await invokeMain("workspace_switch", { workspaceId: raceId });
    const raceStatus = await invokeMain("sync_get_status");
    record(
      "竞态克隆的新库绑定仍为发起来源 R1",
      raceStatus.ok && raceStatus.value.remoteUrl === sourceR1,
      raceStatus.ok ? raceStatus.value.remoteUrl : raceStatus.error,
    );
    await invokeMain("workspace_remove", { workspaceId: raceId });
  }
}
await invokeMain("workspace_switch", { workspaceId: idB });
const afterRaceB = await invokeMain("sync_get_status");
record(
  "竞态克隆未改动 B 的远端配置",
  afterRaceB.ok && afterRaceB.value.remoteUrl === sourceR2,
  afterRaceB.ok ? afterRaceB.value.remoteUrl : afterRaceB.error,
);
const mismatchTarget = path.join(temp, "source-mismatch-clone");
const mismatch = await invokeMain("sync_clone_repository", {
  targetPath: mismatchTarget,
  branch: "release",
  workspaceId: idA,
  expectedRemoteUrl: sourceR2,
});
const mismatchCode = typeof mismatch.error === "object" ? mismatch.error?.code : null;
const mismatchMessage =
  typeof mismatch.error === "string" ? mismatch.error : (mismatch.error?.message ?? "");
record(
  "来源确认不一致时拒绝克隆且不创建目录",
  mismatch.ok === false &&
    (mismatchCode === "EXTERNAL_MODIFICATION_CONFLICT" ||
      mismatchMessage.includes("克隆来源已变化")) &&
    !fs.existsSync(mismatchTarget),
  { code: mismatchCode, message: mismatchMessage, targetExists: fs.existsSync(mismatchTarget) },
);
await invokeMain("workspace_switch", { workspaceId: idA });
const afterRaceA = await invokeMain("sync_get_status");
record(
  "竞态克隆未改动 A 的新配置",
  afterRaceA.ok && afterRaceA.value.remoteUrl === sourceR1,
  afterRaceA.ok ? afterRaceA.value.remoteUrl : afterRaceA.error,
);
await invokeMain("git_disconnect_remote");
await invokeMain("workspace_switch", { workspaceId: idB });
await invokeMain("git_disconnect_remote");
await invokeMain("workspace_switch", { workspaceId: idA });

// ------------------------------------------------- F03：永久删除预览与目录身份
const workspaceC = path.join(temp, "gamma");
fs.mkdirSync(path.join(workspaceC, "Inbox"), { recursive: true });
fs.writeFileSync(path.join(workspaceC, "Inbox", "c.md"), "# C\n", "utf8");
const addC = await invokeMain("workspace_add_root", { path: workspaceC });
record("注册临时工作区 C", addC.ok === true, addC.ok ? addC.value : addC.error);
const listC = await invokeMain("workspace_list");
const idC = listC.ok ? findByRoot(listC.value, workspaceC)?.id : null;
const previewC = idC ? await invokeMain("workspace_delete_preview", { workspaceId: idC }) : null;
record("首次预览可删除", previewC?.ok === true && previewC.value.canDelete === true, previewC);
// 预览前移开原目录并放入替代目录。
const displacedC = path.join(temp, "gamma-displaced");
fs.renameSync(workspaceC, displacedC);
fs.mkdirSync(workspaceC, { recursive: true });
fs.writeFileSync(path.join(workspaceC, "fake.md"), "# Fake\n", "utf8");
const previewC2 = idC ? await invokeMain("workspace_delete_preview", { workspaceId: idC }) : null;
record(
  "预览前目录被替换时拒绝签发可删除令牌",
  previewC2?.ok === true && previewC2.value.canDelete === false,
  previewC2,
);
const deleteC = idC
  ? await invokeMain("workspace_delete_permanently", {
      workspaceId: idC,
      expectedRoot: previewC2?.value?.root ?? workspaceC,
      expectedToken: previewC2?.value?.deleteToken ?? "",
      confirm: true,
    })
  : null;
record("拒绝删除被替换的目录", deleteC?.ok === false, deleteC);
record(
  "被拒绝时替代目录与原目录文件全部保留",
  fs.existsSync(path.join(workspaceC, "fake.md")) &&
    fs.existsSync(path.join(displacedC, "Inbox", "c.md")),
);
if (idC) await invokeMain("workspace_remove", { workspaceId: idC });

// 等量重命名也必须让旧令牌失效。
const addCTwice = await invokeMain("workspace_add_root", { path: displacedC });
record("重新注册原目录用于重命名反例", addCTwice.ok === true);
const listC2 = await invokeMain("workspace_list");
const idC2 = listC2.ok ? findByRoot(listC2.value, displacedC)?.id : null;
const previewRename1 = idC2
  ? await invokeMain("workspace_delete_preview", { workspaceId: idC2 })
  : null;
fs.renameSync(path.join(displacedC, "Inbox", "c.md"), path.join(displacedC, "Inbox", "renamed.md"));
const previewRename2 = idC2
  ? await invokeMain("workspace_delete_preview", { workspaceId: idC2 })
  : null;
record(
  "等量重命名后删除令牌失效",
  previewRename1?.ok === true &&
    previewRename2?.ok === true &&
    previewRename1.value.entryCount === previewRename2.value.entryCount &&
    previewRename1.value.totalBytes === previewRename2.value.totalBytes &&
    previewRename1.value.deleteToken !== previewRename2.value.deleteToken,
  { first: previewRename1?.value, second: previewRename2?.value },
);
const deleteRename = idC2
  ? await invokeMain("workspace_delete_permanently", {
      workspaceId: idC2,
      expectedRoot: previewRename1.value.root,
      expectedToken: previewRename1.value.deleteToken,
      confirm: true,
    })
  : null;
record("旧令牌不能删除重命名后的文件", deleteRename?.ok === false);
record("重命名后的文件仍保留", fs.existsSync(path.join(displacedC, "Inbox", "renamed.md")));
if (idC2) await invokeMain("workspace_remove", { workspaceId: idC2 });

// ------------------------------------------------- F04：从设置页注册工作区的会话隔离
await page.evaluate(() => {
  location.hash = "#/settings";
});
await page.getByRole("heading", { name: "设置" }).waitFor();
await invokeMain("workspace_switch", { workspaceId: idA });
const noteForSession = await invokeMain("note_create", {
  parentRelativePath: null,
  title: "会话隔离",
  content: "# 会话隔离\n\nA 库内容\n",
  workspaceId: idA,
});
record(
  "在 A 库创建笔记",
  noteForSession.ok === true,
  noteForSession.ok ? noteForSession.value : noteForSession.error,
);
await page.evaluate(() => {
  location.hash = "#/";
});
await page.waitForSelector(".app-shell");
await waitFor(async () => (await page.locator(".note-item").count()) > 0, {
  label: "笔记列表",
});
const sessionItem = page.locator(".note-item", { hasText: "会话隔离" });
if (await sessionItem.count()) {
  await sessionItem.first().click();
  await waitFor(async () => (await page.locator(".status-path").count()) > 0, {
    label: "会话打开",
  });
}
const beforeSwitch = fs.readFileSync(path.join(workspaceA, "Inbox", "会话隔离.md"), "utf8");
const addWorkspaceViaUi = await invokeMain("workspace_add_root", { path: workspaceB });
record("注册另一个工作区会切换当前库", addWorkspaceViaUi.ok === true);
const afterSwitch = fs.readFileSync(path.join(workspaceA, "Inbox", "会话隔离.md"), "utf8");
record("切换后原工作区磁盘内容未被串改", beforeSwitch === afterSwitch, {
  beforeSwitch,
  afterSwitch,
});
const statusAfter = await invokeMain("workspace_get_status");
record(
  "切换后当前工作区为新注册的库",
  statusAfter.ok && statusAfter.value.id === idB,
  statusAfter.ok ? statusAfter.value.id : statusAfter.error,
);

// ------------------------- F06：设置页/同步页收到请求时实际呈现目标文档
async function navigateTo(route, heading) {
  await page.evaluate((value) => {
    location.hash = value;
  }, route);
  await page.getByRole("heading", { name: heading }).waitFor();
}

async function spawnOpen(paths) {
  const child = spawn(APP_EXE, paths, { detached: true, stdio: "ignore" });
  child.unref();
}

const queueFileA = path.join(workspaceA, "Inbox", "队列.md");
const queueFileB = path.join(workspaceB, "Inbox", "队列.md");
fs.writeFileSync(queueFileA, "# 队列\n\n批量打开第一个\n", "utf8");
fs.writeFileSync(queueFileB, "# 队列\n\n批量打开第二个\n", "utf8");
const exeExists = fs.existsSync(APP_EXE);
record("可执行文件存在（用于模拟 Explorer 启动）", exeExists, APP_EXE);
if (exeExists) {
  await navigateTo("#/settings", "设置");
  spawnOpen([queueFileA, queueFileB]);
  const navigated = await waitFor(
    async () => {
      const hash = await page.evaluate(() => window.location.hash);
      return hash === "#/" || hash.startsWith("#/?");
    },
    { label: "设置页自动切回笔记页", timeout: 20000 },
  );
  record("设置页收到打开请求后自动呈现笔记页", navigated);
  const tabReady = await waitFor(
    async () => (await page.locator(".doc-tab", { hasText: "队列" }).count()) >= 2,
    { label: "批量打开的文档标签", timeout: 20000 },
  );
  record("批量打开的每个文档都有可切回的界面会话", tabReady);

  const tabA = page.locator('.doc-tab[title*="alpha"]', { hasText: "队列" }).first();
  const tabB = page.locator('.doc-tab[title*="beta"]', { hasText: "队列" }).first();
  const editorText = async () => page.locator(".cm-content").first().innerText();
  const activate = async (tab, workspaceId, expectedText) => {
    await tab.click();
    await waitFor(
      async () => {
        if ((await page.locator(".status-path").count()) === 0) return false;
        const path = await page.locator(".status-path").first().innerText();
        if (!path.includes("Inbox/队列.md")) return false;
        const status = await invokeMain("workspace_get_status");
        return status.ok && status.value.id === workspaceId;
      },
      { label: "文档标签激活", timeout: 20000 },
    );
    // 切换工作区与编辑器重挂载是异步的：等正文实际呈现后再断言。
    await waitFor(async () => (await editorText()).includes(expectedText), {
      label: "编辑器呈现目标文档正文",
      timeout: 20000,
    });
  };

  await activate(tabA, idA, "批量打开第一个");
  const statusA = await invokeMain("workspace_get_status");
  record(
    "批量打开后可从界面切回第一个文档（A 库）",
    statusA.ok && statusA.value.id === idA && (await editorText()).includes("批量打开第一个"),
  );
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("（A 未保存）");

  await activate(tabB, idB, "批量打开第二个");
  const statusB = await invokeMain("workspace_get_status");
  record(
    "批量打开后可从界面切回第二个文档（B 库）",
    statusB.ok &&
      statusB.value.id === idB &&
      (await editorText()).includes("批量打开第二个") &&
      !(await editorText()).includes("A 未保存"),
  );
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("（B 未保存）");

  // 切回 A：必须恢复 A 的编辑状态，而不是显示 B 的缓冲区。
  await activate(tabA, idA, "A 未保存");
  record(
    "切回第一个文档时恢复其编辑状态",
    (await editorText()).includes("A 未保存") && !(await editorText()).includes("B 未保存"),
  );
  await page.keyboard.press("Control+s");
  await waitFor(() => fs.readFileSync(queueFileA, "utf8").includes("A 未保存"), {
    label: "A 文档写回 A 库",
  });
  await activate(tabB, idB, "B 未保存");
  await page.keyboard.press("Control+s");
  await waitFor(() => fs.readFileSync(queueFileB, "utf8").includes("B 未保存"), {
    label: "B 文档写回 B 库",
  });
  const aDisk = fs.readFileSync(queueFileA, "utf8");
  const bDisk = fs.readFileSync(queueFileB, "utf8");
  record(
    "跨工作区同名文件的缓冲区与实际写入目标一致",
    aDisk.includes("A 未保存") &&
      !aDisk.includes("B 未保存") &&
      bDisk.includes("B 未保存") &&
      !bDisk.includes("A 未保存"),
    { aDisk, bDisk },
  );

  const syncFile = path.join(workspaceA, "Inbox", "同步 打开.md");
  fs.writeFileSync(syncFile, "# 同步打开\n\n来自同步页\n", "utf8");
  await navigateTo("#/sync", "云同步");
  spawnOpen([syncFile]);
  const syncActivated = await waitFor(
    async () => {
      const hash = await page.evaluate(() => window.location.hash);
      if (hash !== "#/" && !hash.startsWith("#/?")) return false;
      if ((await page.locator(".status-path").count()) === 0) return false;
      return (await page.locator(".status-path").first().innerText()).includes("同步 打开");
    },
    { label: "同步页自动激活文档", timeout: 20000 },
  );
  record("同步页收到打开请求后实际呈现目标文档", syncActivated);
}

// ------------------------- F08：Wiki 范围、私有数据边界与恢复守卫
fs.mkdirSync(path.join(workspaceB, ".quicknote"), { recursive: true });
fs.writeFileSync(path.join(workspaceB, ".quicknote", "private.json"), '{"token":"secret"}', "utf8");
fs.mkdirSync(path.join(workspaceB, "Inbox", ".quicknote"), { recursive: true });
fs.writeFileSync(
  path.join(workspaceB, "Inbox", ".quicknote", "private.json"),
  '{"token":"secret"}',
  "utf8",
);
fs.mkdirSync(path.join(workspaceB, ".quicknote-wiki", "pages"), { recursive: true });
fs.writeFileSync(
  path.join(workspaceB, ".quicknote-wiki", "manifest.json"),
  '{"title":"已发布 Wiki"}',
  "utf8",
);
fs.writeFileSync(
  path.join(workspaceB, ".quicknote-wiki", "pages", "home.md"),
  "# Wiki 首页\n\n已发布内容\n",
  "utf8",
);
fs.writeFileSync(path.join(workspaceB, ".env"), "TOKEN_SHOULD_NOT_BACKUP=1\n", "utf8");
// F09：普通用户文件 `git/history.bundle` 必须作为普通载荷往返，不能误认成内部 Git 历史。
fs.mkdirSync(path.join(workspaceB, "git"), { recursive: true });
fs.writeFileSync(path.join(workspaceB, "git", "history.bundle"), "plain user bundle data", "utf8");

const backupPath = path.join(temp, "backup.zip");
const backup = await invokeMain("backup_create", {
  workspaceId: idB,
  outputPath: backupPath,
  includeGit: false,
});
record("创建备份", backup.ok === true, backup.ok ? backup.value : backup.error);
if (backup.ok) {
  const entries = await invokeMain("backup_inspect", { path: backupPath });
  record("备份清单可读", entries.ok === true, entries.ok ? entries.value : entries.error);
  const archiveText = fs.readFileSync(backupPath, "latin1");
  record(
    "嵌套私有路径不进入备份",
    !archiveText.includes("private.json"),
    "归档中不应出现 private.json",
  );
  record(
    "已发布 Wiki 与共享身份进入备份",
    archiveText.includes(".quicknote-wiki/manifest.json") &&
      archiveText.includes(".quicknote-wiki/pages/home.md") &&
      archiveText.includes(".quicknote/workspace.json"),
  );
  record("凭据文件不进入普通文件载荷", !archiveText.includes(".env"));
}

const insideWorkspaceTarget = path.join(workspaceB, "restore-here");
fs.mkdirSync(insideWorkspaceTarget, { recursive: true });
const insideWorkspace = await invokeMain("backup_restore", {
  path: backupPath,
  targetParent: insideWorkspaceTarget,
  directoryName: "notes",
});
record(
  "恢复到现有工作区内部被拒绝",
  insideWorkspace.ok === false,
  insideWorkspace.ok ? insideWorkspace.value : insideWorkspace.error,
);

const restoreParent = path.join(temp, "restored");
fs.mkdirSync(restoreParent, { recursive: true });
const restored = await invokeMain("backup_restore", {
  path: backupPath,
  targetParent: restoreParent,
  directoryName: "notes",
});
record("恢复到库外目录成功", restored.ok === true, restored.ok ? restored.value : restored.error);
if (restored.ok) {
  const restoredRoot = path.join(restoreParent, "notes");
  record(
    "恢复后的 Wiki 内容完整",
    fs.existsSync(path.join(restoredRoot, ".quicknote-wiki", "pages", "home.md")) &&
      fs.readFileSync(path.join(restoredRoot, ".quicknote-wiki", "pages", "home.md"), "utf8") ===
        "# Wiki 首页\n\n已发布内容\n",
  );
  record(
    "恢复目录不含凭据文件",
    !fs.existsSync(path.join(restoredRoot, ".env")) &&
      !fs.existsSync(path.join(restoredRoot, ".quicknote", "private.json")),
  );
  record(
    "普通文件 git/history.bundle 被完整恢复",
    fs.existsSync(path.join(restoredRoot, "git", "history.bundle")) &&
      fs.readFileSync(path.join(restoredRoot, "git", "history.bundle"), "utf8") ===
        "plain user bundle data",
  );
}

// ------------------------- F09：恢复确认界面（受控文件对话框替身）
// Tauri 的 invoke 是只读属性，无法在页面内覆写；调试版命令读取以下环境变量
// 作为文件对话框替身，发布版忽略它们。
const dialogArchive = process.env.QUICKNOTE_TEST_PICK_ARCHIVE;
const dialogTarget = process.env.QUICKNOTE_TEST_PICK_TARGET;
const dialogReady = Boolean(dialogArchive && dialogTarget);
record("受控文件对话框替身已配置", dialogReady, { dialogArchive, dialogTarget });
if (dialogReady) {
  fs.mkdirSync(path.dirname(dialogArchive), { recursive: true });
  fs.copyFileSync(backupPath, dialogArchive);
  fs.rmSync(dialogTarget, { recursive: true, force: true });
  fs.mkdirSync(dialogTarget, { recursive: true });
  await navigateTo("#/workspaces?tab=backup", "工作区与数据");
  await page.getByRole("button", { name: /从备份恢复/ }).click();
  const confirmVisible = await waitFor(
    async () => (await page.locator(".confirm-box").count()) > 0,
    { label: "恢复确认面板" },
  );
  record("恢复前展示清单与目标确认面板", confirmVisible);
  if (confirmVisible) {
    const confirmText = await page.locator(".confirm-box").innerText();
    record(
      "确认面板展示清单条目、Git 状态与未选择的目标",
      confirmText.includes("清单条目") &&
        confirmText.includes("Git 历史") &&
        confirmText.includes("恢复位置") &&
        confirmText.includes("尚未选择"),
      confirmText,
    );
    await page.locator(".confirm-box").getByRole("button", { name: "取消" }).click();
    const cancelled = await waitFor(
      async () => (await page.locator(".confirm-box").count()) === 0,
      { label: "取消恢复面板" },
    );
    record(
      "取消恢复不写入任何目录",
      cancelled && fs.readdirSync(dialogTarget).length === 0,
      fs.readdirSync(dialogTarget),
    );

    await page.getByRole("button", { name: /从备份恢复/ }).click();
    await waitFor(async () => (await page.locator(".confirm-box").count()) > 0, {
      label: "再次打开恢复确认",
    });
    await page
      .locator(".confirm-box")
      .getByRole("button", { name: /选择恢复位置/ })
      .click();
    const targetShown = await waitFor(
      async () => (await page.locator(".confirm-box").innerText()).includes(dialogTarget),
      { label: "显示恢复目标" },
    );
    record("选择恢复目标后确认面板显示实际路径", targetShown);
    await page.locator(".confirm-box").getByRole("button", { name: "确认恢复" }).click();
    const uiRestored = await waitFor(
      () => fs.readdirSync(dialogTarget).some((name) => name.startsWith("quicknote-")),
      { label: "确认后执行恢复", timeout: 30000 },
    );
    record("确认恢复后写入新目录", uiRestored, fs.readdirSync(dialogTarget));
  }
}

// ---------------- F01：默认入口与显式入口共享同一身份校验
await invokeMain("workspace_switch", { workspaceId: idB });
const displacedB = path.join(temp, "beta-displaced");
fs.renameSync(workspaceB, displacedB);
fs.mkdirSync(workspaceB, { recursive: true });
fs.writeFileSync(path.join(workspaceB, "fake.md"), "# Fake\n", "utf8");
const defaultList = await invokeMain("note_list", {});
record("当前工作区被替换后默认入口拒绝写入", defaultList.ok === false, defaultList.error);
const explicitList = await invokeMain("note_list", { workspaceId: idB });
record("显式入口同样拒绝被替换的目录", explicitList.ok === false, explicitList.error);
const gitStatusReplaced = await invokeMain("git_get_status");
record("Git 入口同样拒绝被替换的目录", gitStatusReplaced.ok === false, gitStatusReplaced.error);
const syncPreviewReplaced = await invokeMain("sync_preview");
record("同步入口同样拒绝被替换的目录", syncPreviewReplaced.ok === false, syncPreviewReplaced.error);
record("被拒绝时替代目录文件仍保留", fs.existsSync(path.join(workspaceB, "fake.md")));
// 恢复原目录后默认与显式入口都应恢复可用。
fs.rmSync(workspaceB, { recursive: true, force: true });
fs.renameSync(displacedB, workspaceB);
const restoredExplicit = await invokeMain("note_list", { workspaceId: idB });
record("恢复原目录后显式入口恢复可用", restoredExplicit.ok === true, restoredExplicit.error);
const restoredDefault = await invokeMain("note_list", {});
record("恢复原目录后默认入口恢复可用", restoredDefault.ok === true, restoredDefault.error);

// ---------------- F04：重定位到同 lineage 同 revision 副本后，旧根迟到保存必须被拒绝
const epsilon = path.join(temp, "epsilon");
fs.mkdirSync(path.join(epsilon, "Inbox"), { recursive: true });
fs.writeFileSync(path.join(epsilon, "Inbox", "迟到保存.md"), "# 迟到保存\n\n原内容\n", "utf8");
const addE = await invokeMain("workspace_add_root", { path: epsilon });
record("注册重定位测试工作区", addE.ok === true, addE.ok ? addE.value.id : addE.error);
const listE = await invokeMain("workspace_list");
const idE = listE.ok ? findByRoot(listE.value, epsilon)?.id : null;
const readE = idE
  ? await invokeMain("note_read", { relativePath: "Inbox/迟到保存.md", workspaceId: idE })
  : null;
const assetBefore = idE
  ? await invokeMain("asset_import_file", {
      path: path.join(externalDir, "images", "plain.png"),
      workspaceId: idE,
      expectedWorkspaceRoot: epsilon,
    })
  : null;
record("重定位前可向原根写入附件", assetBefore?.ok === true, assetBefore?.error);
const epsilonCopy = path.join(temp, "epsilon-copy");
fs.cpSync(epsilon, epsilonCopy, { recursive: true });
const relocateE = idE
  ? await invokeMain("workspace_relocate", { workspaceId: idE, path: epsilonCopy })
  : null;
record(
  "工作区重定位到同 lineage 副本",
  relocateE?.ok === true && readE?.ok === true,
  relocateE?.ok ? relocateE.value : relocateE?.error,
);
const countAssets = (root) => {
  const dir = path.join(root, "assets", "images");
  return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
};
const assetsAfterRelocate = countAssets(epsilonCopy);
const lateAsset = idE
  ? await invokeMain("asset_import_file", {
      path: path.join(externalDir, "images", "plain.png"),
      workspaceId: idE,
      expectedWorkspaceRoot: epsilon,
    })
  : null;
record("旧快记窗口的迟到附件写入被 Rust 入口拒绝", lateAsset?.ok === false, lateAsset?.error);
record("拒绝后新根没有新增附件", countAssets(epsilonCopy) === assetsAfterRelocate, {
  before: assetsAfterRelocate,
  after: countAssets(epsilonCopy),
});
const lateWrite = idE
  ? await invokeMain("note_write", {
      relativePath: "Inbox/迟到保存.md",
      content: "# 迟到保存\n\n迟到的旧窗口内容\n",
      expectedRevision: readE.value.revision,
      workspaceId: idE,
      expectedWorkspaceRoot: epsilon,
    })
  : null;
record("旧根迟到保存被 Rust 写入入口拒绝", lateWrite?.ok === false, lateWrite?.error);
record(
  "拒绝后新根文件保持原内容",
  fs.readFileSync(path.join(epsilonCopy, "Inbox", "迟到保存.md"), "utf8").includes("原内容") &&
    !fs
      .readFileSync(path.join(epsilonCopy, "Inbox", "迟到保存.md"), "utf8")
      .includes("迟到的旧窗口内容"),
);
if (idE) await invokeMain("workspace_remove", { workspaceId: idE });

// ---------------- F01：解除 A 注册、移走 A、原路径登记 B 后不得读到 A 的状态
await invokeMain("workspace_switch", { workspaceId: idA });
const identityNote = await invokeMain("note_create", {
  parentRelativePath: null,
  title: "身份隔离",
  content: "# 身份隔离\n\nA 库内容\n",
  workspaceId: idA,
});
const identityDraft = await invokeMain("recovery_put", {
  relativePath: "Inbox/身份隔离.md",
  content: "# 身份隔离\n\nA 的未保存草稿\n",
  baseRevision: identityNote.ok ? identityNote.value.revision : "0".repeat(64),
  workspaceId: idA,
});
const identityTrash = await invokeMain("note_trash", {
  relativePath: "Inbox/会话隔离.md",
  workspaceId: idA,
});
record("A 库写入草稿与回收站状态", identityDraft.ok === true && identityTrash.ok === true, {
  draft: identityDraft.error,
  trash: identityTrash.error,
});
await invokeMain("workspace_remove", { workspaceId: idA });
const alphaAway = path.join(temp, "alpha-away");
fs.renameSync(workspaceA, alphaAway);
fs.mkdirSync(path.join(workspaceA, "Inbox"), { recursive: true });
fs.writeFileSync(path.join(workspaceA, "Inbox", "B 独立笔记.md"), "# B\n\n独立内容\n", "utf8");
const addNewB = await invokeMain("workspace_add_root", { path: workspaceA });
const listNewB = await invokeMain("workspace_list");
const idNewB = listNewB.ok ? findByRoot(listNewB.value, workspaceA)?.id : null;
record("原路径登记独立的新工作区", addNewB.ok === true && Boolean(idNewB) && idNewB !== idA, {
  idA,
  idNewB,
});
const newTrash = idNewB ? await invokeMain("trash_list", { workspaceId: idNewB }) : null;
const newRecovery = idNewB ? await invokeMain("recovery_list", { workspaceId: idNewB }) : null;
const newNotes = idNewB ? await invokeMain("note_list", { workspaceId: idNewB }) : null;
record(
  "新工作区读不到 A 的回收站",
  newTrash?.ok === true && newTrash.value.length === 0,
  newTrash?.value,
);
record(
  "新工作区读不到 A 的恢复草稿",
  newRecovery?.ok === true && newRecovery.value.length === 0,
  newRecovery?.value,
);
record(
  "新工作区只看到自己的笔记",
  newNotes?.ok === true &&
    newNotes.value.some((note) => note.relativePath === "Inbox/B 独立笔记.md") &&
    !newNotes.value.some((note) => note.relativePath === "Inbox/身份隔离.md"),
  newNotes?.ok ? newNotes.value.map((note) => note.relativePath) : newNotes?.error,
);
const newBinding = await invokeMain("cloud_get_binding");
record("新工作区没有继承 A 的云端绑定", newBinding.ok === true && newBinding.value == null);
record(
  "A 的草稿与回收站数据仍保留在磁盘",
  fs.existsSync(alphaAway) && fs.existsSync(path.join(alphaAway, "Inbox", "身份隔离.md")),
);

const passed = results.filter((result) => result.ok).length;
console.log(`\nG1 返工 E2E 结果：${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);

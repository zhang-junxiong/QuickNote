import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const results = [];

function record(name, ok, details) {
  results.push({ name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`, details ?? "");
}

const browser = await chromium.connectOverCDP(CDP_URL);
const page = browser
  .contexts()[0]
  .pages()
  .find((candidate) => candidate.url().includes("localhost:1420"));
if (!page) throw new Error("未找到 QuickNote 页面（http://localhost:1420）");
page.setDefaultTimeout(30000);

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m2-e2e-"));
fs.mkdirSync(path.join(workspaceDir, "工作"), { recursive: true });
fs.writeFileSync(
  path.join(workspaceDir, "工作", "周报.md"),
  "# 周报\n\n这里是中文全文搜索测试内容。\n",
  "utf8",
);
fs.writeFileSync(path.join(workspaceDir, "已有笔记.md"), "# 已有笔记\n\n初始内容\n", "utf8");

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

function readWorkspace(relativePath) {
  return fs.readFileSync(path.join(workspaceDir, relativePath), "utf8");
}

async function waitForEditorText(text, timeout = 10000) {
  await page.waitForFunction(
    (expected) => {
      const content = document.querySelector(".cm-content");
      return content instanceof HTMLElement && content.innerText.includes(expected);
    },
    text,
    { timeout },
  );
}

// 1. 工作区只读预览：空目录 / 非空目录
const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m2-empty-"));
const emptyInspection = await invoke("workspace_inspect_root", { path: emptyDir });
record(
  "空目录只读预览",
  emptyInspection.ok === true && emptyInspection.value.isEmpty === true,
  emptyInspection.ok ? emptyInspection.value : emptyInspection.error,
);

const inspection = await invoke("workspace_inspect_root", { path: workspaceDir });
record(
  "非空目录扫描与预览",
  inspection.ok === true &&
    inspection.value.markdownCount === 2 &&
    inspection.value.dirCount === 1 &&
    inspection.value.isEmpty === false,
  inspection.ok
    ? {
        name: inspection.value.name,
        markdownCount: inspection.value.markdownCount,
        dirCount: inspection.value.dirCount,
        sample: inspection.value.sampleEntries.map((entry) => entry.relativePath),
      }
    : inspection.error,
);

// 2. 设置工作区并刷新页面
const setRoot = await invoke("workspace_set_root", { path: workspaceDir });
record(
  "workspace_set_root",
  setRoot.ok === true && setRoot.value.configured === true,
  setRoot.ok ? setRoot.value : setRoot.error,
);
await page.evaluate(() => {
  location.hash = "#/";
});
await page.reload();
await page.waitForSelector(".app-shell");
await page.waitForSelector(".note-item");
record("工作区加载后展示笔记", true);

// 3. 中文全文搜索与结果高亮
await page.getByPlaceholder("搜索标题与正文…").fill("中文全文");
await page.waitForSelector(".note-snippet");
const snippetText = await page.locator(".note-snippet").first().innerText();
const marked = await page.locator(".note-snippet mark").count();
record("中文全文搜索结果与高亮", snippetText.includes("中文全文") && marked > 0, {
  snippetText,
  marked,
});
await page.locator(".note-item").first().click();
await waitForEditorText("中文全文搜索测试内容");
record("点击搜索结果打开笔记", true);
await page.screenshot({ path: ".screenshots/m2-search.png" });
await page.locator(".search-clear").click();

// 4. 新建笔记 + 自动保存
await page.locator('button[title="新建 Markdown 笔记"]').click();
await page.locator(".dialog input").fill("E2E 自动保存");
await page.getByRole("button", { name: "创建", exact: true }).click();
await waitForEditorText("# E2E 自动保存");
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.keyboard.insertText("自动保存测试内容");
await page.waitForTimeout(1300);
const autosaved = readWorkspace("Inbox/E2E 自动保存.md");
const saveBadge = await page.locator(".save-badge").innerText();
record(
  "新建并自动保存到 Markdown 文件",
  autosaved.includes("自动保存测试内容") && saveBadge.includes("已保存"),
  { relativePath: "Inbox/E2E 自动保存.md", saveBadge },
);
await page.screenshot({ path: ".screenshots/m2-main.png" });

// 5. 外部修改冲突：不得覆盖磁盘内容
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", "E2E 自动保存.md"),
  "# 外部修改\n\n外部内容\n",
  "utf8",
);
await page.locator(".cm-content").click();
await page.keyboard.press("Control+End");
await page.keyboard.insertText("本地冲突内容");
await page.waitForSelector(".banner.danger");
const conflictBanner = await page.locator(".banner.danger").first().innerText();
const diskAfterConflict = readWorkspace("Inbox/E2E 自动保存.md");
record(
  "外部修改触发冲突且不覆盖磁盘",
  conflictBanner.includes("其他程序修改") && diskAfterConflict.includes("外部内容"),
  { conflictBanner, diskAfterConflict },
);
await page.screenshot({ path: ".screenshots/m2-conflict.png" });

const draft = await invoke("recovery_get", { relativePath: "Inbox/E2E 自动保存.md" });
record(
  "冲突时保留恢复草稿",
  draft.ok === true && draft.value !== null && draft.value.content.includes("本地冲突内容"),
  draft.ok ? { savedAt: draft.value?.savedAt } : draft.error,
);

await page.getByRole("button", { name: "载入磁盘版本" }).click();
await waitForEditorText("外部内容");
record("载入磁盘版本后冲突解除", (await page.locator(".banner.danger").count()) === 0);

// 6. 笔记 CRUD：创建、写入、重命名、移动、回收站、恢复
const created = await invoke("note_create", {
  parentRelativePath: null,
  title: "IPC 笔记",
  content: "",
});
record(
  "note_create 默认写入 Inbox",
  created.ok === true && created.value.relativePath === "Inbox/IPC 笔记.md",
  created.ok ? created.value.relativePath : created.error,
);

const written = await invoke("note_write", {
  relativePath: created.value.relativePath,
  content: "# IPC 笔记\n\n写入内容\n",
  expectedRevision: created.value.revision,
  expectedWorkspaceRoot: workspaceDir,
});
record("note_write 原子保存", written.ok === true && written.value.content.includes("写入内容"));

const staleWrite = await invoke("note_write", {
  relativePath: created.value.relativePath,
  content: "旧 revision 覆盖尝试",
  expectedRevision: created.value.revision,
  expectedWorkspaceRoot: workspaceDir,
});
record(
  "旧 revision 写入被拒绝",
  staleWrite.ok === false && staleWrite.error?.code === "EXTERNAL_MODIFICATION_CONFLICT",
  staleWrite.error,
);

const renamed = await invoke("note_rename", {
  relativePath: created.value.relativePath,
  newName: "IPC 重命名",
});
record(
  "note_rename",
  renamed.ok === true && renamed.value.relativePath === "Inbox/IPC 重命名.md",
  renamed.ok ? renamed.value.relativePath : renamed.error,
);

const moved = await invoke("note_move", {
  relativePath: renamed.value.relativePath,
  newParentRelativePath: "工作",
});
record(
  "note_move",
  moved.ok === true && moved.value.relativePath === "工作/IPC 重命名.md",
  moved.ok ? moved.value.relativePath : moved.error,
);

// 7. 1MB 文档通过 IPC 读写
const bigContent = "中文段落与 ASCII text。\n".repeat(60000);
const bigCreated = await invoke("note_create", {
  parentRelativePath: null,
  title: "大文件",
  content: "",
});
const bigWrite = await invoke("note_write", {
  relativePath: bigCreated.value.relativePath,
  content: bigContent,
  expectedRevision: bigCreated.value.revision,
  expectedWorkspaceRoot: workspaceDir,
});
const bigRead = await invoke("note_read", {
  relativePath: bigCreated.value.relativePath,
});
record(
  "1MB Markdown 文档 IPC 读写",
  bigWrite.ok === true &&
    bigRead.ok === true &&
    bigRead.value.content.length === bigContent.length &&
    Buffer.byteLength(bigContent, "utf8") > 1024 * 1024,
  {
    characters: bigContent.length,
    bytes: Buffer.byteLength(bigContent, "utf8"),
    revision: bigRead.ok ? bigRead.value.revision : null,
  },
);

// 8. 回收站 UI：删除后恢复
const trashTarget = await invoke("note_create", {
  parentRelativePath: null,
  title: "回收站测试",
  content: "# 回收站测试\n",
});
await invoke("note_trash", { relativePath: trashTarget.value.relativePath });
await page.locator(".sidebar-nav").getByRole("button", { name: "更多", exact: true }).click();
await page.getByRole("menuitem", { name: /^回收站/ }).click();
await page.waitForSelector(".trash-item");
const trashText = await page.locator(".trash-item").first().innerText();
await page.locator(".trash-item .btn").first().click();
await page.waitForTimeout(800);
record(
  "回收站列表与恢复",
  trashText.includes("回收站测试") &&
    fs.existsSync(path.join(workspaceDir, "Inbox", "回收站测试.md")),
  { trashText },
);

// 9. 搜索索引重建
const rebuilt = await invoke("search_rebuild_index", {});
record(
  "搜索索引重建",
  rebuilt.ok === true && rebuilt.value >= 5,
  rebuilt.ok ? { indexedNotes: rebuilt.value } : rebuilt.error,
);

// 10. 中文路径与长路径
const longParent = Array.from(
  { length: 4 },
  (_, index) => `长路径目录${index}${"甲".repeat(40)}`,
).join("/");
fs.mkdirSync(path.join(workspaceDir, longParent), { recursive: true });
const longCreated = await invoke("note_create", {
  parentRelativePath: longParent,
  title: "长路径笔记",
  content: "",
});
record(
  "中文长路径新建笔记",
  longCreated.ok === true && longCreated.value.relativePath.startsWith(longParent),
  longCreated.ok
    ? {
        length: longCreated.value.relativePath.length,
        relativePath: longCreated.value.relativePath.slice(0, 80) + "…",
      }
    : longCreated.error,
);

await page.locator(".sidebar-nav button", { hasText: "全部笔记" }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: ".screenshots/m2-notes.png" });

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
await browser.close();
if (failed.length > 0) process.exit(1);

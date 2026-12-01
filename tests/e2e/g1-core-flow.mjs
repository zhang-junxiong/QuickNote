import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "localhost:1420";
const results = [];

function record(name, ok, details) {
  results.push({ name, ok });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}`,
    details === undefined ? "" : JSON.stringify(details),
  );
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
let page = mainPage();
if (!page) throw new Error(`未找到 QuickNote 主页面（${PAGE_MATCH}）`);
page.setDefaultTimeout(30000);

const invoke = (command, args = {}) =>
  page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },
    { command, args },
  );

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g1-e2e-"));
const workspaceA = path.join(temp, "alpha");
const workspaceB = path.join(temp, "beta");
const externalDir = path.join(temp, "external");
fs.mkdirSync(workspaceA, { recursive: true });
fs.mkdirSync(workspaceB, { recursive: true });
fs.mkdirSync(externalDir, { recursive: true });

// 1. 注册两个工作区
const setA = await invoke("workspace_set_root", { path: workspaceA });
record("注册工作区 A", setA.ok === true, setA.ok ? setA.value.root : setA.error);
const listAfterA = await invoke("workspace_list");
const findByRoot = (list, root) =>
  (list ?? []).find(
    (item) =>
      item.root.replace(/[\\/]+$/, "").toLowerCase() === root.replace(/[\\/]+$/, "").toLowerCase(),
  );
const idA = listAfterA.ok ? findByRoot(listAfterA.value, workspaceA)?.id : null;
record(
  "工作区注册表返回本机 UUID 与共享身份",
  listAfterA.ok &&
    typeof idA === "string" &&
    idA.length > 10 &&
    listAfterA.value.find((item) => item.id === idA)?.lineageId,
  listAfterA.ok ? listAfterA.value : listAfterA.error,
);

const addB = await invoke("workspace_add_root", { path: workspaceB });
record("注册并切换到工作区 B", addB.ok === true, addB.ok ? addB.value.root : addB.error);
const listBoth = await invoke("workspace_list");
const idB = listBoth.ok ? findByRoot(listBoth.value, workspaceB)?.id : null;
record(
  "注册表包含两个工作区且 UUID 独立",
  listBoth.ok &&
    listBoth.value.some((item) => item.id === idA) &&
    listBoth.value.some((item) => item.id === idB) &&
    idA !== idB,
  listBoth.ok ? listBoth.value.map((item) => ({ name: item.name, id: item.id })) : listBoth.error,
);

// 2. 两个工作区的同名笔记互不干扰
const noteA = await invoke("note_create", {
  parentRelativePath: null,
  title: "同名笔记",
  content: "# 同名笔记\n\nA 内容\n",
  workspaceId: idA,
});
const noteB = await invoke("note_create", {
  parentRelativePath: null,
  title: "同名笔记",
  content: "# 同名笔记\n\nB 内容\n",
  workspaceId: idB,
});
record(
  "两个工作区可创建同名笔记",
  noteA.ok && noteB.ok && noteA.value.relativePath === noteB.value.relativePath,
  {
    a: noteA.ok ? noteA.value.relativePath : noteA.error,
    b: noteB.ok ? noteB.value.relativePath : noteB.error,
  },
);
record(
  "同名笔记写入各自工作区磁盘",
  fs.existsSync(path.join(workspaceA, "Inbox", "同名笔记.md")) &&
    fs.existsSync(path.join(workspaceB, "Inbox", "同名笔记.md")),
);

// 3. 切换后异步保存仍写回原工作区
await invoke("workspace_switch", { workspaceId: idA });
const statusA = await invoke("workspace_get_status");
record(
  "切换到工作区 A 生效",
  statusA.ok && statusA.value.id === idA,
  statusA.ok ? statusA.value : statusA.error,
);

const staleWrite = await invoke("note_write", {
  relativePath: "Inbox/同名笔记.md",
  content: "# 同名笔记\n\nA 迟到保存\n",
  expectedRevision: noteA.value.revision,
  workspaceId: idA,
  expectedWorkspaceRoot: workspaceA,
});
record(
  "携带 workspaceId 的保存成功",
  staleWrite.ok === true,
  staleWrite.ok ? undefined : staleWrite.error,
);
record(
  "迟到保存只影响原工作区",
  fs.readFileSync(path.join(workspaceA, "Inbox", "同名笔记.md"), "utf8").includes("A 迟到保存") &&
    !fs.readFileSync(path.join(workspaceB, "Inbox", "同名笔记.md"), "utf8").includes("A 迟到保存"),
);

// 4. 未携带 workspaceId 的保存跟随当前工作区
const currentWrite = await invoke("note_write", {
  relativePath: "Inbox/同名笔记.md",
  content: "# 同名笔记\n\nA 当前工作区保存\n",
  expectedRevision: staleWrite.value.revision,
  expectedWorkspaceRoot: workspaceA,
});
record(
  "未指定工作区时写入当前工作区",
  currentWrite.ok === true &&
    fs
      .readFileSync(path.join(workspaceA, "Inbox", "同名笔记.md"), "utf8")
      .includes("A 当前工作区保存"),
  currentWrite.ok ? undefined : currentWrite.error,
);

// 5. 移除只解除注册，磁盘文件保留
const removed = await invoke("workspace_remove", { workspaceId: idB });
record(
  "移除工作区 B 只解除注册",
  removed.ok === true && fs.existsSync(path.join(workspaceB, "Inbox", "同名笔记.md")),
  removed.ok ? undefined : removed.error,
);
const listAfterRemove = await invoke("workspace_list");
record(
  "注册表移除后不再包含 B",
  listAfterRemove.ok && !listAfterRemove.value.some((item) => item.id === idB),
  listAfterRemove.ok ? listAfterRemove.value.length : listAfterRemove.error,
);

// 6. 永久删除需要预览与正确根路径
const reAddB = await invoke("workspace_add_root", { path: workspaceB });
const idB2 = reAddB.ok ? findByRoot((await invoke("workspace_list")).value, workspaceB)?.id : null;
const preview = await invoke("workspace_delete_preview", { workspaceId: idB2 });
record(
  "永久删除预览返回真实根目录与条目数",
  preview.ok && preview.value.canDelete === true && preview.value.markdownCount >= 1,
  preview.ok ? preview.value : preview.error,
);
const wrongRoot = await invoke("workspace_delete_permanently", {
  workspaceId: idB2,
  expectedRoot: "C:\\not-this-workspace",
  expectedToken: preview.value.deleteToken,
  confirm: true,
});
record(
  "根目录不一致时拒绝删除",
  wrongRoot.ok === false && fs.existsSync(workspaceB),
  wrongRoot.error,
);
const noConfirm = await invoke("workspace_delete_permanently", {
  workspaceId: idB2,
  expectedRoot: preview.value.root,
  expectedToken: preview.value.deleteToken,
  confirm: false,
});
record(
  "未二次确认时拒绝删除",
  noConfirm.ok === false && fs.existsSync(workspaceB),
  noConfirm.error,
);
const staleToken = await invoke("workspace_delete_permanently", {
  workspaceId: idB2,
  expectedRoot: preview.value.root,
  expectedToken: "stale-token",
  confirm: true,
});
record(
  "删除令牌不匹配时拒绝删除",
  staleToken.ok === false && fs.existsSync(workspaceB),
  staleToken.error,
);
const deleted = await invoke("workspace_delete_permanently", {
  workspaceId: idB2,
  expectedRoot: preview.value.root,
  expectedToken: preview.value.deleteToken,
  confirm: true,
});
record(
  "确认后永久删除工作区目录",
  deleted.ok === true && !fs.existsSync(workspaceB),
  deleted.ok ? undefined : deleted.error,
);

// 7. 工作区外文件：独立会话 + 显式导入
const externalFile = path.join(externalDir, "外部笔记.md");
fs.writeFileSync(externalFile, "# 外部笔记\n\n原始内容\n", "utf8");
const route = await invoke("workspace_resolve_file", { path: externalFile });
record(
  "工作区外文件路由为 external",
  route.ok && route.value.kind === "external",
  route.ok ? route.value : route.error,
);
const opened = await invoke("external_open", { path: externalFile });
record("外部文件以独立会话打开", opened.ok === true, opened.ok ? opened.value : opened.error);
const externalRead = await invoke("external_read", { id: opened.value.id });
record(
  "外部会话读取原文件内容",
  externalRead.ok && externalRead.value.content.includes("原始内容"),
  externalRead.ok ? externalRead.value.path : externalRead.error,
);
const externalWrite = await invoke("external_write", {
  id: opened.value.id,
  content: "# 外部笔记\n\n外部修改\n",
  expectedRevision: externalRead.value.revision,
});
record(
  "外部会话保存写回原文件",
  externalWrite.ok === true && fs.readFileSync(externalFile, "utf8").includes("外部修改"),
  externalWrite.ok ? undefined : externalWrite.error,
);
const notesBeforeImport = await invoke("note_list", { workspaceId: idA });
record(
  "未导入前外部文件不进入工作区列表",
  notesBeforeImport.ok &&
    !notesBeforeImport.value.some((note) => note.relativePath.includes("外部笔记")),
  notesBeforeImport.ok
    ? notesBeforeImport.value.map((note) => note.relativePath)
    : notesBeforeImport.error,
);
const importPreview = await invoke("external_import_preview", {
  id: opened.value.id,
  workspaceId: idA,
  parentRelativePath: null,
});
const imported = importPreview.ok
  ? await invoke("external_import", {
      id: opened.value.id,
      workspaceId: idA,
      parentRelativePath: null,
      previewToken: importPreview.value.previewToken,
    })
  : importPreview;
record(
  "显式导入外部文件到工作区",
  imported.ok === true && fs.existsSync(path.join(workspaceA, "Inbox", "外部笔记.md")),
  imported.ok ? imported.value.document.relativePath : imported.error,
);
record("导入后原件仍在原位置", fs.existsSync(externalFile));
await invoke("external_close_window", { id: opened.value.id });

// 7b. 外部文件不会被自动索引；只有显式导入后才出现在工作区列表
const notesAfterImport = await invoke("note_list", { workspaceId: idA });
record(
  "导入后列表只含工作区内相对路径",
  notesAfterImport.ok &&
    notesAfterImport.value.some((note) => note.relativePath === "Inbox/外部笔记.md") &&
    notesAfterImport.value.every(
      (note) => !note.relativePath.includes("..") && !note.relativePath.includes("external"),
    ),
  notesAfterImport.ok
    ? notesAfterImport.value.map((note) => note.relativePath)
    : notesAfterImport.error,
);

// 7c. 重定位：保留本机 UUID 与共享身份，拒绝指向其他知识库
const movedRoot = path.join(temp, "alpha-moved");
fs.mkdirSync(path.join(movedRoot, "Inbox"), { recursive: true });
fs.copyFileSync(
  path.join(workspaceA, "Inbox", "同名笔记.md"),
  path.join(movedRoot, "Inbox", "同名笔记.md"),
);
const listBeforeRelocate = await invoke("workspace_list");
const beforeRelocate = listBeforeRelocate.ok
  ? listBeforeRelocate.value.find((item) => item.id === idA)
  : null;
const relocated = await invoke("workspace_relocate", { workspaceId: idA, path: movedRoot });
record(
  "重定位后保留本机 UUID 与共享身份",
  relocated.ok &&
    relocated.value.id === idA &&
    beforeRelocate !== null &&
    beforeRelocate.lineageId !== null &&
    (await invoke("workspace_list")).value.find((item) => item.id === idA)?.lineageId ===
      beforeRelocate.lineageId,
  relocated.ok
    ? { root: relocated.value.root, lineage: relocated.value.lineageId }
    : relocated.error,
);
const foreignRoot = path.join(temp, "foreign");
fs.mkdirSync(path.join(foreignRoot, ".quicknote"), { recursive: true });
fs.writeFileSync(
  path.join(foreignRoot, ".quicknote", "workspace.json"),
  JSON.stringify({ schemaVersion: 1, workspaceLineageId: "another-lineage-id" }),
  "utf8",
);
const rejectedRelocate = await invoke("workspace_relocate", {
  workspaceId: idA,
  path: foreignRoot,
});
record("重定位到其他知识库被拒绝", rejectedRelocate.ok === false, rejectedRelocate.error);

// 8. ZIP 备份与恢复
const backupPath = path.join(temp, "backup.zip");
const backup = await invoke("backup_create", {
  workspaceId: idA,
  outputPath: backupPath,
  includeGit: false,
});
record(
  "创建手动 ZIP 备份",
  backup.ok === true && fs.existsSync(backupPath),
  backup.ok ? backup.value : backup.error,
);
const inspection = await invoke("backup_inspect", { path: backupPath });
record(
  "备份清单可读且条目数一致",
  inspection.ok && inspection.value.entries === backup.value.entries,
  inspection.ok ? inspection.value : inspection.error,
);
const restoreParent = path.join(temp, "restored");
fs.mkdirSync(restoreParent, { recursive: true });
const restored = await invoke("backup_restore", {
  path: backupPath,
  targetParent: restoreParent,
  directoryName: "notes",
});
record("恢复到新目录", restored.ok === true, restored.ok ? restored.value : restored.error);
const restoredRoot = restored.ok ? restored.value.path : "";
record(
  "恢复后的笔记内容一致",
  restored.ok &&
    fs.existsSync(path.join(restoredRoot, "Inbox", "同名笔记.md")) &&
    fs
      .readFileSync(path.join(restoredRoot, "Inbox", "同名笔记.md"), "utf8")
      .includes("A 当前工作区保存"),
);
record(
  "恢复目录不含凭据与索引",
  restored.ok &&
    !fs.existsSync(path.join(restoredRoot, "cloud")) &&
    !fs.existsSync(path.join(restoredRoot, "index")) &&
    !fs.existsSync(path.join(restoredRoot, "trash")),
);
const registerRestored = await invoke("workspace_add_root", { path: restoredRoot });
record(
  "恢复目录可注册为新工作区",
  registerRestored.ok === true,
  registerRestored.ok ? registerRestored.value.id : registerRestored.error,
);
const listFinal = await invoke("workspace_list");
record(
  "恢复后的工作区拥有独立 UUID",
  listFinal.ok &&
    listFinal.value.some((item) => item.id === registerRestored.value.id) &&
    registerRestored.value.id !== idA,
);

const passed = results.filter((result) => result.ok).length;
console.log(`\nG1 Core E2E 结果：${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);

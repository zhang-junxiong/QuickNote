import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "localhost:1420";
const appData = process.env.QUICKNOTE_CONFIG_DIR;
assert.ok(appData && path.isAbsolute(appData), "需要专用测试 AppData");
assert.match(
  process.env.QUICKNOTE_TEST_GITEE_VAULT_ID ?? "",
  /^[\da-f-]{32,36}$/i,
  "需要调试版隔离 Gitee 凭据槽",
);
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
      // 忽略页面重建中的瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return false;
}

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(" ")} 失败：${result.stderr || result.stdout}`);
  }
  return result.status === 0 ? result.stdout.trim() : null;
}

function initBare(remote) {
  fs.mkdirSync(remote, { recursive: true });
  git(remote, ["init", "--bare", "--initial-branch=main"]);
}

function cloneWork(remote, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  git(path.dirname(target), ["clone", remote, target]);
  git(target, ["config", "user.name", "E2E Remote"]);
  git(target, ["config", "user.email", "remote@e2e.local"]);
}

function remoteFile(remote, relative) {
  return git(remote, ["--git-dir", remote, "show", `main:${relative}`], { allowFail: true });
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

const invoke = (command, args) =>
  page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (error) {
        return { ok: false, error };
      }
    },
    { command, args },
  );

const health = await invoke("system_health_check");
assert.equal(fs.realpathSync(health.value.configDir), fs.realpathSync(appData));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m5-e2e-"));
const remote = path.join(temp, "remote.git");
const workspaceDir = path.join(temp, "notes");
const cloneTarget = path.join(temp, "clone-target");
const workDir = path.join(temp, "remote-work");
initBare(remote);
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(cloneTarget, { recursive: true });

const workspaceSet = await invoke("workspace_set_root", { path: workspaceDir });
await page.evaluate(() => {
  location.hash = "#/sync";
});
await page.reload();
await page.waitForSelector(".sync-page");
record("同步中心加载", workspaceSet.ok === true, workspaceSet.value ?? workspaceSet.error);

// 1. Gitee 配置与 Token
await page.getByRole("button", { name: "启用同步", exact: true }).click();
await page.getByText("同步已启用", { exact: true }).waitFor();
await page.locator(".sync-config summary").click();
await page.getByPlaceholder("https://gitee.com/owner/notes.git").fill(remote);
await page.getByPlaceholder("Gitee 登录名").fill("e2e-user");
await page.locator('input[type="password"]').fill("fake-token-m5-e2e");
await page.getByPlaceholder("main").fill("main");
await page.getByPlaceholder("HOME-PC").fill("E2E-PC");
await page.getByRole("button", { name: "保存配置", exact: true }).click();
const configPath = path.join(process.env.QUICKNOTE_CONFIG_DIR ?? temp, "config.json");
await waitFor(
  async () => {
    const status = await invoke("sync_get_status");
    return status.ok === true && status.value.remoteUrl === remote;
  },
  { timeout: 20000, label: "配置写入" },
);
const configText = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
let savedConfig = {};
try {
  savedConfig = JSON.parse(configText);
} catch {
  savedConfig = {};
}
const logPath = path.join(process.env.QUICKNOTE_CONFIG_DIR ?? temp, "logs", "quicknote.log");
const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
const tokenInConfig = configText.includes("fake-token-m5-e2e");
record(
  "保存 Gitee 配置且 Token 不进入 config.json/日志",
  savedConfig.giteeRemoteUrl === remote &&
    savedConfig.deviceName === "E2E-PC" &&
    !tokenInConfig &&
    !logText.includes("fake-token-m5-e2e"),
  {
    hasRemote: savedConfig.giteeRemoteUrl === remote,
    deviceName: savedConfig.deviceName,
    tokenInConfig,
  },
);

await page.locator(".sync-counts").waitFor();
assert.deepEqual(await page.locator(".sync-counts strong").allInnerTexts(), [
  "未检查",
  "未检查",
  "未检查",
]);
await page.getByRole("button", { name: "测试连接" }).click();
await page.waitForSelector(".remote-info");
const remoteInfoText = await page.locator(".remote-info").innerText();
record("测试连接识别空仓库与默认分支", remoteInfoText.includes("空仓库"), remoteInfoText);

// 2. 首次预览与初始化同步
await invoke("note_create", {
  parentRelativePath: null,
  title: "E2E 本地笔记",
  content: "# E2E 本地笔记\n\n本地内容 v1\n",
});
await page.getByRole("button", { name: "同步预览" }).click();
await page.waitForSelector('.sync-change-item[data-path="Inbox/E2E 本地笔记.md"]', {
  timeout: 20000,
});
const previewText = await page.locator(".sync-preview").innerText();
record(
  "首次预览列出本地新增并提示初始化",
  previewText.includes("E2E 本地笔记") && previewText.includes("新增"),
  { snippet: previewText.slice(0, 160) },
);
await page.screenshot({ path: ".screenshots/m5-sync-preview.png" });

await page.getByRole("button", { name: /初始化并同步|开始同步/ }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const firstRemote = remoteFile(remote, "Inbox/E2E 本地笔记.md");
record("首次同步初始化本地仓库并推送笔记", firstRemote?.includes("本地内容 v1") ?? false, {
  remote: firstRemote?.slice(0, 40),
});
await page.waitForTimeout(800);
await page.locator(".sync-history summary").click();
const historyRows = await page.locator(".history-table tbody tr").count();
const historyText = historyRows ? await page.locator(".history-table tbody").innerText() : "";
record(
  "同步历史记录设备与结果",
  historyRows >= 1 && historyText.includes("E2E-PC") && historyText.includes("成功"),
  { historyRows },
);
await page.screenshot({ path: ".screenshots/m5-sync-history.png" });

// 3. 远端新增拉取
cloneWork(remote, workDir);
fs.mkdirSync(path.join(workDir, "Inbox"), { recursive: true });
fs.writeFileSync(
  path.join(workDir, "Inbox", "E2E 远端笔记.md"),
  "# E2E 远端笔记\n\n远端内容\n",
  "utf8",
);
git(workDir, ["add", "-A"]);
git(workDir, ["commit", "-m", "remote add", "--no-verify"]);
git(workDir, ["push", "origin", "main"]);

await page.getByRole("button", { name: "同步预览" }).click();
await page.waitForSelector('.sync-change-item[data-path="Inbox/E2E 远端笔记.md"]', {
  timeout: 20000,
});
const pullPreview = await page.locator(".sync-preview").innerText();
record("预览列出远端新增", pullPreview.includes("E2E 远端笔记"), {
  snippet: pullPreview.slice(0, 160),
});
await page.getByRole("button", { name: "开始同步" }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const pulled = await waitFor(
  () => fs.existsSync(path.join(workspaceDir, "Inbox", "E2E 远端笔记.md")),
  { timeout: 8000, label: "拉取远端文件" },
);
record("拉取远端新增到本地", pulled, {});

// 4. 同一文件冲突与冲突中心
const localPath = path.join(workspaceDir, "Inbox", "E2E 本地笔记.md");
fs.writeFileSync(localPath, "# E2E 本地笔记\n\n本地内容 v2\n", "utf8");
fs.writeFileSync(
  path.join(workDir, "Inbox", "E2E 本地笔记.md"),
  "# E2E 本地笔记\n\n远端内容 v2\n",
  "utf8",
);
git(workDir, ["add", "-A"]);
git(workDir, ["commit", "-m", "remote conflict", "--no-verify"]);
git(workDir, ["push", "origin", "main"]);

await page.getByRole("button", { name: "同步预览" }).click();
await page.waitForSelector(".sync-conflict-item");
const conflictText = await page.locator(".sync-conflict-item").innerText();
record("预览检测同一文件冲突", conflictText.includes("E2E 本地笔记"), conflictText);
await page.screenshot({ path: ".screenshots/m5-sync-conflict.png" });

await page.getByRole("button", { name: "查看并解决" }).click();
await page.waitForSelector(".conflict-dialog");
const dialogText = await page.locator(".conflict-dialog").innerText();
record(
  "冲突对话框展示本地与远端版本",
  dialogText.includes("本地内容 v2") && dialogText.includes("远端内容 v2"),
  { snippet: dialogText.slice(0, 120) },
);
await page.screenshot({ path: ".screenshots/m5-conflict-dialog.png" });

await page.getByRole("button", { name: "保留本地版本" }).click();
await page.waitForSelector(".sync-confirm-bar.danger");
await page.getByRole("button", { name: "确认执行" }).click();
const conflictGone = await waitFor(
  async () => (await page.locator(".sync-conflict-item").count()) === 0,
  { timeout: 15000, label: "冲突解决" },
);
record("冲突解决方式需二次确认并生效", conflictGone, { conflictGone });

await page.getByRole("button", { name: "开始同步" }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const resolutionPushed = await waitFor(
  () => (remoteFile(remote, "Inbox/E2E 本地笔记.md") ?? "").includes("本地内容 v2"),
  { timeout: 8000, label: "冲突解决后推送" },
);
record("按本地版本解决冲突后推送", resolutionPushed, {
  remote: remoteFile(remote, "Inbox/E2E 本地笔记.md")?.slice(0, 40),
});

// 5. 本地删除传播
fs.unlinkSync(path.join(workspaceDir, "Inbox", "E2E 远端笔记.md"));
await page.getByRole("button", { name: "同步预览" }).click();
await page.waitForSelector(
  '.change-group.kind-deleted .sync-change-item[data-path="Inbox/E2E 远端笔记.md"]',
  { timeout: 20000 },
);
const deletePreview = await page.locator(".sync-preview").innerText();
record(
  "预览单独列出本地删除",
  deletePreview.includes("删除") && deletePreview.includes("E2E 远端笔记"),
  {
    snippet: deletePreview.slice(0, 160),
  },
);
await page.getByRole("button", { name: "开始同步" }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const deleted = await waitFor(() => remoteFile(remote, "Inbox/E2E 远端笔记.md") === null, {
  timeout: 8000,
  label: "远端删除",
});
record("本地删除传播到远端", deleted, {});

// 6. 克隆命令（UI 目录选择器无法在 E2E 中驱动，验证同一命令链路）
// 上一步同步命令可能仍在释放仓库锁；仅对 GIT_REPOSITORY_BUSY 做短暂重试。
let cloneResult = null;
for (let attempt = 0; attempt < 20; attempt += 1) {
  cloneResult = await invoke("sync_clone_repository", {
    targetPath: cloneTarget,
    branch: "main",
  });
  if (cloneResult.ok || cloneResult.error?.code !== "GIT_REPOSITORY_BUSY") break;
  await sleep(500);
}
record(
  "克隆远端仓库到空目录",
  cloneResult.ok === true && fs.existsSync(path.join(cloneTarget, "Inbox", "E2E 本地笔记.md")),
  cloneResult.value?.path ?? cloneResult.error,
);

// 7. 保留远端版本 + 另存为两个文件
const conflictAName = "E2E 冲突A";
const conflictBName = "E2E 冲突B";
await invoke("note_create", {
  parentRelativePath: null,
  title: conflictAName,
  content: "# A\n\nA v1\n",
});
await invoke("note_create", {
  parentRelativePath: null,
  title: conflictBName,
  content: "# B\n\nB v1\n",
});
await page.getByRole("button", { name: "同步预览" }).click();
await page.waitForSelector('.sync-change-item[data-path="Inbox/E2E 冲突A.md"]', {
  timeout: 20000,
});
await page.getByRole("button", { name: "开始同步" }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");

const conflictWork = path.join(temp, "remote-conflict");
cloneWork(remote, conflictWork);
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", `${conflictAName}.md`),
  "# A\n\nA local v2\n",
  "utf8",
);
fs.writeFileSync(
  path.join(workspaceDir, "Inbox", `${conflictBName}.md`),
  "# B\n\nB local v2\n",
  "utf8",
);
fs.writeFileSync(
  path.join(conflictWork, "Inbox", `${conflictAName}.md`),
  "# A\n\nA remote v2\n",
  "utf8",
);
fs.writeFileSync(
  path.join(conflictWork, "Inbox", `${conflictBName}.md`),
  "# B\n\nB remote v2\n",
  "utf8",
);
git(conflictWork, ["add", "-A"]);
git(conflictWork, ["commit", "-m", "two conflicts", "--no-verify"]);
git(conflictWork, ["push", "origin", "main"]);

// 上一次同步可能尚未完全释放仓库锁，预览结果会短暂滞后；重新点击预览直到冲突出现。
let twoConflicts = false;
for (let attempt = 0; attempt < 4 && !twoConflicts; attempt += 1) {
  await page.getByRole("button", { name: "同步预览" }).click();
  twoConflicts = await waitFor(
    async () => (await page.locator(".sync-conflict-item").count()) === 2,
    { timeout: 20000, label: "两个文件同时冲突" },
  );
}
const conflictCount = await page.locator(".sync-conflict-item").count();
record("两个文件同时冲突", twoConflicts && conflictCount === 2, { conflictCount });

await page
  .locator(".sync-conflict-item", { hasText: conflictAName })
  .getByRole("button", { name: "查看并解决" })
  .click();
await page.waitForSelector(".conflict-dialog");
await page.getByRole("button", { name: "保留远端版本" }).click();
await page.waitForSelector(".sync-confirm-bar.danger");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForTimeout(1600);

await page
  .locator(".sync-conflict-item", { hasText: conflictBName })
  .getByRole("button", { name: "查看并解决" })
  .click();
await page.waitForSelector(".conflict-dialog");
await page.getByRole("button", { name: "另存为两个文件" }).click();
await page.waitForSelector(".sync-confirm-bar.danger");
await page.getByRole("button", { name: "确认执行" }).click();
const conflictsCleared = await waitFor(
  async () => (await page.locator(".sync-conflict-item").count()) === 0,
  { timeout: 15000, label: "保留远端与另存副本解决冲突" },
);
record("保留远端与另存副本解决冲突", conflictsCleared, { conflictsCleared });

await page.getByRole("button", { name: "开始同步" }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const remoteWins = await waitFor(
  () => (remoteFile(remote, `Inbox/${conflictAName}.md`) ?? "").includes("A remote v2"),
  { timeout: 8000, label: "保留远端版本推送" },
);
const copyPath = path.join(workspaceDir, "Inbox", `${conflictBName} (远端副本).md`);
record(
  "保留远端版本写入本地",
  remoteWins &&
    fs
      .readFileSync(path.join(workspaceDir, "Inbox", `${conflictAName}.md`), "utf8")
      .includes("A remote v2"),
  {},
);
record(
  "另存为两个文件保留双方内容",
  fs.existsSync(copyPath) && fs.readFileSync(copyPath, "utf8").includes("B remote v2"),
  { copyPath },
);

// 8. 同步前 flush 快速窗口
const filesBeforeQuick = fs
  .readdirSync(path.join(workspaceDir, "Inbox"))
  .filter((name) => name.startsWith("快速记录") && name.endsWith(".md"));
await invoke("system_show_quick_window");
let quick = null;
await waitFor(
  () => {
    quick = context.pages().find((candidate) => candidate.url().includes("quick-capture"));
    return Boolean(quick);
  },
  { timeout: 15000, label: "快速窗口" },
);
await quick.waitForSelector(".cm-content");
await quick.waitForTimeout(800);
await quick.locator(".cm-content").click();
await quick.keyboard.insertText("同步前快速记录 M5");
await page.getByRole("button", { name: "同步预览" }).click();
const quickFilesAfter = fs
  .readdirSync(path.join(workspaceDir, "Inbox"))
  .filter((name) => name.startsWith("快速记录") && name.endsWith(".md"));
const newQuickFile = quickFilesAfter.find((name) => !filesBeforeQuick.includes(name));
const quickFlushed = await waitFor(
  () =>
    newQuickFile &&
    fs
      .readFileSync(path.join(workspaceDir, "Inbox", newQuickFile), "utf8")
      .includes("同步前快速记录 M5"),
  { timeout: 10000, label: "快速窗口 flush" },
);
record("同步前 flush 快速窗口未保存内容", quickFlushed, { file: newQuickFile });
await invoke("system_close_quick_window");

// 8. 取消接口与 Token 删除
const cancelResult = await invoke("sync_cancel");
record("取消同步接口可用", cancelResult.ok === true, cancelResult.error);
await page.getByRole("button", { name: "删除 Token" }).click();
await page.waitForTimeout(700);
const statusAfterDelete = await invoke("sync_get_status");
record(
  "删除 Token 后状态更新",
  statusAfterDelete.ok === true && statusAfterDelete.value.tokenConfigured === false,
  statusAfterDelete.value,
);

const failed = results.filter((item) => !item.ok);
console.log(`\nM5 E2E 结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const item of failed) console.log(`FAILED ${item.name}`);
  process.exitCode = 1;
}
await browser.close();

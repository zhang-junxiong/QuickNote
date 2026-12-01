import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP =
  process.env.QUICKNOTE_APP_EXE ??
  path.join(process.cwd(), "src-tauri", "target", "debug", "quicknote.exe");
const results = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function record(name, ok, details) {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`, details === undefined ? "" : JSON.stringify(details));
}

async function waitFor(predicate, { timeout = 20000, interval = 250, label = "条件" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return true;
    } catch {
      // 启动过程中忽略瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return false;
}

async function waitForValue(predicate, { timeout = 20000, interval = 250, label = "值" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      // 启动过程中忽略瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return null;
}

function hashPath(root) {
  const canonical = fs.realpathSync.native(root).toLowerCase();
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function seedWorkspace(appData, root, { id, lineage, createdAt }) {
  fs.mkdirSync(path.join(root, "Inbox"), { recursive: true });
  fs.mkdirSync(path.join(root, ".quicknote"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".quicknote", "workspace.json"),
    JSON.stringify({
      schemaVersion: 1,
      workspaceLineageId: lineage,
      createdAt: "2026-01-01T00:00:00+08:00",
    }),
  );
  fs.writeFileSync(path.join(root, "Inbox", "旧笔记.md"), "# 旧笔记\n\n旧正文\n");
  fs.mkdirSync(appData, { recursive: true });
  const canonical = fs.realpathSync.native(root);
  fs.writeFileSync(
    path.join(appData, "workspaces.json"),
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        {
          id,
          canonicalRoot: canonical,
          displayName: "notes",
          lineageId: lineage,
          rootIdentity: null,
          identityFingerprint: null,
          lastOpenedAt: "2026-01-01T00:00:00+08:00",
          createdAt,
        },
      ],
      lastWorkspaceId: id,
    }),
  );
  const hash = hashPath(root);
  fs.mkdirSync(path.join(appData, "workspaces", hash), { recursive: true });
  fs.writeFileSync(
    path.join(appData, "workspaces", hash, "meta.json"),
    JSON.stringify({
      version: 1,
      pinned: ["Inbox/旧笔记.md"],
      recent: [{ relativePath: "Inbox/旧笔记.md", openedAt: "2026-01-01T00:00:00+08:00" }],
    }),
  );
  const draftName = sha256("Inbox/旧笔记.md").slice(0, 32);
  fs.mkdirSync(path.join(appData, "recovery", hash), { recursive: true });
  fs.writeFileSync(
    path.join(appData, "recovery", hash, `${draftName}.json`),
    JSON.stringify({
      version: 1,
      relativePath: "Inbox/旧笔记.md",
      content: "旧草稿内容",
      baseRevision: "abc",
      savedAt: "2026-01-02T00:00:00+08:00",
    }),
  );
  const trashed = "# 已删除\n";
  fs.mkdirSync(path.join(appData, "trash", hash, "entry-1"), { recursive: true });
  fs.writeFileSync(
    path.join(appData, "trash", hash, "entry-1", "meta.json"),
    JSON.stringify({
      version: 1,
      trashId: "entry-1",
      originalRelativePath: "Inbox/已删除.md",
      title: "已删除",
      deletedAt: "2026-01-01T00:00:00+08:00",
      size: Buffer.byteLength(trashed),
      revision: sha256(trashed),
    }),
  );
  fs.writeFileSync(path.join(appData, "trash", hash, "entry-1", "content.md"), trashed);
  fs.mkdirSync(path.join(appData, "cloud", "bindings"), { recursive: true });
  fs.writeFileSync(
    path.join(appData, "cloud", "bindings", `${hash}.json`),
    JSON.stringify({
      schemaVersion: 1,
      workspaceHash: hash,
      mode: "pat",
      provider: "gitee",
      accountId: null,
      repository: null,
      remoteUrl: "https://example.com/legacy.git",
      branch: "main",
      lastSyncAt: null,
      createdAt: "2026-01-01T00:00:00+08:00",
      updatedAt: "2026-01-01T00:00:00+08:00",
    }),
  );
  return hash;
}

async function boot(appData, port) {
  const child = spawn(APP, [], {
    env: {
      ...process.env,
      QUICKNOTE_CONFIG_DIR: appData,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    stdio: "ignore",
  });
  const ready = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`);
    return response.ok;
  });
  if (!ready) throw new Error(`应用未启动：${port}`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  const page = await waitForValue(
    () =>
      context.pages().find((item) => item.url().includes("localhost:1420") && !item.isClosed()) ??
      null,
    { label: "主页面" },
  );
  if (!page) throw new Error("未找到主页面");
  await page.waitForSelector(".app-shell", { timeout: 20000 });
  const invoke = async (command, args = {}) =>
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
  return { child, browser, page, invoke };
}

const holder = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g1-legacy-"));

// 场景一：前一版已有注册表 + 同一工作区的路径哈希数据，升级后正常入口可读。
{
  const appData = path.join(holder, "appdata-verified");
  const root = path.join(holder, "notes-verified");
  const hash = seedWorkspace(appData, root, {
    id: "legacy-ws-a",
    lineage: "legacy-lineage-a",
    createdAt: "2026-01-01T00:00:00+08:00",
  });
  const { child, browser, invoke } = await boot(appData, 9333);
  try {
    const list = await invoke("workspace_list");
    const notes = await invoke("note_list", {});
    const drafts = await invoke("recovery_list", {});
    const trash = await invoke("trash_list", {});
    const binding = await invoke("cloud_get_binding");
    record(
      "升级夹具保留旧工作区注册",
      list.ok && list.value.length === 1 && list.value[0].id === "legacy-ws-a",
      list.ok ? list.value.map((item) => item.id) : list.error,
    );
    record(
      "正常入口读到旧元数据（置顶）",
      notes.ok && notes.value.find((note) => note.relativePath === "Inbox/旧笔记.md")?.pinned === true,
      notes.ok ? notes.value : notes.error,
    );
    record(
      "正常入口读到旧恢复草稿",
      drafts.ok && drafts.value.some((draft) => draft.content === "旧草稿内容"),
      drafts.ok ? drafts.value.length : drafts.error,
    );
    record(
      "正常入口读到旧回收站条目",
      trash.ok && trash.value.some((item) => item.title === "已删除"),
      trash.ok ? trash.value.length : trash.error,
    );
    record(
      "正常入口读到旧云绑定",
      binding.ok && binding.value?.remoteUrl === "https://example.com/legacy.git",
      binding.ok ? binding.value : binding.error,
    );
    record(
      "迁移完成后源路径哈希分区已清理",
      !fs.existsSync(path.join(appData, "workspaces", hash)) &&
        !fs.existsSync(path.join(appData, "trash", hash)),
    );
  } finally {
    child.kill();
    await browser.close().catch(() => undefined);
    await sleep(1000);
  }
}

// 场景二：同一路径后来登记的新库不自动继承旧数据；待处理入口显式认领后才可读。
{
  const appData = path.join(holder, "appdata-pending");
  const root = path.join(holder, "notes-pending");
  const hash = seedWorkspace(appData, root, {
    id: "legacy-ws-new",
    lineage: "legacy-lineage-new",
    createdAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const { child, browser, invoke } = await boot(appData, 9334);
  try {
    const before = await invoke("note_list", {});
    const pending = await invoke("workspace_legacy_pending");
    record(
      "新库不自动继承同路径旧数据",
      before.ok && before.value.find((note) => note.relativePath === "Inbox/旧笔记.md")?.pinned === false,
      before.ok ? before.value : before.error,
    );
    record(
      "旧数据进入待处理入口",
      pending.ok && pending.value.length === 1 && pending.value[0].pathHash === hash,
      pending.ok ? pending.value : pending.error,
    );
    const claimed = await invoke("workspace_legacy_claim", {
      pathHash: hash,
      workspaceId: "legacy-ws-new",
      confirm: true,
    });
    const after = await invoke("note_list", {});
    record(
      "显式认领后正常入口读到旧元数据",
      claimed.ok &&
        after.ok &&
        after.value.find((note) => note.relativePath === "Inbox/旧笔记.md")?.pinned === true,
      claimed.ok ? after.value : claimed.error,
    );
  } finally {
    child.kill();
    await browser.close().catch(() => undefined);
    await sleep(1000);
  }
}

const passed = results.filter((item) => item.ok).length;
console.log(`\nG1 旧版数据升级 E2E 结果：${passed}/${results.length} 通过`);
if (passed !== results.length) process.exitCode = 1;

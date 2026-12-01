import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";

const mode = process.argv[2];
assert.ok(["quit", "verify"].includes(mode), "使用 quit 或 verify，且只连接隔离测试实例");
const checkpoint = process.env.QUICKNOTE_G2_CHECKPOINT;
const endpoint = process.env.QUICKNOTE_CDP_URL;
assert.ok(checkpoint && endpoint, "需要隔离实例的 QUICKNOTE_CDP_URL 与测试检查点");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(endpoint).hostname));
const state = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
const browser = await chromium.connectOverCDP(endpoint);
try {
  const page = browser
    .contexts()[0]
    .pages()
    .find((item) => !/external|quick-capture/.test(item.url()));
  assert.ok(page, "找不到测试主窗口");
  const observed = await page.evaluate(async ({ id, parent }) => {
    const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
    return {
      workspace: await invoke("workspace_get_status"),
      wikis: await invoke("wiki_list", { workspaceId: id }),
      index: await invoke("wiki_read", {
        workspaceId: id,
        sourceRoot: parent,
        relativePath: "INDEX.md",
      }),
      notes: await invoke("search_query", { workspaceId: id, query: "离线测试夹具" }),
    };
  }, state);
  assert.equal(observed.workspace.id, state.id);
  assert.ok(observed.wikis.some((wiki) => wiki.wikiId === state.wikiId && wiki.published));
  assert.equal(observed.index.content, state.content);
  assert.equal(observed.index.revision, state.revision);
  assert.ok(observed.notes.some((note) => note.relativePath === "资料/移动后.md"));
  assert.ok(observed.notes.every((note) => !note.relativePath.includes(".quicknote-wiki")));

  if (mode === "quit") {
    let timer;
    const disconnected = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("隔离应用未按正常退出流程结束")), 15_000);
      browser.once("disconnected", resolve);
    });
    try {
      await page
        .evaluate(() => window.__TAURI_INTERNALS__.invoke("system_request_quit"))
        .catch((error) => {
          if (browser.isConnected()) throw error;
        });
      await disconnected;
      console.log("PASS 隔离 Windows 应用以正常退出流程退出，可重新启动");
    } finally {
      clearTimeout(timer);
    }
  } else {
    console.log("PASS W4-01 Windows 重启后恢复库保持注册，Wiki 版本及原稿全文搜索一致");
  }
} finally {
  if (browser.isConnected()) await browser.close();
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP(
  process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226",
);
const context = browser.contexts()[0];
const page = context.pages().find((item) => !/external|quick-capture/.test(item.url()));
assert.ok(page, "未找到隔离的 QuickNote 测试窗口");
page.setDefaultTimeout(12_000);

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g2-"));
const workspace = path.join(fixture, "notes");
const source = path.join(workspace, "资料");
const parent = "资料";
const child = "资料/子级";
const original = path.join(source, "中文 原稿.md");
const indexPath = path.join(source, ".quicknote-wiki", "INDEX.md");
const manifestPath = path.join(source, ".quicknote-wiki", "metadata", "manifest.json");
const prepare = page.getByRole("button", { name: "生成审阅候选" });
const remoteRequests = [];

await context.route(/^https?:\/\//, async (route) => {
  const host = new URL(route.request().url()).hostname;
  if (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  ) {
    await route.continue();
    return;
  }
  remoteRequests.push(host);
  await route.abort();
});

async function call(command, args = {}) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, data: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (error) {
        return { ok: false, code: error?.code, message: error?.message ?? String(error) };
      }
    },
    { command, args },
  );
}

async function invoke(command, args) {
  const response = await call(command, args);
  assert.ok(response.ok, `${command}: ${JSON.stringify(response)}`);
  return response.data;
}

function pass(label) {
  console.log(`PASS ${label}`);
}

async function waitUntilWikiIdle() {
  await prepare.and(page.locator(":enabled")).waitFor();
}

const rawNote = (title) => `# ${title}\n\n离线测试夹具\n`;
fs.mkdirSync(path.join(source, "子级"), { recursive: true });
fs.mkdirSync(path.join(source, "排除"));
fs.writeFileSync(original, rawNote("中文入口 本地命中词"));
fs.writeFileSync(path.join(source, "子级", "子笔记.md"), rawNote("子级归属测试"));
fs.writeFileSync(path.join(source, "排除", "跳过.md"), rawNote("排除边界测试"));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKioAAAAASUVORK5CYII=",
  "base64",
);
fs.writeFileSync(path.join(source, "本地 图片.png"), png);
fs.writeFileSync(path.join(fixture, "库外图片.png"), png);

try {
  await invoke("workspace_set_root", { path: workspace });
  const { id: workspaceId, root: expectedWorkspaceRoot } = await invoke("workspace_get_status");
  assert.ok(workspaceId && expectedWorkspaceRoot);
  const args = { workspaceId, sourceRoot: parent };
  const childArgs = { workspaceId, sourceRoot: child };

  // 真机 UI 创建父 Wiki，子 Wiki 以同一 IPC 注册，两个都使用正常发布流程。
  await page.goto(new URL("/#/", page.url()).href);
  await page.getByRole("button", { name: "工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "Wiki 知识库", exact: true }).click();
  await page.getByRole("heading", { name: "Wiki", exact: true }).waitFor();
  await page.getByRole("button", { name: "新建 Wiki" }).click();
  const scope = page.getByRole("dialog", { name: "新建目录 Wiki" });
  await scope.getByLabel("源目录").selectOption(parent);
  await scope.getByRole("textbox", { name: "排除相对路径，每行一个" }).fill("排除");
  await scope.getByRole("button", { name: "保存范围" }).click();
  await scope.waitFor({ state: "hidden" });
  const a = (await invoke("wiki_list", { workspaceId })).find(
    (wiki) => wiki.sourceRootRelative === parent,
  );
  assert.equal(a.scopeRules.recursive, true);
  const repeated = await invoke("wiki_configure", { ...args, scopeRules: a.scopeRules });
  assert.equal(a.wikiId, repeated.wikiId);
  assert.ok(
    !(await call("wiki_configure", { ...args, sourceRoot: "../", scopeRules: a.scopeRules })).ok,
  );
  assert.equal(fs.existsSync(indexPath), false);
  pass("W1-01 Windows 界面配置，递归默认开启，同目录不重复，越界拒绝，确认前无发布文件");

  await invoke("wiki_configure", { ...childArgs, scopeRules: { recursive: true, exclusions: [] } });
  const childReview = await invoke("wiki_preview", childArgs);
  function approval(batch, action = "accept") {
    return {
      batchId: batch.batchId,
      expectedReviewRevision: batch.reviewRevision,
      decisions: batch.entries.map((entry) => ({ relativePath: entry.relativePath, action })),
    };
  }
  await invoke("wiki_publish", { ...childArgs, ...approval(childReview) });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByRole("button", { name: "生成审阅候选" }).click();
  const review = page.getByRole("dialog", { name: "审阅 Wiki 变更" });
  await review.waitFor();
  assert.equal(fs.existsSync(indexPath), false);
  await review.getByRole("button", { name: "取消审阅", exact: true }).click();
  await review.waitFor({ state: "hidden" });
  assert.equal(fs.existsSync(indexPath), false);
  await page.getByRole("button", { name: "生成审阅候选" }).click();
  await review.getByLabel("处理方式").selectOption("accept");
  await review.getByRole("button", { name: "仅发布当前文档" }).click();
  await review.waitFor({ state: "hidden" });
  await waitUntilWikiIdle();
  const partial = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(partial.documents.length, 1);
  const rejectedReview = await invoke("wiki_preview", args);
  const beforeReject = fs.readFileSync(manifestPath);
  const rejected = await call("wiki_publish", { ...args, ...approval(rejectedReview, "reject") });
  assert.ok(!rejected.ok || rejected.data.releaseRevision === partial.releaseRevision);
  assert.deepEqual(fs.readFileSync(manifestPath), beforeReject);
  await invoke("wiki_discard", { workspaceId, batchId: rejectedReview.batchId });
  await page.getByRole("button", { name: "生成审阅候选" }).click();
  await review.getByRole("button", { name: "全部确认" }).click();
  await review.waitFor({ state: "hidden" });
  await waitUntilWikiIdle();
  const published = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.ok(published.documents.length > 1);
  assert.ok(fs.existsSync(indexPath));
  for (const entry of published.documents) {
    assert.ok(
      fs.readFileSync(path.join(path.dirname(indexPath), entry.relativePath), "utf8").trim(),
    );
  }
  const sources = published.documents.flatMap((entry) => entry.sources);
  assert.ok(
    sources.some(
      (ref) =>
        ref.kind === "child_summary" &&
        ref.relativePath === "资料/子级/.quicknote-wiki/OVERVIEW.md",
    ),
  );
  assert.ok(!sources.some((ref) => /子笔记|跳过/.test(ref.relativePath)));
  pass("W1-02 父 Wiki 只引用子 Wiki 摘要，未摄入子源、排除目录或 Wiki 输出");
  pass("W3-01 Windows 取消、逐篇确认、拒绝和整批确认，发布清单与实际文件一致");

  const search = page.getByRole("searchbox", { name: "搜索已发布 Wiki" });
  await search.fill("本地命中词");
  await search.press("Enter");
  await waitUntilWikiIdle();
  const searchResults = await invoke("wiki_documents", { ...args, query: "本地命中词" });
  const matched =
    searchResults.find((doc) => doc.relativePath === "OVERVIEW.md") ?? searchResults[0];
  assert.ok(matched, "全文检索应该匹配包含中文标题的生成文档");
  const matchingButton = page
    .locator(".wiki-browser .wiki-list-item")
    .filter({ hasText: matched.relativePath });
  await matchingButton.click();
  const article = page.getByRole("article", { name: "Wiki 文档" });
  await article
    .getByRole("region", { name: "原始来源" })
    .getByRole("button", { name: "资料/中文 原稿.md", exact: true })
    .click();
  await page.waitForURL((url) => url.hash === "#/" || url.hash.startsWith("#/?"));
  await page.locator(".cm-content").filter({ hasText: "本地命中词" }).first().waitFor();
  assert.ok(
    fs
      .readFileSync(path.join(path.dirname(indexPath), matched.relativePath), "utf8")
      .includes("本地命中词"),
  );
  const independentEditor = process.env.QUICKNOTE_G2_TEXT_EDITOR;
  if (independentEditor) {
    const opened = spawnSync(independentEditor, [
      "-Nu",
      "NONE",
      "-i",
      "NONE",
      "-n",
      "-es",
      "-c",
      "set encoding=utf-8",
      "-c",
      'if getline(1) !~ "^# " | cquit | endif',
      "-c",
      "qa!",
      "--",
      indexPath,
    ]);
    assert.equal(opened.status, 0, opened.error?.message ?? opened.stderr?.toString());
    console.log("PASS W2-01 独立 Vim 编辑器可读取 QuickNote 发布的 Markdown");
  }
  pass("W2-01 Windows Wiki 中文检索、普通 Markdown 文件、从界面跳回原笔记");

  await page.getByRole("button", { name: "工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "Wiki 知识库", exact: true }).click();
  await page.locator(".wiki-browser button").filter({ hasText: /^资料/ }).first().click();
  await page.locator(".wiki-browser .wiki-list-item").filter({ hasText: "INDEX.md" }).click();
  const heldSource = path.join(fixture, "备存的原稿.md");
  const unrelated = path.join(fixture, "库外原稿.md");
  fs.writeFileSync(unrelated, "# 不可读取的测试文本\n");
  fs.renameSync(original, heldSource);
  fs.linkSync(unrelated, original);
  try {
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await waitUntilWikiIdle();
    const unavailable = article
      .getByRole("region", { name: "原始来源" })
      .getByRole("button", { name: "资料/中文 原稿.md", exact: true });
    assert.equal(await unavailable.isDisabled(), true);
    const blockedSource = await call("note_read", {
      workspaceId,
      relativePath: "资料/中文 原稿.md",
      viaWiki: true,
    });
    assert.equal(blockedSource.code, "INVALID_PATH");
  } finally {
    fs.unlinkSync(original);
    fs.renameSync(heldSource, original);
  }
  pass("W2-01 原稿被硬链接替换后，来源按钮禁用且安全读取拒绝");

  await article.getByRole("button", { name: "编辑 Markdown" }).click();
  const edit = article.locator('.cm-content[contenteditable="true"]');
  await edit.fill(
    "# 手工 Wiki 内容\n\n![本地附件](../本地%20图片.png)\n\n![库外附件](../../../库外图片.png)\n\n![阻止外部加载](https://example.invalid/image.png)\n",
  );
  await article.getByRole("button", { name: "保存", exact: true }).click();
  await article.getByRole("button", { name: "编辑 Markdown" }).waitFor();
  await waitUntilWikiIdle();
  await article.locator('img[alt="本地附件"]').waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt="本地附件"]');
    return image?.naturalWidth === 1;
  });
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt="库外附件"]');
    return image?.complete && image.naturalWidth === 0;
  });
  assert.equal(await article.locator('img[alt="阻止外部加载"][src]').count(), 0);
  pass("W2-01 Windows 加载工作区内编码附件，工作区外及远程附件未加载");
  const manual = fs.readFileSync(indexPath);
  assert.ok(manual.toString().includes("手工 Wiki 内容"));
  assert.ok(
    !(
      await call("wiki_save", {
        ...args,
        relativePath: "INDEX.md",
        content: "bad",
        expectedRevision: "old",
        expectedWorkspaceRoot,
      })
    ).ok,
  );
  fs.writeFileSync(original, rawNote("中文入口 更新标题"));
  const stale = (await invoke("wiki_list", { workspaceId })).find(
    (wiki) => wiki.sourceRootRelative === parent,
  );
  assert.equal(stale.status, "stale");
  const preview = await invoke("wiki_preview", args);
  fs.writeFileSync(original, rawNote("审阅期间来源再次变化"));
  assert.ok(!(await call("wiki_publish", { ...args, ...approval(preview, "replace") })).ok);
  assert.deepEqual(fs.readFileSync(indexPath), manual);
  await invoke("wiki_discard", { workspaceId, batchId: preview.batchId });
  const moved = path.join(source, "移动后.md");
  fs.renameSync(original, moved);
  const missing = (await invoke("wiki_list", { workspaceId })).find(
    (wiki) => wiki.sourceRootRelative === parent,
  );
  assert.equal(missing.status, "source_missing");
  assert.ok(
    (await invoke("wiki_read", { ...args, relativePath: "INDEX.md" })).content.includes(
      "手工 Wiki 内容",
    ),
  );
  pass("W2-02 来源变化、移动显示陈旧或缺失，仍可读取手工更改后的已发布文档");

  await prepare.click();
  await review.waitFor();
  await review.getByRole("button", { name: "取消审阅", exact: true }).click();
  await review.waitFor({ state: "hidden" });
  await waitUntilWikiIdle();
  assert.deepEqual(fs.readFileSync(indexPath), manual, "取消更新不会改写人工编辑");

  await prepare.click();
  await review.waitFor();
  await review
    .getByRole("navigation", { name: "候选文档" })
    .getByRole("button", { name: /^OVERVIEW\.md/ })
    .click();
  await review.getByLabel("处理方式").selectOption("accept");
  await review.getByRole("button", { name: "仅发布当前文档" }).click();
  await review.waitFor({ state: "hidden" });
  await waitUntilWikiIdle();
  assert.deepEqual(fs.readFileSync(indexPath), manual, "逐篇更新只写获批的文档");
  assert.ok(
    fs
      .readFileSync(path.join(path.dirname(indexPath), "OVERVIEW.md"), "utf8")
      .includes("审阅期间来源再次变化"),
  );
  pass("W3-01 已发布 Wiki 的后续更新可以取消或逐篇确认，未获批人工内容不变");

  const history = await invoke("wiki_history", args);
  assert.ok(history.length >= 2);
  const restoration = await invoke("wiki_preview_restore", {
    ...args,
    releaseId: published.releaseRevision,
  });
  const restorePlan = approval(restoration, "keep");
  restorePlan.decisions.find((entry) => entry.relativePath === "INDEX.md").action = "replace";
  const reverted = await invoke("wiki_publish", { ...args, ...restorePlan });
  assert.notEqual(reverted.releaseRevision, published.releaseRevision);
  assert.ok(!fs.readFileSync(indexPath, "utf8").includes("手工 Wiki 内容"));
  const previousReleases = new Set(history.map((entry) => entry.releaseId));
  const preserved = (await invoke("wiki_history", args)).find(
    (entry) =>
      entry.releaseId !== reverted.releaseRevision && !previousReleases.has(entry.releaseId),
  );
  assert.ok(preserved, "恢复前尚未发布的人工内容应有可以重新恢复的历史版本");
  const replay = await invoke("wiki_preview_restore", { ...args, releaseId: preserved.releaseId });
  const replayedIndex = replay.entries.find((entry) => entry.relativePath === "INDEX.md");
  assert.equal(replayedIndex?.after, manual.toString("utf8"));
  const replayPlan = approval(replay, "keep");
  replayPlan.decisions.find((entry) => entry.relativePath === "INDEX.md").action = "replace";
  await invoke("wiki_publish", { ...args, ...replayPlan });
  assert.deepEqual(fs.readFileSync(indexPath), manual);
  pass("W3-02 Windows 手工编辑、冲突拒绝及历史恢复形成新版本");
  pass("W3-02 恢复前尚未发布的人工编辑已存入历史，并可逐字节找回");

  const originalBytes = fs.readFileSync(moved);
  const outputPath = path.join(fixture, "backup.zip");
  await invoke("backup_create", { workspaceId, outputPath, includeGit: false });
  const restored = await invoke("backup_restore", {
    path: outputPath,
    targetParent: fixture,
    directoryName: "zip-copy",
  });
  assert.deepEqual(fs.readFileSync(path.join(restored.path, "资料", "移动后.md")), originalBytes);
  assert.deepEqual(fs.readFileSync(moved), originalBytes);
  const copy = await invoke("workspace_add_root", { path: restored.path });
  const copied = await invoke("wiki_list", { workspaceId: copy.id });
  assert.ok(copied.some((wiki) => wiki.wikiId === a.wikiId && wiki.published));
  const noteMatches = await invoke("note_list", { workspaceId: copy.id });
  assert.ok(noteMatches.every((note) => !note.relativePath.includes(".quicknote-wiki")));
  assert.ok(fs.existsSync(path.join(restored.path, "资料/.quicknote-wiki/metadata/manifest.json")));
  const shortcut = await invoke("system_shortcut_status");
  assert.equal(shortcut.registered, true);
  const waitForQuick = context.waitForEvent("page");
  await invoke("system_show_quick_window");
  const quick = await waitForQuick;
  await quick.locator('.cm-content[contenteditable="true"]').fill("G2 核对 G1 快速记录");
  const savedAndClosed = quick.waitForEvent("close");
  await quick.getByRole("button", { name: "保存并关闭" }).click();
  await savedAndClosed;
  const captured = await invoke("search_query", { workspaceId: copy.id, query: "G1 快速记录" });
  assert.ok(captured.some((note) => note.relativePath.startsWith("Inbox/")));
  pass("W4-01 G1 快速记录仍保存到当前工作区 Inbox，普通搜索可以找到它");
  assert.deepEqual(remoteRequests, []);
  const checkpoint = process.env.QUICKNOTE_G2_CHECKPOINT;
  if (checkpoint) {
    const { content, revision } = await invoke("wiki_read", {
      workspaceId: copy.id,
      sourceRoot: parent,
      relativePath: "INDEX.md",
    });
    fs.writeFileSync(
      checkpoint,
      JSON.stringify({ id: copy.id, wikiId: a.wikiId, parent, content, revision }),
    );
  }
  pass(
    "W4-01 Windows 离线 Wiki、原笔记未改写、ZIP 恢复后识别 Wiki，普通笔记列表排除输出，未发远程请求",
  );
} finally {
  if (browser.isConnected()) await browser.close();
}

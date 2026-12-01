import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const base = new URL(process.env.QUICKNOTE_GITEE_API_BASE);
assert.equal(base.href, "http://127.0.0.1:18924/api/v5/");
const cdp = new URL(process.env.QUICKNOTE_CDP_URL);
assert.equal(cdp.hostname, "127.0.0.1");
const appData = process.env.QUICKNOTE_CONFIG_DIR;
assert.ok(appData && path.isAbsolute(appData));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "qn-g4-"));
const hosted = path.join(temp, "remote");
const roots = ["local-a", "local-b", "pc2"].map((item) => path.join(temp, item));
for (const root of roots) fs.mkdirSync(root);
const users = new Map([
  ["alpha", { id: 401, token: "qn-test-gitee-alpha-001" }],
  ["beta", { id: 402, token: "qn-test-gitee-beta-002" }],
]);
const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
const repos = new Map();
const bare = (fullName) => path.join(hosted, `${fullName}.git`);
const makeRepo = (fullName, id) => {
  fs.mkdirSync(bare(fullName), { recursive: true });
  git(bare(fullName), "init", "--bare", "--initial-branch=main");
  repos.set(fullName, id);
};
makeRepo("alpha/notes", 501);
makeRepo("beta/notes", 502);
const revoked = new Set();
const requests = [];
let apiFailure = null;

function repo(fullName, push) {
  const [owner, name] = fullName.split("/");
  return {
    id: repos.get(fullName),
    name,
    path: name,
    full_name: fullName,
    private: true,
    default_branch: "main",
    html_url: `${base.origin}/${fullName}`,
    clone_url: `${base.origin}/${fullName}.git`,
    owner: { id: users.get(owner).id, login: owner, name: owner, type: "User" },
    permission: { admin: push, pull: true, push },
  };
}

function gitHttp(request, response, url, user) {
  const expected = `Basic ${Buffer.from(`${user}:${users.get(user).token}`).toString("base64")}`;
  if (request.headers.authorization !== expected || revoked.has(user)) {
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="quicknote synthetic"' });
    response.end();
    return;
  }
  requests.push({ user, method: request.method, path: url.pathname });
  const process = spawn("git", ["http-backend"], {
    env: {
      ...globalThis.process.env,
      GIT_PROJECT_ROOT: hosted,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      CONTENT_LENGTH: request.headers["content-length"] ?? "0",
      REMOTE_USER: user,
      REMOTE_ADDR: "127.0.0.1",
      SERVER_PROTOCOL: "HTTP/1.1",
      HTTP_GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
    },
    windowsHide: true,
  });
  const chunks = [];
  request.pipe(process.stdin);
  process.stdin.on("error", () => {});
  process.stdout.on("data", (bytes) => chunks.push(bytes));
  process.stderr.resume();
  process.on("close", (code) => {
    const output = Buffer.concat(chunks);
    const separator = output.indexOf("\r\n\r\n");
    if (code !== 0 || separator < 0) {
      response.writeHead(502).end();
      return;
    }
    const headers = Object.fromEntries(
      output
        .subarray(0, separator)
        .toString()
        .split("\r\n")
        .map((line) => {
          const colon = line.indexOf(":");
          return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
        }),
    );
    const status = Number(headers.status?.split(" ")[0] ?? 200);
    delete headers.status;
    response.writeHead(status, headers).end(output.subarray(separator + 4));
  });
  process.on("error", () => response.writeHead(502).end());
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, base.origin);
  const gitMatch =
    /^\/(alpha|beta)\/([a-z-]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(
      url.pathname,
    );
  if (gitMatch && repos.has(`${gitMatch[1]}/${gitMatch[2]}`))
    return gitHttp(request, response, url, gitMatch[1]);
  const json = (code, value) => {
    response.writeHead(code, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const user = [...users].find(
    ([, item]) => request.headers.authorization === `Bearer ${item.token}`,
  )?.[0];
  if (!user || revoked.has(user)) return json(401, { message: "synthetic unauthorized" });
  requests.push({ user, method: request.method, path: url.pathname });
  try {
    if (url.pathname === "/api/v5/user")
      return json(200, { id: users.get(user).id, login: user, name: `Mock ${user}` });
    if (url.pathname === "/api/v5/user/repos" && request.method === "GET") {
      return json(
        200,
        [...repos.keys()]
          .filter((item) => item.startsWith(`${user}/`))
          .map((item) => repo(item, true)),
      );
    }
    if (url.pathname === "/api/v5/user/repos" && request.method === "POST") {
      const chunks = [];
      for await (const bytes of request) chunks.push(bytes);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.private, true);
      assert.equal(body.auto_init, false);
      assert.equal(body.name, "empty-notes");
      const fullName = `${user}/${body.name}`;
      makeRepo(fullName, 503);
      return json(201, repo(fullName, true));
    }
    const fullName = url.pathname.replace(/^\/api\/v5\/repos\//, "");
    if (repos.has(fullName)) return json(200, repo(fullName, fullName.startsWith(`${user}/`)));
    return json(404, { message: "synthetic missing repository" });
  } catch (error) {
    apiFailure = error;
    return json(500, { message: "mock contract failed" });
  }
});
await new Promise((resolve, reject) =>
  server.once("error", reject).listen(Number(base.port), base.hostname, resolve),
);

let browser;
let invoke;
const testAccounts = new Set();
try {
  browser = await chromium.connectOverCDP(cdp.href, { timeout: 10_000 });
  const context = browser.contexts()[0];
  const page = context
    .pages()
    .find(
      (item) =>
        item.url().startsWith("http://localhost:1420/") &&
        !/external|quick-capture/.test(item.url()),
    );
  assert.ok(page);
  page.setDefaultTimeout(12_000);
  const call = (command, args = {}) =>
    page.evaluate(
      async ({ command, args }) => {
        try {
          return { value: await window.__TAURI_INTERNALS__.invoke(command, args) };
        } catch (error) {
          return { code: error?.code ?? "IPC_FAILED" };
        }
      },
      { command, args },
    );
  invoke = async (command, args) => {
    const { value, code } = await call(command, args);
    assert.equal(code, undefined, command);
    return value;
  };
  const health = await invoke("system_health_check");
  assert.equal(fs.realpathSync(health.configDir), fs.realpathSync(appData));
  assert.deepEqual(await invoke("cloud_list_accounts"), [], "需要新 AppData 来隔离真实账号");
  const [rootA, rootB, copy] = roots;
  const a = (await invoke("workspace_add_root", { path: rootA })).id;
  const b = (await invoke("workspace_add_root", { path: rootB })).id;
  await invoke("workspace_switch", { workspaceId: a });
  const status = (workspaceId) => invoke("sync_get_status", { workspaceId });
  await page.goto("http://localhost:1420/#/");
  await page.reload();
  await page.getByRole("link", { name: "云同步", exact: true }).click();
  await page.getByRole("tab", { name: "账号与仓库", exact: true }).click();
  await page.getByText("同步未启用", { exact: true }).waitFor();
  for (const [user, { token }] of users) {
    await page.getByRole("button", { name: "添加 Gitee 账号", exact: true }).click();
    await page.getByLabel("Gitee 私人令牌").fill(token);
    await page.getByRole("button", { name: "验证并保存" }).click();
    await page.locator(".account-item").getByText(user, { exact: true }).waitFor();
    const account = (await invoke("cloud_list_accounts")).find((item) => item.login === user);
    assert.ok(account && !JSON.stringify(account).includes(token));
    testAccounts.add(account.id);
  }
  const [alpha, beta] = [...testAccounts];
  assert.notEqual(alpha, beta);
  assert.equal(requests.length, 2, "关闭同步时仅有两次显式登录校验");
  assert.equal(
    await page.getByRole("button", { name: "创建私有仓库", exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    (await call("cloud_list_repositories", { workspaceId: a, accountId: alpha })).code,
    "SYNC_DISABLED",
  );
  await page.getByRole("button", { name: "启用当前工作区同步" }).click();
  await page.getByText("同步已启用", { exact: true }).waitFor();
  assert.equal(requests.length, 2, "启用先检查本地状态，无远端访问");
  await page.locator(".account-item").getByText("alpha", { exact: true }).click();
  await page.getByText("alpha/notes", { exact: true }).waitFor();
  assert.equal(await page.getByText("beta/notes", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "创建私有仓库", exact: true }).click();
  await page.getByLabel("仓库名称").fill("empty-notes");
  await page.getByRole("dialog").getByRole("button", { name: "创建私有仓库", exact: true }).click();
  await page.getByText("alpha/empty-notes", { exact: true }).first().waitFor();
  assert.equal(
    requests.filter((item) => item.method === "POST" && item.path === "/api/v5/user/repos").length,
    1,
  );
  await page
    .locator(".repo-item")
    .filter({ hasText: "alpha/notes" })
    .getByRole("button", { name: "选择绑定" })
    .click();
  await page.getByRole("button", { name: "确认绑定" }).click();
  await page.locator(".kv").getByText("alpha/notes", { exact: true }).waitFor();
  const binding = await invoke("cloud_get_binding", { workspaceId: a });
  assert.equal(binding.accountId, alpha);
  assert.equal(binding.mode, "pat");
  await invoke("sync_set_mode", { workspaceId: b, mode: "enabled" });
  await invoke("cloud_bind_workspace", {
    workspaceId: b,
    accountId: beta,
    owner: "beta",
    repo: "notes",
    branch: "main",
  });
  assert.equal((await invoke("cloud_get_binding", { workspaceId: b })).accountId, beta);
  console.log(
    "PASS S2-01/S2-02 Gitee 原生页面连接两个合成账号，展示隔离仓库，私仓创建一次，绑定固定账号",
  );

  await invoke("sync_set_mode", { workspaceId: a, mode: "paused" });
  const pausedStart = requests.length;
  for (const command of [
    "git_test_remote",
    "sync_preview",
    "sync_execute",
    "cloud_list_repositories",
    "cloud_bind_workspace",
  ]) {
    assert.equal(
      (
        await call(command, {
          workspaceId: a,
          accountId: alpha,
          owner: "alpha",
          repo: "notes",
          branch: "main",
        })
      ).code,
      "SYNC_PAUSED",
      command,
    );
  }
  assert.equal(requests.length, pausedStart);
  assert.equal((await status(b)).syncMode, "enabled");
  await invoke("sync_set_mode", { workspaceId: a, mode: "enabled" });
  assert.equal(requests.length, pausedStart);
  console.log("PASS S1-02 停用及暂停零仓库请求，另一工作区不受影响，恢复只读本地状态");

  fs.mkdirSync(path.join(rootA, "资料", "assets"), { recursive: true });
  fs.writeFileSync(path.join(rootA, "资料", "notes.md"), "# 合成资料\n\n可同步。\n");
  fs.writeFileSync(
    path.join(rootA, "资料", "assets", "sample.png"),
    Buffer.from([0x10, 0x20, 0x30]),
  );
  fs.writeFileSync(path.join(rootA, ".quicknote", "private.txt"), "synthetic app private marker");
  const wiki = { workspaceId: a, sourceRoot: "资料" };
  await invoke("wiki_configure", { ...wiki, scopeRules: { recursive: true, exclusions: [] } });
  const batch = await invoke("wiki_preview", wiki);
  await invoke("wiki_publish", {
    ...wiki,
    batchId: batch.batchId,
    expectedReviewRevision: batch.reviewRevision,
    decisions: batch.entries.map((entry) => ({
      relativePath: entry.relativePath,
      action: "accept",
    })),
  });
  const preview = () => invoke("sync_preview", { workspaceId: a });
  const first = await preview();
  assert.ok(first.revision && first.canAutoSync);
  await invoke("sync_execute", { workspaceId: a, expectedRevision: first.revision });
  const published = git(
    bare("alpha/notes"),
    "-c",
    "core.quotePath=false",
    "ls-tree",
    "-r",
    "--name-only",
    "main",
  );
  assert.match(published, /\.quicknote\/workspace\.json/);
  assert.match(published, /\.quicknote-wiki\/metadata\/manifest\.json/);
  assert.match(published, /assets\/sample\.png/);
  assert.doesNotMatch(published, /private\.txt/);
  assert.ok(
    requests.some((item) => item.user === "alpha" && item.path.endsWith("/git-receive-pack")),
  );
  const remoteHead = git(bare("alpha/notes"), "rev-parse", "main");
  const beforeEdit = await preview();
  fs.appendFileSync(path.join(rootA, "资料", "notes.md"), "\n预览后修改。\n");
  const stale = await call("sync_execute", {
    workspaceId: a,
    expectedRevision: beforeEdit.revision,
  });
  assert.ok(
    ["GIT_MERGE_CONFLICT", "EXTERNAL_MODIFICATION_CONFLICT"].includes(stale.code),
    stale.code,
  );
  assert.equal(git(bare("alpha/notes"), "rev-parse", "main"), remoteHead);
  assert.match(fs.readFileSync(path.join(rootA, "资料", "notes.md"), "utf8"), /预览后修改/);
  await invoke("sync_clone_repository", {
    workspaceId: a,
    expectedAccountId: alpha,
    expectedRemoteUrl: binding.remoteUrl,
    targetPath: copy,
    branch: "main",
  });
  const other = (await invoke("workspace_add_root", { path: copy })).id;
  assert.notEqual(other, a);
  const copyBinding = await invoke("cloud_copy_cloned_binding", {
    sourceWorkspaceId: a,
    targetWorkspaceId: other,
    expectedAccountId: alpha,
    expectedRemoteUrl: binding.remoteUrl,
    expectedBranch: "main",
  });
  assert.equal(copyBinding.accountId, alpha);
  assert.equal((await status(other)).syncMode, "disabled");
  const physical = (dir) => fs.readFileSync(path.join(dir, ".quicknote", "workspace.json"), "utf8");
  assert.equal(physical(rootA), physical(copy));
  assert.ok((await invoke("wiki_list", { workspaceId: other })).some((item) => item.published));
  await invoke("sync_set_mode", { workspaceId: other, mode: "enabled" });
  const addedFromCopy = "资料/第二台.md";
  fs.writeFileSync(path.join(copy, addedFromCopy), "# 第二台的合成笔记\n");
  const copyPreview = await invoke("sync_preview", { workspaceId: other });
  assert.ok(copyPreview.revision);
  await invoke("sync_execute", { workspaceId: other, expectedRevision: copyPreview.revision });
  const incoming = await preview();
  assert.ok(incoming.remoteChanges.some((change) => change.path === addedFromCopy));
  await invoke("sync_execute", { workspaceId: a, expectedRevision: incoming.revision });
  assert.equal(fs.readFileSync(path.join(rootA, addedFromCopy), "utf8"), "# 第二台的合成笔记\n");
  assert.ok(
    (await invoke("wiki_list", { workspaceId: a })).some((item) => item.status === "stale"),
  );
  console.log(
    "PASS S3-01/S3-02 Gitee 环回 Git 双向往返、共享 Wiki/lineage、独立 UUID、Wiki 过期与预览过期拦截",
  );

  const ai = await invoke("ai_status", { workspaceId: a });
  assert.equal(ai.settings.enabled, false);
  assert.equal(ai.credentialConfigured, false);
  await invoke("ai_save_settings", {
    workspaceId: a,
    settings: { ...ai.settings, enabled: true, tasks: ["ask"], folders: ["资料"] },
  });
  const localEvidence = await invoke("ai_search_local", {
    workspaceId: a,
    question: "第二台的合成笔记",
    mode: "raw",
  });
  assert.ok(localEvidence.evidence.some((item) => item.relativePath === addedFromCopy));
  await invoke("ai_save_settings", { workspaceId: a, settings: ai.settings });
  const zip = path.join(temp, "combined.zip");
  await invoke("backup_create", { workspaceId: a, outputPath: zip, includeGit: true });
  const restored = await invoke("backup_restore", {
    path: zip,
    targetParent: temp,
    directoryName: "restored",
  });
  assert.equal(
    fs.readFileSync(path.join(restored.path, addedFromCopy), "utf8"),
    "# 第二台的合成笔记\n",
  );
  assert.ok(
    fs.existsSync(path.join(restored.path, "资料", ".quicknote-wiki", "metadata", "manifest.json")),
  );
  assert.equal(git(restored.path, "rev-parse", "HEAD"), git(rootA, "rev-parse", "HEAD"));
  console.log("PASS R1-02 Cloud/Wiki/可选 AI 本地检索与包含历史的 ZIP 隔离换库恢复");

  const source = "资料/合成测试.md";
  const deleteModify = "资料/删除修改冲突.md";
  const binary = "资料/assets/冲突二进制.bin";
  const baseNote = "# G4 合成测试\n";
  const baseDeleted = "# A synthetic delete-vs-modify fixture\n";
  fs.writeFileSync(path.join(rootA, source), baseNote);
  fs.writeFileSync(path.join(rootA, deleteModify), baseDeleted);
  fs.writeFileSync(path.join(rootA, binary), Buffer.from([0, 1]));
  async function sync(workspaceId) {
    const reviewed = await invoke("sync_preview", { workspaceId });
    assert.ok(reviewed.revision && reviewed.canAutoSync);
    const result = await invoke("sync_execute", {
      workspaceId,
      expectedRevision: reviewed.revision,
    });
    assert.ok(result.success);
    return result;
  }
  assert.equal((await sync(a)).pushed, true);
  assert.equal((await sync(other)).merged, true);
  const commonHead = git(rootA, "rev-parse", "HEAD");
  assert.equal(git(copy, "rev-parse", "HEAD"), commonHead);

  const localNote = Buffer.from(`${baseNote}\nLocal synthetic text edit.\n`);
  const remoteNote = Buffer.from(`${baseNote}\nRemote synthetic text edit.\n`);
  const remoteDeleted = Buffer.from(`${baseDeleted}\nRemote synthetic version.\n`);
  const localBinary = Buffer.from([0, 86, 21, 3]);
  const remoteBinary = Buffer.from([0, 72, 120, 3]);
  fs.writeFileSync(path.join(rootA, source), localNote);
  fs.rmSync(path.join(rootA, deleteModify));
  fs.writeFileSync(path.join(rootA, binary), localBinary);
  fs.writeFileSync(path.join(copy, source), remoteNote);
  fs.writeFileSync(path.join(copy, deleteModify), remoteDeleted);
  fs.writeFileSync(path.join(copy, binary), remoteBinary);
  assert.equal((await sync(other)).pushed, true);
  const incomingHead = git(copy, "rev-parse", "HEAD");

  const conflicts = await preview();
  assert.equal(conflicts.revision, null);
  assert.equal(conflicts.canAutoSync, false);
  assert.deepEqual(
    conflicts.conflicts.map((entry) => entry.path).sort(),
    [source, deleteModify, binary].sort(),
  );
  assert.equal(conflicts.conflicts.find((entry) => entry.path === binary).isBinary, true);
  const blocked = await call("sync_execute", {
    workspaceId: a,
    expectedRevision: conflicts.revision,
  });
  assert.equal(blocked.code, "EXTERNAL_MODIFICATION_CONFLICT");
  assert.equal(git(rootA, "rev-parse", "HEAD"), commonHead);
  assert.equal(git(bare("alpha/notes"), "rev-parse", "main"), incomingHead);

  for (const [index, conflictPath] of [source, deleteModify, binary].entries()) {
    const detail = await invoke("sync_conflict_detail", { workspaceId: a, path: conflictPath });
    assert.ok(detail.revision);
    assert.equal(detail.isBinary, conflictPath === binary);
    if (conflictPath === deleteModify) {
      assert.equal(detail.localContent, null);
      assert.equal(detail.remoteContent, remoteDeleted.toString());
    }
    assert.equal(
      await invoke("sync_resolve_conflict", {
        workspaceId: a,
        path: conflictPath,
        action: "save-both",
        expectedRevision: detail.revision,
      }),
      index + 1,
    );
  }
  const resolved = await sync(a);
  assert.ok(resolved.merged && resolved.pushed);
  const parents = git(rootA, "rev-list", "--parents", "-n1", "HEAD").split(" ");
  assert.equal(parents.length, 3);
  const [mergedHead, localParent, remoteParent] = parents;
  assert.equal(remoteParent, incomingHead);
  assert.equal(
    git(rootA, "rev-list", "--parents", "-n1", localParent),
    `${localParent} ${commonHead}`,
  );
  assert.equal(git(bare("alpha/notes"), "rev-parse", "main"), mergedHead);
  assert.equal(fs.existsSync(path.join(rootA, ".git", "MERGE_HEAD")), false);
  assert.equal(git(rootA, "ls-files", "--unmerged"), "");
  assert.equal(git(rootA, "status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(fs.existsSync(path.join(rootA, deleteModify)), false);
  assert.equal(git(rootA, "ls-tree", mergedHead, "--", deleteModify), "");
  for (const [file, bytes] of [
    [source, localNote],
    ["资料/合成测试 (远端副本).md", remoteNote],
    ["资料/删除修改冲突 (远端副本).md", remoteDeleted],
    [binary, localBinary],
    ["资料/assets/冲突二进制 (远端副本).bin", remoteBinary],
  ]) {
    assert.deepEqual(fs.readFileSync(path.join(rootA, file)), bytes, file);
    assert.deepEqual(
      execFileSync("git", ["-C", bare("alpha/notes"), "show", `${mergedHead}:${file}`], {
        windowsHide: true,
      }),
      bytes,
      file,
    );
  }
  assert.equal((await sync(other)).merged, true);
  assert.equal(git(copy, "rev-parse", "HEAD"), mergedHead);
  const followUp = "资料/冲突后的同步.md";
  fs.writeFileSync(path.join(copy, followUp), "# 合并后可以再次同步\n");
  assert.equal((await sync(other)).pushed, true);
  assert.equal((await sync(a)).merged, true);
  assert.equal(fs.readFileSync(path.join(rootA, followUp), "utf8"), "# 合并后可以再次同步\n");
  assert.equal(git(rootA, "rev-parse", "HEAD"), git(bare("alpha/notes"), "rev-parse", "main"));
  assert.equal(fs.existsSync(path.join(rootA, ".git", "MERGE_HEAD")), false);
  console.log(
    "PASS S3-02 三类冲突逐项保留双方，远端字节完整、双父提交、无残留合并状态，后续推拉通过",
  );

  revoked.add("alpha");
  const revokedResult = await call("cloud_list_repositories", { workspaceId: a, accountId: alpha });
  assert.ok(revokedResult.code);
  const accounts = await invoke("cloud_list_accounts");
  assert.notEqual(accounts.find((item) => item.id === alpha).status, "active");
  assert.equal(accounts.find((item) => item.id === beta).status, "active");
  assert.equal((await invoke("cloud_get_binding", { workspaceId: a })).accountId, alpha);
  assert.equal(
    (await invoke("cloud_list_repositories", { workspaceId: b, accountId: beta })).items[0]
      .fullName,
    "beta/notes",
  );
  assert.equal(apiFailure, null);
  for (const file of ["config.json", "cloud/accounts.json", "logs/quicknote.log"]) {
    const contents = fs.readFileSync(path.join(appData, file), "utf8");
    for (const { token } of users.values()) assert.ok(!contents.includes(token));
  }
  console.log("PASS S1-02/S2-02 撤销隔离、保留绑定及配置/日志凭据扫描");
} finally {
  try {
    if (invoke)
      for (const accountId of testAccounts) await invoke("cloud_logout_account", { accountId });
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9226";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "localhost:1420";
const MOCK_PORT = 18921;
const results = [];

function record(name, ok, details) {
  results.push({ name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`, details ?? "");
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, { timeout = 20000, interval = 200, label = "条件" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return true;
    } catch {
      // 页面重建时忽略瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return false;
}

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${result.stderr}`);
  return result.stdout.trim();
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m5-2b-e2e-"));
const configDir = process.env.QUICKNOTE_CONFIG_DIR;
assert.ok(configDir && path.isAbsolute(configDir), "需要专用 Mock AppData");
const remote = path.join(temp, "remote.git");
const createdRemote = path.join(temp, "created.git");
const workspaceDir = path.join(temp, "notes");
fs.mkdirSync(remote, { recursive: true });
fs.mkdirSync(createdRemote, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
git(remote, ["init", "--bare", "--initial-branch=main"]);
git(createdRemote, ["init", "--bare", "--initial-branch=main"]);
fs.writeFileSync(
  path.join(workspaceDir, "云端同步笔记.md"),
  "# 云端同步笔记\n\nGitHub 绑定测试\n",
  "utf8",
);

function repoPayload(name, cloneUrl) {
  return {
    id: name === "notes" ? 100 : 200,
    name,
    full_name: `octocat/${name}`,
    description: name === "notes" ? "QuickNote 测试仓库" : "QuickNote 新建仓库",
    private: true,
    visibility: "private",
    default_branch: "main",
    clone_url: cloneUrl,
    html_url: `https://github.com/octocat/${name}`,
    owner: { login: "octocat", type: "User" },
    permissions: { admin: true, push: true, pull: true },
    size: 0,
    updated_at: "2026-11-21T00:00:00Z",
  };
}

let pollCount = 0;
let created = false;
const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${MOCK_PORT}`);
    const json = (value) => {
      const text = JSON.stringify(value);
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(text),
      });
      response.end(text);
    };
    if (url.pathname === "/login/device/code") {
      return json({
        device_code: "device-mock",
        user_code: "ABCD-EFGH",
        verification_uri: `http://127.0.0.1:${MOCK_PORT}/device`,
        expires_in: 900,
        interval: 5,
      });
    }
    if (url.pathname === "/login/oauth/access_token") {
      if (body.includes("grant_type=refresh_token")) {
        return json({
          access_token: "ghu_mock_refreshed",
          refresh_token: "ghr_mock_refreshed",
          expires_in: 28800,
          refresh_token_expires_in: 15897600,
          token_type: "bearer",
          scope: "",
        });
      }
      pollCount += 1;
      if (pollCount === 1) return json({ error: "authorization_pending" });
      return json({
        access_token: "ghu_mock_access",
        refresh_token: "ghr_mock_refresh",
        expires_in: 28800,
        refresh_token_expires_in: 15897600,
        token_type: "bearer",
        scope: "",
      });
    }
    if (url.pathname === "/user") {
      return json({ id: 42, login: "octocat", name: "Octo Cat", avatar_url: null });
    }
    if (url.pathname === "/user/installations") {
      return json({
        installations: [
          {
            id: 1,
            account: { login: "octocat", id: 42, type: "User", avatar_url: null },
          },
        ],
      });
    }
    if (url.pathname === "/user/installations/1/repositories") {
      return json({ repositories: [repoPayload("notes", remote)] });
    }
    if (url.pathname === "/user/repos" && request.method === "GET") {
      return json([
        repoPayload("notes", remote),
        ...(created ? [repoPayload("quicknote-created", createdRemote)] : []),
      ]);
    }
    if (url.pathname === "/user/orgs") return json([]);
    if (url.pathname === "/user/repos" && request.method === "POST") {
      created = true;
      return json(repoPayload("quicknote-created", createdRemote));
    }
    if (url.pathname === "/repos/octocat/notes") {
      return json(repoPayload("notes", remote));
    }
    if (url.pathname === "/repos/octocat/quicknote-created") {
      return json(repoPayload("quicknote-created", createdRemote));
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ message: "Not Found" }));
  });
});
await new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", resolve));
console.log(`Mock GitHub 已启动：http://127.0.0.1:${MOCK_PORT}`);

const browser = await chromium.connectOverCDP(CDP_URL);
const context = browser.contexts()[0];
const page = context
  .pages()
  .find(
    (candidate) =>
      candidate.url().includes(PAGE_MATCH) && !candidate.url().includes("quick-capture"),
  );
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
assert.equal(fs.realpathSync(health.value.configDir), fs.realpathSync(configDir));
assert.deepEqual((await invoke("cloud_list_accounts")).value, [], "预期新建的隔离测试份额");
const workspaceSet = await invoke("workspace_set_root", { path: workspaceDir });
record("设置本地笔记工作区", workspaceSet.ok === true, workspaceSet.value ?? workspaceSet.error);

await page.evaluate(() => {
  location.hash = "#/cloud";
});
await page.reload();
await page.waitForSelector(".cloud-page");
await page.getByRole("button", { name: "启用当前工作区同步" }).click();
await page.getByText("同步已启用", { exact: true }).waitFor();
record("云端账户页面加载", true);

const providers = await invoke("cloud_list_providers");
record(
  "GitHub Provider 已配置",
  providers.ok === true && providers.value[0]?.configured === true,
  providers.value?.[0]?.message ?? "",
);

await page.getByRole("button", { name: "添加 GitHub 账号" }).click();
await page.waitForSelector(".device-code");
const userCode = (await page.locator(".device-code").innerText()).trim();
record("Device Flow 显示授权码", userCode === "ABCD-EFGH", userCode);
await page.screenshot({ path: ".screenshots/m5_2b-device-login.png" });

const accountReady = await waitFor(async () => (await page.locator(".account-item").count()) >= 1, {
  timeout: 30000,
  label: "GitHub 登录完成",
});
const accountText = accountReady ? await page.locator(".account-item").innerText() : "";
record("Device Flow 授权并读取账号资料", accountReady && accountText.includes("octocat"), {
  accountText: accountText.slice(0, 80),
});
await page.screenshot({ path: ".screenshots/m5_2b-account.png" });

const repoReady = await waitFor(async () => (await page.locator(".repo-item").count()) >= 1, {
  timeout: 20000,
  label: "仓库列表",
});
const repoText = repoReady ? await page.locator(".repo-item").first().innerText() : "";
record(
  "读取 GitHub 仓库列表并标记私有",
  repoReady && repoText.includes("octocat/notes") && repoText.includes("私有"),
  { repoText: repoText.slice(0, 120) },
);
await page.screenshot({ path: ".screenshots/m5_2b-repositories.png" });

await page.getByRole("button", { name: "创建私有仓库" }).click();
await page.waitForSelector(".modal-card");
await page.getByLabel("仓库名称").fill("quicknote-created");
await page.screenshot({ path: ".screenshots/m5_2b-create-repository.png" });
await page.getByRole("button", { name: "创建私有仓库" }).last().click();
const createdReady = await waitFor(
  async () => (await page.locator(".repo-item", { hasText: "quicknote-created" }).count()) >= 1,
  { timeout: 20000, label: "创建私有仓库" },
);
record("在软件内创建私有仓库", createdReady);

const notesItem = page.locator(".repo-item", { hasText: "octocat/notes" }).first();
await notesItem.getByRole("button", { name: "选择绑定" }).click();
await page.waitForSelector(".bind-box");
await page.screenshot({ path: ".screenshots/m5_2b-bind-preview.png" });
await page.getByRole("button", { name: "确认绑定" }).click();
const bound = await waitFor(
  async () => (await page.locator(".kv").innerText()).includes("octocat/notes"),
  { timeout: 20000, label: "工作区绑定" },
);
record("将工作区绑定到 GitHub 仓库", bound);
await page.screenshot({ path: ".screenshots/m5_2b-binding.png" });

const binding = await invoke("cloud_get_binding");
record(
  "绑定写入 AppData 且使用 OAuth 模式",
  binding.ok === true &&
    binding.value?.mode === "oauth" &&
    binding.value?.repository?.fullName === "octocat/notes",
  binding.value?.remoteUrl,
);

const accountsText = fs.readFileSync(
  path.join(process.env.QUICKNOTE_CONFIG_DIR ?? temp, "cloud", "accounts.json"),
  "utf8",
);
const logPath = path.join(process.env.QUICKNOTE_CONFIG_DIR ?? temp, "logs", "quicknote.log");
const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
record(
  "Token 不进入 accounts.json 与日志",
  !accountsText.includes("ghu_mock_access") &&
    !accountsText.includes("ghr_mock_refresh") &&
    !logText.includes("ghu_mock_access") &&
    !logText.includes("ghr_mock_refresh"),
);

await page.evaluate(() => {
  location.hash = "#/sync";
});
await page.reload();
await page.waitForSelector(".sync-page");
const workspaceReady = await waitFor(
  async () => {
    const status = await invoke("workspace_get_status");
    const syncStatus = await invoke("sync_get_status");
    return (
      status.ok === true &&
      status.value.configured === true &&
      syncStatus.ok === true &&
      syncStatus.value.configured === true
    );
  },
  { timeout: 15000, label: "工作区与同步状态" },
);
const previewButton = page.getByRole("button", { name: "同步预览" });
await waitFor(() => previewButton.isEnabled(), { timeout: 15000, label: "同步预览按钮可用" });
await previewButton.click();
const previewReady = await waitFor(
  async () => (await page.locator(".sync-change-item").count()) >= 1,
  { timeout: 30000, label: "同步预览" },
);
record("绑定后使用 M5 同步引擎生成预览", workspaceReady && previewReady);
await page.getByRole("button", { name: /初始化并同步|开始同步/ }).click();
await page.waitForSelector(".sync-confirm-bar");
await page.getByRole("button", { name: "确认执行" }).click();
await page.waitForSelector(".sync-result");
const pushed = await waitFor(
  () => {
    const output = spawnSync("git", ["--git-dir", remote, "show", "main:云端同步笔记.md"], {
      encoding: "utf8",
    });
    return output.status === 0 && output.stdout.includes("GitHub 绑定测试");
  },
  { timeout: 20000, label: "Git Push" },
);
record("使用 GitHub 绑定执行 Git Push", pushed);
await page.screenshot({ path: ".screenshots/m5_2b-sync-result.png" });

const unbind = await invoke("cloud_unbind_workspace");
const accounts = await invoke("cloud_list_accounts");
const logout = accounts.ok
  ? await invoke("cloud_logout_account", { accountId: accounts.value[0].id })
  : { ok: false };
record("解绑并清理测试账号", unbind.ok === true && logout.ok === true);

const failed = results.filter((item) => !item.ok);
console.log(`\nM5.2-B Mock E2E 结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const item of failed) console.log(`FAILED ${item.name}`);
  process.exitCode = 1;
}
server.close();
await browser.close();

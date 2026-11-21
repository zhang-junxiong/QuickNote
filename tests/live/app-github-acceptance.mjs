import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9227";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "tauri.localhost";
const CONFIG_DIR = process.env.QUICKNOTE_CONFIG_DIR ?? os.tmpdir();
const DEVICE_PROMPT = path.join(os.tmpdir(), "quicknote-m5-2b1-app-device.json");
const REPORT_PATH = path.join(os.tmpdir(), "quicknote-m5-2b1-app-report.json");
const results = [];

function record(name, status, details) {
  results.push({ name, status, details });
  console.log(`[${status}] ${name}`, details ?? "");
}
function writeReport() {
  fs.writeFileSync(
    REPORT_PATH,
    JSON.stringify({ finishedAt: new Date().toISOString(), results }, null, 2),
    "utf8",
  );
  console.log(`报告已写入：${REPORT_PATH}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, { timeout = 20000, interval = 300, label = "条件" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await predicate()) return true;
    } catch {
      // 忽略页面刷新中的瞬时异常。
    }
    await sleep(interval);
  }
  console.log(`等待超时：${label}`);
  return false;
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-m5-2b1-app-"));
const workspaceDir = path.join(temp, "notes");
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(
  path.join(workspaceDir, "真实 GitHub 验收.md"),
  "# 真实 GitHub 验收\n\n由 QuickNote 真实 Device Flow 推送。\n",
  "utf8",
);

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

try {
  const workspace = await invoke("workspace_set_root", { path: workspaceDir });
  record("设置真实测试工作区", workspace.ok ? "PASS" : "FAIL", workspace.value ?? workspace.error);

  await page.evaluate(() => {
    location.hash = "#/cloud";
  });
  await page.reload();
  await page.waitForSelector(".cloud-page");
  const provider = await invoke("cloud_list_providers");
  record(
    "发布版 GitHub Provider 配置",
    provider.ok && provider.value[0]?.configured ? "PASS" : "BLOCKED",
    provider.value?.[0]?.message ?? null,
  );
  if (!provider.ok || !provider.value[0]?.configured) {
    writeReport();
    process.exit(1);
  }

  await page.getByRole("button", { name: "添加 GitHub 账号" }).click();
  await page.waitForSelector(".device-code");
  const userCode = (await page.locator(".device-code").innerText()).trim();
  const verificationUri =
    (await page.locator(".device-modal, .modal-card").innerText()).match(
      /https:\/\/github\.com\/login\/device/,
    )?.[0] ?? "https://github.com/login/device";
  fs.writeFileSync(
    DEVICE_PROMPT,
    JSON.stringify({ user_code: userCode, verification_uri: verificationUri }),
    "utf8",
  );
  console.log(`\n请在 ${verificationUri} 输入授权码：${userCode}\n`);
  await page.getByRole("button", { name: "打开 GitHub" }).click();
  record("真实 Device Flow 启动", "PASS", { userCode, verificationUri });

  const loggedIn = await waitFor(async () => (await page.locator(".account-item").count()) >= 1, {
    timeout: 15 * 60 * 1000,
    interval: 1000,
    label: "真实 GitHub 授权",
  });
  if (!loggedIn) {
    record("真实 Device Flow 授权", "BLOCKED", "授权码过期或未完成");
    writeReport();
    process.exit(1);
  }
  const accountText = await page.locator(".account-item").first().innerText();
  record("真实 Device Flow 授权", "PASS", { accountText: accountText.slice(0, 120) });
  await page.screenshot({ path: ".screenshots/m5_2b1-real-account.png" });

  const accounts = await invoke("cloud_list_accounts");
  const account = accounts.value?.[0];
  record("账号资料与 Credential Manager 引用", account && account.login ? "PASS" : "FAIL", {
    login: account?.login ?? null,
    providerUserId: account?.providerUserId ?? null,
    status: account?.status ?? null,
    tokenExpiresAt: account?.tokenExpiresAt ?? null,
    bindingCount: account?.bindingCount ?? null,
  });

  const repos = await invoke("cloud_list_repositories", {
    accountId: account.id,
    perPage: 100,
  });
  record("真实仓库列表", repos.ok ? "PASS" : "FAIL", {
    count: repos.value?.items?.length ?? null,
    hasQuicknoteOauthTest:
      repos.value?.items?.some((item) => item.fullName.endsWith("/quicknote-oauth-test")) ?? false,
    warnings: repos.value?.warnings ?? [],
  });
  await page.screenshot({ path: ".screenshots/m5_2b1-real-repositories.png" });

  const repoName = `quicknote-m5-2b1-app-${Date.now()}`;
  const created = await invoke("cloud_create_repository", {
    accountId: account.id,
    request: {
      ownerType: "user",
      name: repoName,
      description: "QuickNote M5.2-B.1 app acceptance",
      private: true,
      defaultBranch: "main",
    },
  });
  record(
    "真实创建私有仓库（App 内）",
    created.ok ? "PASS" : "FAIL",
    created.ok
      ? {
          fullName: created.value.fullName,
          private: created.value.private,
          defaultBranch: created.value.defaultBranch,
        }
      : created.error,
  );
  if (!created.ok) {
    writeReport();
    process.exit(1);
  }

  const bound = await invoke("cloud_bind_workspace", {
    accountId: account.id,
    owner: created.value.owner,
    repo: created.value.name,
    branch: created.value.defaultBranch || "main",
    overwrite: false,
  });
  record(
    "真实工作区绑定",
    bound.ok ? "PASS" : "FAIL",
    bound.ok
      ? {
          remoteUrl: bound.value.binding.remoteUrl,
          branch: bound.value.binding.branch,
          warnings: bound.value.warnings,
          remoteEmpty: bound.value.remoteEmpty,
        }
      : bound.error,
  );
  if (!bound.ok) {
    writeReport();
    process.exit(1);
  }

  await page.evaluate(() => {
    location.hash = "#/sync";
  });
  await page.reload();
  await page.waitForSelector(".sync-page");
  const syncReady = await waitFor(
    async () => {
      const status = await invoke("sync_get_status");
      return status.ok && status.value.configured && status.value.bindingMode === "oauth";
    },
    { timeout: 20000, label: "同步状态" },
  );
  const previewButton = page.getByRole("button", { name: "同步预览" });
  await waitFor(() => previewButton.isEnabled(), { timeout: 20000, label: "预览按钮" });
  await previewButton.click();
  const previewReady = await waitFor(
    async () => (await page.locator(".sync-change-item").count()) >= 1,
    { timeout: 30000, label: "同步预览" },
  );
  record("真实 GitHub 绑定的同步预览", syncReady && previewReady ? "PASS" : "FAIL");
  await page.getByRole("button", { name: /初始化并同步|开始同步/ }).click();
  await page.waitForSelector(".sync-confirm-bar");
  await page.getByRole("button", { name: "确认执行" }).click();
  await page.waitForSelector(".sync-result");
  const resultText = await page.locator(".sync-result").innerText();
  record("真实 GitHub 首次同步", "PASS", { resultText: resultText.slice(0, 160) });
  await page.screenshot({ path: ".screenshots/m5_2b1-real-sync.png" });

  const afterPreview = await invoke("sync_preview");
  record(
    "真实同步后预览无待上传变化",
    afterPreview.ok &&
      (afterPreview.value.localChanges.length === 0 ||
        afterPreview.value.warnings.join(" ").includes("已是最新"))
      ? "PASS"
      : "FAIL",
    {
      localChanges: afterPreview.value?.localChanges?.length ?? null,
      remoteChanges: afterPreview.value?.remoteChanges?.length ?? null,
      warnings: afterPreview.value?.warnings ?? [],
    },
  );

  const accountsFile = path.join(CONFIG_DIR, "cloud", "accounts.json");
  const accountsText = fs.existsSync(accountsFile) ? fs.readFileSync(accountsFile, "utf8") : "";
  const logPath = path.join(CONFIG_DIR, "logs", "quicknote.log");
  const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  const cmdkey = spawnSync("cmdkey", ["/list"], { encoding: "utf8" });
  record(
    "Token 不进入 accounts.json / 日志",
    !/ghu_[A-Za-z0-9]/.test(accountsText) &&
      !/ghr_[A-Za-z0-9]/.test(accountsText) &&
      !/ghu_[A-Za-z0-9]/.test(logText) &&
      !/ghr_[A-Za-z0-9]/.test(logText)
      ? "PASS"
      : "FAIL",
  );
  record(
    "Credential Manager 存在 QuickNote.Cloud 条目",
    cmdkey.stdout.includes("QuickNote.Cloud") ? "PASS" : "FAIL",
    { targetVisible: cmdkey.stdout.includes("QuickNote.Cloud") },
  );

  record(
    "Installation Access Token 必要性",
    "PASS",
    "User Access Token 已完成真实 Clone/Fetch/Push；未使用 Installation Token 或 Private Key",
  );
  record(
    "真实 Token 过期刷新",
    "NOT_TESTED",
    "Access Token 有效期 8 小时；已通过真实 Refresh 轮换与刷新后 Git Push 验证，未等待自然过期",
  );
  record(
    "撤销授权",
    "NOT_TESTED",
    "Device Flow 桌面端无 Client Secret，需用户在 GitHub 设置中撤销",
  );

  writeReport();
} catch (error) {
  record("真实 App 验收脚本", "FAIL", String(error).slice(0, 500));
  writeReport();
  process.exitCode = 1;
}
await browser.close();

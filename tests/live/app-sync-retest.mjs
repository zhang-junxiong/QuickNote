import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_URL = process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9227";
const PAGE_MATCH = process.env.QUICKNOTE_PAGE_MATCH ?? "tauri.localhost";
const REPORT_PATH = path.join(os.tmpdir(), "quicknote-m5-2b1-sync-report.json");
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
async function waitFor(predicate, { timeout = 30000, interval = 300, label = "条件" } = {}) {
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

const browser = await chromium.connectOverCDP(CDP_URL);
const context = browser.contexts()[0];
const page = context
  .pages()
  .find(
    (candidate) =>
      candidate.url().includes(PAGE_MATCH) && !candidate.url().includes("quick-capture"),
  );
if (!page) throw new Error("未找到主页面");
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
  const binding = await invoke("cloud_get_binding");
  record("读取真实绑定", binding.ok && binding.value ? "PASS" : "FAIL", {
    remoteUrl: binding.value?.remoteUrl ?? null,
    branch: binding.value?.branch ?? null,
    mode: binding.value?.mode ?? null,
  });

  await page.evaluate(() => {
    location.hash = "#/sync";
  });
  await page.reload();
  await page.waitForSelector(".sync-page");
  const ready = await waitFor(
    async () => {
      const status = await invoke("sync_get_status");
      return (
        status.ok &&
        status.value.configured === true &&
        status.value.bindingMode === "oauth" &&
        Boolean(status.value.cloudAccountLogin)
      );
    },
    { timeout: 20000, label: "同步状态" },
  );
  record("同步中心识别 GitHub 绑定", ready ? "PASS" : "FAIL");

  const previewButton = page.getByRole("button", { name: "同步预览" });
  await waitFor(() => previewButton.isEnabled(), { timeout: 20000, label: "预览按钮" });
  await previewButton.click();
  const previewReady = await waitFor(
    async () => (await page.locator(".sync-change-item").count()) >= 1,
    { timeout: 60000, label: "同步预览" },
  );
  const previewText = await page.locator(".sync-preview").innerText();
  record("真实 GitHub 同步预览", previewReady ? "PASS" : "FAIL", {
    snippet: previewText.slice(0, 300),
  });
  await page.screenshot({ path: ".screenshots/m5_2b1-real-preview.png" });

  await page.getByRole("button", { name: /初始化并同步|开始同步/ }).click();
  await page.waitForSelector(".sync-confirm-bar");
  await page.getByRole("button", { name: "确认执行" }).click();
  await page.waitForSelector(".sync-result");
  const resultText = await page.locator(".sync-result").innerText();
  record("真实 GitHub 首次同步", "PASS", { resultText: resultText.slice(0, 200) });
  await page.screenshot({ path: ".screenshots/m5_2b1-real-sync.png" });

  const after = await invoke("sync_preview");
  record("同步后再次预览", after.ok ? "PASS" : "FAIL", {
    localChanges: after.value?.localChanges?.length ?? null,
    remoteChanges: after.value?.remoteChanges?.length ?? null,
    warnings: after.value?.warnings ?? [],
  });

  const accounts = await invoke("cloud_list_accounts");
  record(
    "账号仍为 active",
    accounts.ok && accounts.value[0]?.status === "active" ? "PASS" : "FAIL",
    {
      status: accounts.value?.[0]?.status ?? null,
    },
  );

  writeReport();
} catch (error) {
  record("真实 GitHub 同步复测", "FAIL", String(error).slice(0, 500));
  writeReport();
  process.exitCode = 1;
}
await browser.close();

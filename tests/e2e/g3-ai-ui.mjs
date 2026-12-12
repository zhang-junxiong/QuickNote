import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

assert.equal(process.platform, "win32");
const endpoint = new URL(process.env.QUICKNOTE_TEST_OPENAI_BASE);
assert.equal(endpoint.href, "http://127.0.0.1:18923/v1/");
const cdp = new URL(process.env.QUICKNOTE_CDP_URL ?? "http://127.0.0.1:9263");
assert.ok(["127.0.0.1", "localhost"].includes(cdp.hostname));
const appData = process.env.QUICKNOTE_APP_DATA_DIR;
assert.ok(appData && path.isAbsolute(appData), "需要使用设置了隔离 AppData 的 Windows 调试实例");
const pickerPid = process.env.QUICKNOTE_G3_PICKER_PID ?? "";
assert.match(pickerPid, /^[1-9]\d*$/, "需要传入隔离调试实例的进程 ID");
const nativePicker = fileURLToPath(new URL("g3-ai-native-picker.ps1", import.meta.url));
const runFile = promisify(execFile);

const syntheticKey = "qn-test-g3-ui-synthetic";
const noteTitle = "窗边观测记录";
const query = "紫藤雨水观察点";
const original = Buffer.from(`# ${noteTitle}\n\n${query}靠近花圃东北角。\n`, "utf8");
const after = Buffer.from(
  `${original.toString("utf8")}\n## 整理摘要\n\n记录并复核天气。\n`,
  "utf8",
);
const modelAnswer = "根据记录，观察点靠近花圃东北角。";
const privateMarker = "仅存在已排除目录中的无关合成哨兵";
const calls = [];
const denied = [];

function response(res, status, value) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

const server = http.createServer(async (req, res) => {
  try {
    assert.ok(req.headers.authorization === `Bearer ${syntheticKey}`, "模拟服务只接受本轮合成 Key");
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/responses");
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    const raw = Buffer.concat(chunks).toString("utf8");
    assert.equal(raw.includes(privateMarker), false);
    assert.equal(raw.includes(syntheticKey), false);
    const body = JSON.parse(raw);
    assert.ok(typeof body.model === "string" && body.model.startsWith("gpt-"));
    assert.equal(body.store, false);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.equal(body.text.format.type, "json_schema");
    assert.equal(body.text.format.strict, true);
    assert.equal(body.text.format.schema.additionalProperties, false);
    assert.equal(body.input.length, 1);
    assert.equal(body.input[0].role, "user");
    assert.equal(body.input[0].content[0].type, "input_text");
    const name = body.text.format.name;
    const input = JSON.parse(body.input[0].content[0].text);
    let output;
    if (name === "quicknote_organize") {
      assert.equal(input.sourceId, "note-1");
      assert.ok(Buffer.from(input.markdown, "utf8").equals(original), "只读取选中的合成原稿");
      output = {
        sourceId: input.sourceId,
        summary: "整理合成观测记录",
        markdown: after.toString("utf8"),
      };
    } else if (name === "quicknote_answer") {
      assert.equal(input.question, query);
      const evidence = input.sources.find((item) => item.excerpt.includes(query));
      assert.ok(evidence, "问答需使用授权的合成来源");
      output = { sufficient: true, answer: modelAnswer, citations: [evidence.id] };
    } else {
      throw new Error("模拟服务收到未定义的 UI 任务");
    }
    calls.push(name);
    response(res, 200, {
      model: body.model,
      status: "completed",
      usage: { input_tokens: 70, output_tokens: 60, total_tokens: 130 },
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: JSON.stringify(output) }],
        },
      ],
    });
  } catch {
    denied.push("本地模拟请求契约未通过");
    response(res, 500, { error: { code: "mock_validation_failed" } });
  }
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(Number(endpoint.port), endpoint.hostname, resolve);
});

let browser;
let page;
let workspaceId;
let cleanupKey = false;
const remoteRequests = [];

function invoke(command, args = {}) {
  return page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), {
    command,
    args,
  });
}

async function enabled(control) {
  await control.and(page.locator(":enabled")).waitFor();
}

async function pick(button, action, folderPath) {
  await button.click();
  const args = [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    nativePicker,
    "-QuickNotePid",
    pickerPid,
    "-Action",
    action,
  ];
  if (folderPath !== undefined) args.push("-FolderPath", folderPath);
  await runFile("powershell.exe", args, { timeout: 25_000, windowsHide: true });
  await enabled(button);
}

try {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "quicknote-g3-ui-"));
  const root = path.join(fixture, "工作区");
  const otherRoot = path.join(fixture, "工作区外");
  const allowedName = "允许 目录";
  const excludedName = "排除 目录";
  const excludedPath = `${allowedName}/${excludedName}`;
  const siblingName = `${allowedName}外`;
  const allowed = path.join(root, allowedName);
  const excluded = path.join(allowed, excludedName);
  const note = path.join(allowed, "观测.md");
  fs.mkdirSync(excluded, { recursive: true });
  fs.mkdirSync(otherRoot);
  fs.mkdirSync(path.join(root, siblingName));
  fs.symlinkSync(otherRoot, path.join(root, "库外联接"), "junction");
  fs.writeFileSync(note, original);
  fs.writeFileSync(path.join(excluded, "无关.md"), `# ${privateMarker}\n`);
  fs.writeFileSync(path.join(root, siblingName, "无关.md"), `# ${privateMarker}\n`);

  browser = await chromium.connectOverCDP(cdp.href);
  const context = browser.contexts()[0];
  page = context.pages().find((item) => !/external|quick-capture/.test(item.url()));
  assert.ok(page, "找不到隔离的 QuickNote 主窗口");
  page.setDefaultTimeout(15_000);
  const { configDir } = await invoke("system_health_check");
  assert.equal(fs.realpathSync(configDir), fs.realpathSync(appData), "只能操作专用 AppData 实例");
  await context.route(/^https?:\/\//, async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host.endsWith(".localhost")) {
      await route.continue();
    } else {
      remoteRequests.push(host);
      await route.abort();
    }
  });

  await invoke("workspace_set_root", { path: root });
  workspaceId = (await invoke("workspace_get_status")).id;
  const status = () => invoke("ai_status", { workspaceId });
  const initial = await status();
  assert.equal(initial.settings.enabled, false);
  assert.equal(initial.credentialConfigured, false, "仅在无现有 Key 的隔离测试进程使用此脚本");
  const starting = await invoke("ai_save_settings", {
    workspaceId,
    settings: {
      ...initial.settings,
      budget: { ...initial.settings.budget, singleMicros: 50_001, dailyMicros: 250_001 },
    },
  });
  const notesRoute = new URL(page.url());
  notesRoute.hash = "/";
  await page.goto(notesRoute.href);
  await page.reload();

  const openAi = async () => {
    await page.getByRole("button", { name: "工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI 助手", exact: true }).click();
  };
  const tab = (name) =>
    page.getByRole("navigation", { name: "AI 功能" }).getByRole("button", { name });
  const question = page.getByRole("textbox", { name: "问题或关键词" });
  const ask = page.getByRole("button", { name: "向 OpenAI 提问", exact: true });
  await openAi();
  await question.fill(query);
  assert.equal(await ask.isDisabled(), true);
  await tab("设置").click();
  await page.getByRole("heading", { name: "工作区授权与预算" }).waitFor();
  const enable = page.getByRole("checkbox", { name: "启用此工作区的 AI" });
  assert.equal(await enable.isChecked(), false);
  assert.deepEqual(calls, []);
  console.log("PASS A1-01 新工作区 Windows AI 界面默认关闭，未配置 Key，模型入口禁用");

  await enable.check();
  await page.getByRole("checkbox", { name: "证据问答" }).check();
  await page.getByRole("checkbox", { name: "笔记整理" }).check();
  const allowedFolders = page.getByRole("region", { name: "授权目录", exact: true });
  const excludedFolders = page.getByRole("region", { name: "排除目录", exact: true });
  const allowPick = allowedFolders.getByRole("button", { name: "选择授权目录" });
  const excludePick = excludedFolders.getByRole("button", { name: "选择排除目录" });
  const height = (region) =>
    region.locator(".ai-scope-box").evaluate((box) => getComputedStyle(box).height);
  assert.equal(await allowedFolders.getByRole("textbox").count(), 0);
  assert.equal(await excludedFolders.getByRole("textbox").count(), 0);
  const originalHeight = await height(allowedFolders);
  assert.equal(await height(excludedFolders), originalHeight);
  await pick(allowPick, "Select");
  await allowedFolders.getByText("工作区根目录", { exact: true }).waitFor();
  await allowedFolders.getByRole("button", { name: "移除授权目录工作区根目录" }).click();
  await pick(allowPick, "Select", allowedName);
  await pick(allowPick, "Select", allowedName);
  await pick(excludePick, "Select", excludedPath);
  const allowEntries = allowedFolders.getByRole("listitem");
  const excludeEntries = excludedFolders.getByRole("listitem");
  assert.equal(await allowEntries.count(), 1);
  assert.equal(await excludeEntries.count(), 1);
  await allowedFolders.getByText(allowedName, { exact: true }).waitFor();
  await excludedFolders.getByText(excludedPath, { exact: true }).waitFor();
  await pick(excludePick, "Cancel");
  assert.equal(await excludeEntries.count(), 1);
  assert.equal(await height(allowedFolders), originalHeight);
  assert.equal(await height(excludedFolders), originalHeight);
  console.log("PASS A1-01 Windows 原生选择根及中文空格目录，重复、移除、取消与固定列表高度通过");

  const alert = page.getByRole("alert");
  await pick(allowPick, "SelectAbsolute", otherRoot);
  await alert.filter({ hasText: "请选择当前工作区内的目录" }).waitFor();
  await pick(excludePick, "Select", "库外联接");
  await alert.waitFor();
  assert.equal(await allowEntries.count(), 1);
  assert.equal(await excludeEntries.count(), 1);
  const beforeSave = await status();
  assert.equal(beforeSave.settingsRevision, starting.settingsRevision);
  assert.deepEqual(beforeSave.settings.folders, []);
  assert.deepEqual(beforeSave.settings.exclusions, []);
  assert.deepEqual(calls, []);
  console.log("PASS A1-03 实际选择同前缀库外目录与库外联接被拒绝，保存前无授权写入和请求");

  const save = page.getByRole("button", { name: "保存工作区 AI 设置" });
  const saved = page.getByText("已保存当前工作区的 AI 设置。", { exact: true });
  const singleBudget = page.getByRole("slider", { name: "单次预算" });
  const dailyBudget = page.getByRole("slider", { name: "每日预算" });
  const monthlyBudget = page.getByRole("slider", { name: "每月预算" });
  assert.equal(await singleBudget.getAttribute("aria-valuetext"), "0.050001 美元");
  await singleBudget.press("ArrowRight");
  assert.equal(await singleBudget.getAttribute("aria-valuetext"), "0.06 美元");
  await monthlyBudget.press("ArrowRight");
  assert.equal(await monthlyBudget.getAttribute("aria-valuetext"), "2.01 美元");
  const daily = await dailyBudget.boundingBox();
  assert.ok(daily);
  await page.mouse.move(daily.x + daily.width * 0.25, daily.y + daily.height / 2);
  await page.mouse.down();
  await page.mouse.move(daily.x + daily.width * 0.6, daily.y + daily.height / 2, { steps: 5 });
  await page.mouse.up();
  const draggedDaily = Number(await dailyBudget.inputValue());
  assert.ok(draggedDaily > 400_000 && draggedDaily < 800_000 && draggedDaily % 10_000 === 0);
  await save.click();
  await saved.waitFor();
  const slidersSaved = await status();
  assert.notEqual(slidersSaved.settingsRevision, starting.settingsRevision);
  assert.deepEqual(slidersSaved.settings.budget, {
    singleMicros: 60_000,
    dailyMicros: draggedDaily,
    monthlyMicros: 2_010_000,
  });

  const precise = (label) => page.getByRole("textbox", { name: `${label}精确金额（USD）` });
  const singleExact = precise("单次预算");
  const dailyExact = precise("每日预算");
  const monthlyExact = precise("每月预算");
  await singleExact.fill("0.0612347");
  await save.click();
  await alert.filter({ hasText: "最多保留 6 位小数" }).waitFor();
  await singleExact.fill("0.061234");
  await dailyExact.fill("0.01");
  await save.click();
  await alert.filter({ hasText: "预算范围无效" }).waitFor();
  assert.equal((await status()).settingsRevision, slidersSaved.settingsRevision);
  await dailyExact.fill("0.373517");
  await monthlyExact.fill("7.000001");
  assert.equal(await monthlyBudget.getAttribute("max"), "7000001");
  await save.click();
  await saved.waitFor();
  const expectedBudget = { singleMicros: 61_234, dailyMicros: 373_517, monthlyMicros: 7_000_001 };
  assert.deepEqual((await status()).settings.budget, expectedBudget);
  await page.goto(notesRoute.href);
  await page.reload();
  await openAi();
  await tab("设置").click();
  assert.equal(await singleExact.inputValue(), "0.061234");
  assert.equal(await dailyExact.inputValue(), "0.373517");
  assert.equal(await monthlyExact.inputValue(), "7.000001");
  await allowedFolders.getByText(allowedName, { exact: true }).waitFor();
  await excludedFolders.getByText(excludedPath, { exact: true }).waitFor();
  console.log("PASS A1-02 三档滑杆和鼠标拖动生效，精确到微美元的金额重开不舍入，无效输入无写入");

  const keyInput = page.getByLabel("OpenAI API Key", { exact: true });
  await keyInput.fill(syntheticKey);
  cleanupKey = true;
  await page.getByRole("button", { name: "保存全局 Key" }).click();
  await page.getByText("已保存到 Windows 凭据管理器。", { exact: true }).waitFor();
  assert.equal(await keyInput.inputValue(), "");
  const configured = await invoke("ai_status", { workspaceId });
  assert.equal(configured.credentialConfigured, true);
  assert.equal(configured.settings.enabled, true);
  assert.deepEqual(configured.settings.folders, [allowedName]);
  assert.deepEqual(configured.settings.exclusions, [excludedPath]);
  assert.deepEqual(configured.settings.budget, expectedBudget);
  assert.deepEqual(new Set(configured.settings.tasks), new Set(["ask", "organize"]));
  assert.deepEqual(calls, []);
  console.log("PASS A1-01 Windows 设置表单保存工作区授权及全局合成 Key，输入框已清空");

  for (const relativePath of [`${excludedPath}/无关.md`, `${siblingName}/无关.md`]) {
    const code = await page.evaluate(
      async (args) => {
        try {
          await window.__TAURI_INTERNALS__.invoke("ai_organize_preview", args);
          return null;
        } catch (error) {
          return error?.code;
        }
      },
      { workspaceId, relativePath, operationId: randomUUID() },
    );
    assert.equal(code, "AI_SCOPE_DENIED");
  }
  assert.deepEqual(calls, []);
  console.log("PASS A1-03 新选择的目录规则拦截排除项和同前缀未授权目录，两条均零请求");

  await tab("整理").click();
  const target = page.getByLabel("目标笔记");
  await target.selectOption(`${allowedName}/观测.md`);
  assert.equal(await target.locator(`option[value="${excludedPath}/无关.md"]`).count(), 0);
  const generate = page.getByRole("button", { name: "生成整理候选" });
  const review = page.getByRole("dialog", { name: "审阅笔记整理差异" });
  await generate.click();
  await review.getByLabel("候选文档内容").getByText("## 整理摘要", { exact: false }).waitFor();
  assert.deepEqual(fs.readFileSync(note), original);
  await review.getByRole("button", { name: "放弃候选" }).click();
  await review.waitFor({ state: "hidden" });
  assert.deepEqual(fs.readFileSync(note), original);
  await generate.click();
  await review.getByRole("button", { name: "确认写入" }).click();
  await page.getByText("已按审阅内容写入笔记。", { exact: true }).waitFor();
  assert.deepEqual(fs.readFileSync(note), after);
  assert.deepEqual(calls, ["quicknote_organize", "quicknote_organize"]);
  console.log("PASS A2-01 Windows 逐篇 Diff、放弃零写入、显式确认才修改原稿，目标范围正确");

  await tab("问答").click();
  await question.fill(query);
  await page.getByRole("button", { name: "本地检索", exact: true }).click();
  await page.getByText(/授权范围内暂无可用 Wiki/).waitFor();
  assert.equal(await page.getByRole("link", { name: "前往 Wiki" }).getAttribute("href"), "#/wiki");
  await page.getByRole("button", { name: "检索原始笔记", exact: true }).click();
  const citations = page.getByRole("list", { name: "已核对的证据" });
  const source = citations.getByRole("button", { name: new RegExp(noteTitle) });
  await source.waitFor();
  assert.deepEqual(calls, ["quicknote_organize", "quicknote_organize"]);
  await ask.click();
  await page.getByRole("button", { name: "用原始笔记问答", exact: true }).click();
  await page.getByText(modelAnswer, { exact: true }).waitFor();
  assert.deepEqual(calls, ["quicknote_organize", "quicknote_organize", "quicknote_answer"]);
  await source.click();
  await page.waitForURL((url) => url.hash === "#/" || url.hash.startsWith("#/?"));
  await page.locator(".cm-content").filter({ hasText: query }).first().waitFor();
  assert.deepEqual(denied, []);
  assert.deepEqual(remoteRequests, []);
  console.log("PASS A5-01 Windows 无 Wiki 两个入口、本地原稿检索零出网、合成问答引用可跳转原文");

  await openAi();
  await tab("设置").click();
  const clear = page.getByRole("button", { name: "清除全局 Key", exact: true });
  await enabled(clear);
  await clear.click();
  await page
    .getByRole("dialog", { name: "确认清除全局 Key" })
    .getByRole("button", { name: "确认", exact: true })
    .click();
  await page.getByText("尚未配置。", { exact: true }).waitFor();
  const final = await invoke("ai_status", { workspaceId });
  assert.equal(final.settings.enabled, true);
  assert.equal(final.credentialConfigured, false);
  cleanupKey = false;
  console.log("PASS A6-01 Windows 清除本轮合成 Key，保留工作区授权与预算");
} finally {
  try {
    if (cleanupKey && browser?.isConnected()) {
      await invoke("ai_delete_key");
      assert.equal((await invoke("ai_status", { workspaceId })).credentialConfigured, false);
    }
  } finally {
    try {
      if (browser?.isConnected()) await browser.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

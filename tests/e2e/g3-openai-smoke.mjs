import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const BUDGET = 50_000;
const NOTE =
  "# 观察记录\n\n星期二 9 点记录青蛙，观察到三只。\n\n天气是晴天。\n\n星期二的数量是三只。\n";
const RELATIVE_NOTE = "烟测记录.md";

class SmokeFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireTest(condition, code) {
  if (!condition) throw new SmokeFailure(code);
}

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    Boolean(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function testEnvironment() {
  requireTest(process.env.QUICKNOTE_G3_REAL_AUTHORIZED === "1", "REAL_AUTHORIZATION_REQUIRED");
  requireTest(process.platform === "win32", "WINDOWS_REQUIRED");
  requireTest(!("QUICKNOTE_TEST_OPENAI_BASE" in process.env), "MOCK_OVERRIDE_PRESENT");
  const endpoint = process.env.QUICKNOTE_CDP_URL ?? "";
  requireTest(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(endpoint), "LOOPBACK_CDP_REQUIRED");
  const rootInput = process.env.QUICKNOTE_G3_REAL_ROOT ?? "";
  requireTest(path.isAbsolute(rootInput), "ISOLATED_ROOT_REQUIRED");
  const root = fs.realpathSync(rootInput);
  requireTest(within(fs.realpathSync(os.tmpdir()), root), "TEMPORARY_ROOT_REQUIRED");
  const config = fs.realpathSync(process.env.QUICKNOTE_CONFIG_DIR ?? "");
  const fixtures = fs.realpathSync(path.join(root, "fixtures"));
  const webview = fs.realpathSync(process.env.WEBVIEW2_USER_DATA_FOLDER ?? "");
  requireTest(
    path.relative(root, config) === "appdata" &&
      path.relative(root, fixtures) === "fixtures" &&
      path.relative(root, webview) === "webview",
    "ISOLATED_DIRECTORIES_REQUIRED",
  );
  return { endpoint, root, config, fixtures };
}

async function command(page, name, args = {}) {
  const result = await page.evaluate(
    async ({ name, args }) => {
      try {
        return { data: await window.__TAURI_INTERNALS__.invoke(name, args) };
      } catch (error) {
        const code =
          typeof error?.code === "string" && /^[A-Z_]{3,48}$/.test(error.code)
            ? error.code
            : "IPC_FAILURE";
        return { code };
      }
    },
    { name, args },
  );
  if (result.code) throw new SmokeFailure(result.code);
  return result.data;
}

function assertIsolatedRegistry(rows, config, fixtures) {
  const registry = JSON.parse(fs.readFileSync(path.join(config, "workspaces.json"), "utf8"));
  const registered = registry.workspaces;
  requireTest(
    rows.length === registered.length &&
      rows.length > 0 &&
      rows.every(
        (item) =>
          within(fixtures, fs.realpathSync(item.root)) &&
          registered.some((entry) => entry.id === item.id),
      ),
    "USE_ISOLATED_QUICKNOTE_INSTANCE",
  );
}

function reportUsage(endpoint, model, before, after) {
  requireTest(
    after.monthMicros > before.monthMicros &&
      after.monthMicros <= BUDGET &&
      after.reservedMicros === 0 &&
      after.unknownMicros === 0,
    "USAGE_NOT_SETTLED",
  );
  console.log(
    JSON.stringify({
      status: "PASS",
      endpoint: `https://api.openai.com/v1/${endpoint}`,
      model,
      requestMicros: after.monthMicros - before.monthMicros,
      monthMicros: after.monthMicros,
    }),
  );
}

async function smoke() {
  const { endpoint, root, config, fixtures } = testEnvironment();
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 10_000 });
  try {
    const pages = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter(
        (page) =>
          /^http:\/\/(?:localhost|127\.0\.0\.1):1420\//.test(page.url()) &&
          !/quick-capture|external/.test(page.url()),
      );
    requireTest(pages.length === 1, "ISOLATED_MAIN_WINDOW_REQUIRED");
    const [page] = pages;
    const original = await command(page, "workspace_get_status");
    assertIsolatedRegistry(await command(page, "workspace_list"), config, fixtures);
    const initial = await command(page, "ai_status", { workspaceId: original.id });
    requireTest(initial.credentialConfigured, "OPENAI_KEY_NOT_CONFIGURED");

    // This marker reserves the human authorization in the isolated test directory for one run.
    try {
      fs.writeFileSync(path.join(root, "real-openai-smoke.started"), "", { flag: "wx" });
    } catch (error) {
      if (error.code === "EEXIST") throw new SmokeFailure("TEST_AUTHORIZATION_ALREADY_USED");
      throw error;
    }

    const syntheticRoot = fs.mkdtempSync(path.join(fixtures, "openai-"));
    const note = path.join(syntheticRoot, RELATIVE_NOTE);
    fs.writeFileSync(note, NOTE, { flag: "wx" });
    const { id: workspaceId } = await command(page, "workspace_add_root", { path: syntheticRoot });
    requireTest(workspaceId && workspaceId !== original.id, "FRESH_WORKSPACE_REQUIRED");
    assertIsolatedRegistry(await command(page, "workspace_list"), config, fixtures);
    const settings = {
      enabled: true,
      folders: [""],
      exclusions: [],
      tasks: ["index", "organize"],
      budget: { singleMicros: BUDGET, dailyMicros: BUDGET, monthlyMicros: BUDGET },
    };
    const status = () => command(page, "ai_status", { workspaceId });
    let preview;
    try {
      const baseline = await command(page, "ai_save_settings", { workspaceId, settings });
      requireTest(
        baseline.credentialConfigured && baseline.usage.monthMicros === 0,
        "FRESH_BUDGET_REQUIRED",
      );
      const plan = await command(page, "ai_index_plan", { workspaceId });
      requireTest(
        plan.fragments === 1 && plan.paths.length === 1 && plan.paths[0] === RELATIVE_NOTE,
        "SYNTHETIC_SCOPE_MISMATCH",
      );
      const indexed = await command(page, "ai_index_rebuild", {
        workspaceId,
        operationId: randomUUID(),
        expectedRevision: plan.revision,
      });
      requireTest(indexed === 1, "SYNTHETIC_INDEX_MISMATCH");
      const afterEmbedding = (await status()).usage;
      reportUsage("embeddings", "text-embedding-3-small", baseline.usage, afterEmbedding);

      preview = await command(page, "ai_organize_preview", {
        workspaceId,
        relativePath: RELATIVE_NOTE,
        operationId: randomUUID(),
      });
      requireTest(
        preview.before === NOTE && preview.after.length > 0,
        "SYNTHETIC_PREVIEW_MISMATCH",
      );
      requireTest(fs.readFileSync(note, "utf8") === NOTE, "SYNTHETIC_SOURCE_CHANGED");
      reportUsage("responses", "gpt-5.4-mini-2026-03-17", afterEmbedding, (await status()).usage);
    } finally {
      try {
        if (preview) {
          await command(page, "ai_organize_discard", {
            workspaceId,
            id: preview.id,
            reviewRevision: preview.reviewRevision,
          });
        }
      } finally {
        const disabled = await command(page, "ai_save_settings", {
          workspaceId,
          settings: { ...settings, enabled: false },
        });
        console.log(
          JSON.stringify({
            status: "DISABLED",
            monthMicros: disabled.usage.monthMicros,
            unknownMicros: disabled.usage.unknownMicros,
          }),
        );
      }
    }
  } finally {
    await browser.close();
  }
}

try {
  await smoke();
} catch (error) {
  // Never echo return payloads, provider diagnostics, filesystem paths or credential data.
  const code = error instanceof SmokeFailure ? error.code : "ISOLATED_RUNNER_FAILURE";
  console.error(JSON.stringify({ status: "FAIL", code }));
  process.exitCode = 1;
}

import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const ARTIFACTS = path.resolve(process.cwd(), "artifacts");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
const page = browser.contexts()[0].pages().find((p) => p.url().includes("localhost:1440"));
if (!page) throw new Error("0.6 page not found");
page.setDefaultTimeout(45000);
page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack || String(e)).slice(0, 600)));
const report = {};

await page.getByRole("button", { name: /3 图片 Widget/ }).click();
await page.waitForTimeout(700);

const workspace = (await page.locator(".meta code").innerText()).trim();
report.workspace = workspace;

// 1) 通过 Tauri 事件模拟原生 DragDrop::Drop -> file-drop
const dropSource = path.join(workspace, "drop-source.png");
report.dropSourceExists = fs.existsSync(dropSource);
const docBeforeDrop = await page.evaluate(() => window.__cmView?.state.doc.toString() ?? "");
const emitResult = await page.evaluate(async (source) => {
  try {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
      event: "file-drop",
      payload: [source],
    });
    return "emitted";
  } catch (err) {
    return `error: ${String(err)}`;
  }
}, dropSource);
await page.waitForTimeout(2500);
const docAfterDrop = await page.evaluate(() => window.__cmView?.state.doc.toString() ?? "");
report.dragDrop = {
  emit: emitResult,
  docChanged: docBeforeDrop !== docAfterDrop,
  insertedRef: (docAfterDrop.match(/!\[\]\(assets\/images\/[^)]+\)/g) ?? []).slice(-2),
  assetRows: await page.locator(".panel table.grid tbody tr").allInnerTexts().catch(() => []),
};

// 2) 资源协议边界：200 / 403 / 403 / 404
const assets = await page.locator(".panel table.grid tbody tr td code").allInnerTexts().catch(() => []);
const validAsset = assets.find((a) => a.endsWith(".png")) ?? "";
report.protocolValidAsset = validAsset;
const probes = [
  { name: "valid", url: `http://qnasset.localhost/${validAsset}` },
  { name: "traversal", url: "http://qnasset.localhost/%2E%2E%2Fsecret.png" },
  { name: "absolute", url: "http://qnasset.localhost/C%3A%5CWindows%5Cwin.ini" },
  { name: "missing", url: "http://qnasset.localhost/assets/images/not-exist.png" },
];
const responses = [];
page.on("response", (res) => {
  if (res.url().includes("qnasset.localhost")) {
    responses.push({ url: res.url(), status: res.status(), type: res.headers()["content-type"] ?? "" });
  }
});
await page.evaluate(async (probes) => {
  const host = document.createElement("div");
  host.id = "protocol-probes";
  document.body.appendChild(host);
  for (const probe of probes) {
    const img = document.createElement("img");
    img.src = probe.url;
    img.width = 4;
    host.appendChild(img);
  }
  await new Promise((r) => setTimeout(r, 2500));
}, probes);
report.protocolResponses = responses;

// 3) 图片尺寸信息来自 Rust 侧 asset_stat
report.assetStats = await page.locator(".panel table.grid tbody tr").allInnerTexts().catch(() => []);

await page.screenshot({ path: path.join(ARTIFACTS, "11-image-drop.png") });
fs.writeFileSync(path.join(ARTIFACTS, "extra-drive.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();

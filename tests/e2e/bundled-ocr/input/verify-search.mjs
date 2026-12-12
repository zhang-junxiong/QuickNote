import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [workspace, output, port] = process.argv.slice(2);
const evidence = { workspace, cases: [], status: "FAIL" };
let socket;
let nextId = 0;
const pending = new Map();
async function until(read, label, timeout = 45000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await delay(250);
  }
  throw new Error(label + (last ? " — " + last.message : ""));
}
function cdp(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("CDP timeout: " + method));
    }, 20000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(method + ": " + message.error.message));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function js(fn, ...args) {
  const result = await cdp("Runtime.evaluate", {
    expression: "(" + fn.toString() + ")(..." + JSON.stringify(args) + ")",
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function screenshot(name) {
  const result = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(output, name), Buffer.from(result.data, "base64"));
}
async function search(term, filename, note, expectedImage) {
  await until(
    () =>
      js(() => {
        const actions = document.querySelector('button[aria-label="列表操作"]');
        if (!actions || actions.disabled || !actions.getClientRects().length) return false;
        if (actions.getAttribute("aria-expanded") !== "true") actions.click();
        return true;
      }),
    "open note list actions",
  );
  await until(
    () =>
      js(() => {
        const b = [...document.querySelectorAll("button")].find(
          (e) =>
            e.textContent.trim() === "搜索截图文字" && !e.disabled && e.getClientRects().length,
        );
        if (!b) return false;
        b.click();
        return true;
      }),
    "open screenshot search",
  );
  await until(
    () =>
      js((query) => {
        const d = document.querySelector("[role=dialog]");
        const field = d?.querySelector("input");
        if (!field) return false;
        field.value = query;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      }, term),
    "input screenshot query",
  );
  await until(
    () =>
      js(() => {
        const btn = document.querySelector("[role=dialog] button[type=submit]");
        if (!btn || btn.disabled) return false;
        btn.click();
        return true;
      }),
    "start manual OCR",
  );
  const result = await until(
    () =>
      js(
        (target, word) => {
          const d = document.querySelector("[role=dialog]");
          const status = d?.querySelector("[aria-live]")?.textContent.trim() || "";
          const hit = [...(d?.querySelectorAll(".results button") ?? [])].find(
            (x) =>
              x.textContent.includes(target) &&
              x.textContent.toLowerCase().includes(word.toLowerCase()),
          );
          if (!hit || !status.includes("搜索完成")) return null;
          return { result: hit.innerText, status };
        },
        filename,
        term,
      ),
    "missing result " + term,
  );
  assert.match(result.status, /内置 OCR/);
  await screenshot("result-" + (evidence.cases.length + 1) + ".png");
  const diagnostic = await js(
    async (id, root, query) => {
      const response = await window.__TAURI_INTERNALS__.invoke("screenshot_search", {
        workspaceId: id,
        expectedWorkspaceRoot: root,
        query,
        cursor: null,
      });
      return {
        bundled: response.bundled,
        languages: response.languages,
        checked: response.checked,
        skipped: response.skipped,
      };
    },
    evidence.workspaceId,
    workspace,
    term,
  );
  assert.equal(diagnostic.bundled, true);
  assert.equal(diagnostic.languages, "chi_sim+eng");
  assert.equal(diagnostic.skipped, 0);
  await js((target) => {
    const hit = [...document.querySelectorAll("[role=dialog] .results button")].find((x) =>
      x.textContent.includes(target),
    );
    if (!hit) throw new Error("Missing result button");
    hit.click();
  }, filename);
  const selection = await until(
    () =>
      js(
        (target, image) => {
          const view = document.querySelector(".cm-content")?.cmTile?.root?.view;
          if (!view || !view.state.doc.toString().includes(target)) return false;
          const sel = view.state.selection.main;
          const text = view.state.sliceDoc(sel.from, sel.to);
          return text === image ? { text, from: sel.from, to: sel.to } : false;
        },
        note,
        expectedImage,
      ),
    "original image selection " + term,
  );
  evidence.cases.push({ query: term, filename, ...result, diagnostic, selection });
}
try {
  const tab = await until(
    async () => {
      const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      return pages.find((p) => p.type === "page" && /(?:tauri\.localhost|^tauri:)/i.test(p.url));
    },
    "installed UI did not open",
    90000,
  );
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const send = pending.get(message.id);
    if (send) {
      pending.delete(message.id);
      send(message);
    }
  };
  await cdp("Page.enable");
  await until(() => js(() => !!window.__TAURI_INTERNALS__), "Tauri IPC readiness");
  const added = await js(
    async (root) => window.__TAURI_INTERNALS__.invoke("workspace_add_root", { path: root }),
    workspace,
  );
  assert.ok(added.id);
  evidence.workspaceId = added.id;
  await cdp("Page.reload", { ignoreCache: true });
  await until(
    () =>
      js(async (root) => {
        if (!window.__TAURI_INTERNALS__) return false;
        const status = await window.__TAURI_INTERNALS__.invoke("workspace_get_status");
        return status.configured && status.root?.toLowerCase() === root.toLowerCase();
      }, workspace),
    "reopen fixture workspace",
  );
  await search("QN7429", "report.png", "合成错误记录", "![截图](../assets/report.png)");
  await search("设备", "model.jpg", "合成型号记录", "![截图](../assets/model.jpg)");
  await screenshot("last-source.png");
  evidence.status = "PASS";
} catch (e) {
  evidence.reason = String(e.stack ?? e);
  if (socket?.readyState === WebSocket.OPEN) {
    try {
      await screenshot("failure.png");
    } catch {}
    try {
      evidence.alert = await js(() => document.querySelector("[role=alert]")?.textContent || "");
    } catch {}
  }
  process.exitCode = 1;
} finally {
  socket?.close();
  await writeFile(path.join(output, "ocr-ui.json"), JSON.stringify(evidence, null, 2));
}

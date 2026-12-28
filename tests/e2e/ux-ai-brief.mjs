import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { desktop } from "./ux-desktop.mjs";

// Only the debug-only, per-profile test vault accepts this synthetic value.
const marker = "qn-test-" + randomUUID(),
  requests = [];
let rejected = false;
const mock = http.createServer(async (req, res) => {
  try {
    assert.ok(req.headers.authorization === "Bearer " + marker && req.url === "/v1/responses");
    const raw = [];
    for await (const c of req) raw.push(c);
    const body = JSON.parse(Buffer.concat(raw).toString("utf8"));
    assert.equal(body.store, false);
    assert.equal(body.text.format.name, "quicknote_brief");
    const payload = body.input[0].content[0].text;
    const input = JSON.parse(payload);
    assert.equal(input.sources.length, 2);
    assert.ok(
      !payload.includes("未授权样本") && !payload.includes(".md") && !payload.includes("https://"),
    );
    requests.push(input.sources.length);
    const result = {
      items: [{ category: "记录事实", text: "本地模拟的复核结果", sources: [1, 2] }],
    };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        model: body.model,
        status: "completed",
        usage: { input_tokens: 70, output_tokens: 60, total_tokens: 130 },
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: JSON.stringify(result) }],
          },
        ],
      }),
    );
  } catch {
    rejected = true;
    res.writeHead(400);
    res.end();
  }
});
await new Promise((ok, bad) => {
  mock.once("error", bad);
  mock.listen(18923, "127.0.0.1", ok);
});
try {
  await desktop(
    "ai-brief",
    ({ root }) => {
      fs.mkdirSync(path.join(root, "授权"));
      fs.writeFileSync(
        path.join(root, "授权", "第一次.md"),
        "# 机器 A\n测试项目一\n[内部链接](https://example.invalid/)",
      );
      fs.writeFileSync(path.join(root, "授权", "第二次.md"), "# 机器 B\n复测项目二");
      fs.writeFileSync(path.join(root, "其他.md"), "未授权样本");
    },
    async ({ page, qa, root, invoke, status, pass }) => {
      const body = () => page.getByLabel("汇总草稿");
      const button = (name) => page.getByRole("button", { name, exact: true });
      const id = status.id,
        initial = await invoke("ai_status", { workspaceId: id });
      assert.equal(initial.credentialConfigured, false);
      const state = async (enabled) =>
        invoke("ai_save_settings", {
          workspaceId: id,
          settings: { ...initial.settings, enabled, folders: ["授权"], tasks: ["ask"] },
        });
      const one = path.join(root, "授权", "第一次.md"),
        two = path.join(root, "授权", "第二次.md");
      const open = async () => {
        await button("工具").click();
        await page.getByRole("menuitem", { name: "AI 助手" }).click();
        await button("多笔记汇总").click();
        assert.equal(await page.getByLabel("其他.md").count(), 0);
        await page.getByLabel(/第一次.md/).check();
        await page.getByLabel(/第二次.md/).check();
        await button("本机预览").click();
        await page.getByRole("region", { name: "汇总预览" }).waitFor();
      };
      await page.locator(".tree-note").first().waitFor();
      await state(false);
      await open();
      assert.ok((await body().inputValue()).includes("复测项目二"));
      assert.equal(await button("用 OpenAI 汇总…").count(), 0);
      await button("保存为新笔记…").click();
      await button("取消").click();
      await page.locator(".dialog-overlay").waitFor({ state: "detached" });
      assert.equal(requests.length, 0);
      assert.ok(!fs.existsSync(path.join(root, "项目交接记录.md")));
      await page.getByRole("link", { name: "笔记", exact: true }).click();
      pass("未启用 AI 仅本机摘录，未授权文件不可选，取消不创建笔记");
      await state(true);
      try {
        await invoke("ai_set_key", { key: marker });
        await button("工具").click();
        await page.getByRole("menuitem", { name: "AI 助手" }).click();
        await page.locator(".ai-tabs").getByText("设置", { exact: true }).click();
        const budget = page.getByLabel("单次预算精确金额（USD）", { exact: true });
        const prior = await budget.inputValue();
        await budget.fill(prior === "0.03" ? "0.04" : "0.03");
        await button("问答").click();
        await page.locator(".ai-page textarea").fill("复测项目");
        assert.ok(await button("向 OpenAI 提问").isDisabled());
        assert.ok(await button("本地检索").isEnabled());
        await button("多笔记汇总").click();
        assert.equal(await button("用 OpenAI 汇总…").count(), 0);
        await button("核对设置").click();
        await button("恢复已保存设置").click();
        assert.equal(await budget.inputValue(), prior);
        await button("问答").click();
        assert.ok(await button("向 OpenAI 提问").isEnabled());
        assert.equal(requests.length, 0);
        pass("未保存预算阻止发送并保留本地检索，恢复已保存设置后重新允许明确提问");
        await page.getByRole("link", { name: "笔记", exact: true }).click();
        await open();
        await button("用 OpenAI 汇总…").click();
        await button("取消").click();
        await page.locator(".dialog-overlay").waitFor({ state: "detached" });
        assert.equal(requests.length, 0);
        await button("用 OpenAI 汇总…").click();
        fs.appendFileSync(two, "\n已变化");
        await page
          .getByRole("dialog", { name: "确认发送摘录", exact: true })
          .getByRole("button", { name: "确认发送", exact: true })
          .click();
        await page.getByText(/来源有变化/).waitFor();
        await page.locator(".dialog-overlay").waitFor({ state: "detached" });
        assert.equal(requests.length, 0);
        await button("本机预览").click();
        await button("用 OpenAI 汇总…").click();
        await page
          .getByRole("dialog", { name: "确认发送摘录", exact: true })
          .getByRole("button", { name: "确认发送", exact: true })
          .click();
        await page.waitForFunction(() =>
          document
            .querySelector('textarea[aria-label="汇总草稿"]')
            ?.value.includes("本地模拟的复核结果"),
        );
        assert.deepEqual(requests, [2]);
        assert.equal(rejected, false);
        const current = await body().inputValue();
        assert.ok(current.includes("来源 1") && current.includes("来源 2"));
        await page.locator(".dialog-overlay").waitFor({ state: "detached" });
        await page.screenshot({ path: path.join(qa, "brief.png") });
        const originals = [fs.readFileSync(one, "utf8"), fs.readFileSync(two, "utf8")];
        await button("保存为新笔记…").click();
        await button("确认创建").click();
        await page.locator(".cm-content").waitFor();
        assert.equal(fs.readFileSync(path.join(root, "项目交接记录.md"), "utf8"), current);
        assert.deepEqual([fs.readFileSync(one, "utf8"), fs.readFileSync(two, "utf8")], originals);
        pass("变更使预览失效，确认仅发送所选摘录，真实落盘新稿且来源不变");
      } finally {
        if ((await invoke("ai_status", { workspaceId: id })).credentialConfigured)
          await invoke("ai_delete_key");
      }
    },
  );
} finally {
  mock.closeAllConnections();
  mock.close();
}

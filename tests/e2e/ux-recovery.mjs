import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { desktop } from "./ux-desktop.mjs";

const target = "测试.md",
  missing = "已移走.md",
  normal = "普通恢复.md";
const pending = "仅存在于恢复区的文字";
await desktop(
  "drafts",
  ({ root }) => {
    for (const file of [target, missing, normal])
      fs.writeFileSync(path.join(root, file), "合成原稿");
  },
  async ({ root, page, status, pass, invoke, quit, launch }) => {
    const call = (command, relativePath, args = {}) =>
      invoke(command, { workspaceId: status.id, relativePath, ...args });
    const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = async (name) => {
      await page.locator('.tree-note[title="' + name + '"]').click();
      await button("恢复草稿").waitFor();
    };
    const seed = async (relativePath, content) => {
      const baseRevision = (await call("note_read", relativePath)).revision;
      await call("recovery_put", relativePath, { content, baseRevision });
    };
    const dialog = () => page.getByRole("dialog", { name: "核对恢复草稿" });
    await page.locator(".tree-note").first().waitFor();
    await seed(target, pending);
    await open(target);
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("额外输入");
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.textContent.includes("已保存"),
    );
    assert.ok(read(target).includes("额外输入"));
    assert.equal((await call("recovery_get", target)).content, pending);
    await quit();
    ({ page, invoke } = await launch());
    await open(target);
    await button("恢复草稿").click();
    await dialog()
      .getByText(/原文版本已变化/)
      .waitFor();
    assert.equal(await dialog().getByRole("button", { name: "恢复到原笔记" }).count(), 0);
    assert.equal(await dialog().getByLabel("恢复草稿全文").inputValue(), pending);
    await button("取消").click();
    await dialog().waitFor({ state: "hidden" });
    assert.ok(read(target).includes("额外输入"));
    pass("待恢复的文字与后续新编辑可同时跨重启保留，分叉不能直接覆盖");
    await seed(normal, "同版恢复");
    await open(normal);
    await button("恢复草稿").click();
    await button("恢复到原笔记").click();
    await dialog().waitFor({ state: "hidden" });
    assert.equal(read(normal), "同版恢复");
    assert.equal(await call("recovery_get", normal), null);
    pass("同一修订预览并确认后写回，只清理对应草稿");
    const longText = pending.repeat(40) + "全文末尾";
    await seed(missing, longText);
    fs.renameSync(path.join(root, missing), path.join(root, "移动后.md"));
    await page.locator(".sidebar").getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: /恢复中心/ }).click();
    const row = page.locator(".recovery-item").filter({ hasText: missing });
    await row.getByRole("button", { name: "恢复", exact: true }).click();
    await dialog().getByRole("alert").waitFor();
    assert.equal(await dialog().getByLabel("恢复草稿全文").inputValue(), longText);
    assert.ok(await button("另存为副本…").isEnabled());
    await button("取消").click();
    await dialog().waitFor({ state: "hidden" });
    await row.getByRole("button", { name: "删除", exact: true }).click();
    await button("取消").click();
    assert.equal((await call("recovery_get", missing)).content, longText);
    await row.getByRole("button", { name: "删除", exact: true }).click();
    await button("确认删除草稿").click();
    await row.waitFor({ state: "hidden" });
    assert.equal(await call("recovery_get", missing), null);
    assert.equal((await call("recovery_get", target)).content, pending);
    pass("缺源仍可查看全文、另存或取消，确认删除只影响这一份");
  },
);

// Exercise the actual autosave writer and an external edit, in addition to the
// seeded legacy-draft cases. Wait for disk/IPC state, never a fixed save delay.
await desktop(
  "drafts-conflict",
  ({ root, config }) => {
    config.noteListCollapsed = true;
    fs.writeFileSync(path.join(root, target), "初稿");
  },
  async ({ page, invoke, root, status, pass, launch, quit }) => {
    const file = path.join(root, target);
    const input = {
      workspaceId: status.id,
      expectedWorkspaceRoot: status.root,
      relativePath: target,
    };
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = async () => {
      await page.locator('.tree-note[title="' + target + '"]').click();
      await page.locator(".cm-content").waitFor();
    };
    const type = async (text) => {
      await page.locator(".cm-content").focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(text);
    };
    const restart = async () => {
      await quit();
      const next = await launch();
      assert.equal(next.status.id, status.id);
      ({ page, invoke } = next);
      await open();
      await button("恢复草稿").waitFor();
    };
    const draft = () => invoke("recovery_get", { relativePath: target, workspaceId: status.id });
    const disk = () => fs.readFileSync(file, "utf8");

    await page.locator(".tree-note").first().waitFor();
    if (await button("不再提示").isVisible()) await button("不再提示").click();
    await open();
    await type("第一段");
    fs.writeFileSync(file, "外部版本");
    await button("载入磁盘版本").waitFor();
    await type("冲突后的续写");
    const expected = "初稿第一段冲突后的续写";
    await page.waitForFunction(
      async ({ key, expected }) => {
        const draft = await window.__TAURI_INTERNALS__.invoke("recovery_get", key);
        return draft?.content === expected;
      },
      { key: { relativePath: target, workspaceId: status.id }, expected },
    );
    await button("载入磁盘版本").click();
    await page.locator(".cm-content").filter({ hasText: "外部版本" }).waitFor();
    assert.equal((await draft()).content, expected);
    await restart();
    await type("后来的输入");
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.textContent.includes("已保存"),
    );
    assert.equal(disk(), "外部版本后来的输入");
    assert.equal((await draft()).content, expected);
    const versions = await invoke("note_history_list", { input });
    const history = await Promise.all(
      versions.map(async ({ id }) => (await invoke("note_history_read", { input, id })).content),
    );
    assert.ok(history.includes("外部版本"));
    await restart();
    assert.equal(disk(), "外部版本后来的输入");
    assert.equal((await draft()).content, expected);
    pass("真实冲突后续写，载入磁盘版本与两次重启后，待处理草稿、最新正文和历史版本分别可取");
  },
);

import { desktop } from "./ux-desktop.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

await desktop(
  "search-inbox",
  ({ root, config }) => {
    config.noteListCollapsed = false;
    fs.mkdirSync(path.join(root, "Inbox"));
    fs.mkdirSync(path.join(root, "InboxOld"));
    fs.writeFileSync(path.join(root, "Inbox", "待整理.md"), "# 安排\n蓝桥交付定在周五。");
    fs.writeFileSync(path.join(root, "InboxOld", "旧文.md"), "# 归档");
    for (let i = 0; i < 81; i++)
      fs.writeFileSync(path.join(root, "蓝桥交付-" + i + ".md"), "无关正文");
  },
  async ({ page, pass }) => {
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const list = page.locator("#note-list");
    await page.locator(".tree-note").first().waitFor();
    if (await btn("不再提示").isVisible()) await btn("不再提示").click();
    await page.keyboard.press("Control+p");
    await btn("正文").click();
    await page.locator(".quick-open-input").fill("蓝桥交付");
    await page.getByRole("option", { name: /周五/ }).waitFor();
    assert.equal(await page.locator("#quick-open-results [role=option]").count(), 1);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.keyboard.press("Control+Shift+f");
    const field = list.locator("input[type=search]");
    await field.fill("蓝桥交付");
    await btn("加载更多结果").click();
    await list.locator(".note-item").filter({ hasText: "周五" }).waitFor();
    assert.equal(await list.locator(".note-item").count(), 82);
    pass("81 条纯标题匹配不遮挡正文，混合搜索能分页找到结果");
    await page.keyboard.press("Control+,");
    await page.getByRole("link", { name: "返回主窗口" }).click();
    await field.waitFor();
    assert.equal(await field.inputValue(), "蓝桥交付");
    await btn("清空搜索").click();
    await page.locator(".sidebar").getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: /收件箱待整理/ }).click();
    await list.getByRole("heading", { name: "收件箱待整理" }).waitFor();
    assert.equal(await list.locator(".note-item").count(), 1);
    await list.locator(".note-item").first().click();
    await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
    await page.locator('.sidebar [title="最近打开"]').click();
    await list.locator(".note-item").filter({ hasText: "待整理.md" }).waitFor();
    pass("设置往返恢复搜索条件，Inbox 路径边界、打开焦点和最近记录一致");
  },
);

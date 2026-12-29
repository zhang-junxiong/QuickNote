import { desktop } from "./ux-desktop.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

await desktop(
  "first-steps",
  ({ config }) => {
    config.workspaceRoot = null;
    config.noteListCollapsed = true;
  },
  async ({ root, page, invoke, qa, quit, launch }) => {
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const report = [];
    const opened = async () => {
      await page.getByRole("heading", { name: "从一个文件夹开始" }).waitFor();
    };
    await opened();
    for (const [width, height, theme] of [
      [1280, 800, "light"],
      [800, 600, "dark"],
      [390, 640, "light"],
      [390, 540, "dark"],
      [1180, 760, "light"],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await btn("选择本地文件夹").focus();
      await page.evaluate(
        () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
      );
      const body = page.locator(".start-page");
      assert(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      const rect = await btn("选择本地文件夹").boundingBox();
      assert(rect && rect.y >= 0 && rect.y + rect.height <= height);
      await page.screenshot({ path: path.join(qa, "welcome-" + width + "-" + theme + ".png") });
      for (const value of ["import", "backup"])
        assert.equal(
          await page.locator('.start-choices a[href="#/workspaces?tab=' + value + '"]').count(),
          1,
        );
      assert.equal(await page.locator('.start-choices a[href="#/sync?tab=open"]').count(), 1);
      report.push([width, theme]);
    }
    assert.equal(fs.readdirSync(root).length, 0);
    await page.locator('.start-choices a[href="#/workspaces?tab=import"]').click();
    await btn("选择 Obsidian 库…").waitFor();
    await page.getByRole("link", { name: "返回笔记" }).click();
    await opened();
    await btn("选择本地文件夹").click();
    const confirmation = page.getByRole("dialog", { name: "确认笔记根目录" });
    await confirmation.waitFor();
    await btn("取消").click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal((await invoke("workspace_list")).length, 0);
    assert.equal(fs.readdirSync(root).length, 0);
    console.log("PASS 首次使用、深浅色、窄窗、Obsidian 入口和取消零写入", report.length);
    await btn("选择本地文件夹").click();
    await btn("使用此文件夹").click();
    await page.locator("#note-editor").getByRole("button", { name: "新建第一篇笔记" }).click();
    await page.locator("#create-note-form input[type=text]").fill("开始体验");
    await page.locator('button[form="create-note-form"]').click();
    await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
    await page.keyboard.insertText("第一段中文。");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.innerText.includes("已保存"),
    );
    const list = await invoke("note_list", {
      workspaceId: (await invoke("workspace_get_status")).id,
    });
    assert.equal(list.length, 1);
    assert.ok(
      fs.readFileSync(path.join(root, list[0].relativePath), "utf8").includes("第一段中文。"),
    );
    await quit();
    ({ page, invoke } = await launch());
    await page.locator(".tree-note").first().waitFor();
    assert.equal(await page.locator(".start-page").count(), 0);
    console.log("PASS 确认新库后写第一篇笔记，重启回到原库");
    await quit();
    const moved = root + "-已移动";
    fs.renameSync(root, moved);
    ({ page, invoke } = await launch());
    await page.getByRole("heading", { name: "重新找到你的笔记" }).waitFor();
    assert(!fs.existsSync(root));
    assert(fs.existsSync(path.join(moved, list[0].relativePath)));
    console.log("PASS 原库失效时提示重新定位，保留原文且未重建旧目录");
  },
);

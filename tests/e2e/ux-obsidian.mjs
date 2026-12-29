import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

const home = "收件箱/首页.md",
  target = "项目/路线.md",
  picture = "附件/样 本.png";
const md = "# 首页\n\n[[路线#车票|乘车安排]]\n\n![[样 本.png]]\n\n[[同名]]\n\n`[[示例]]`\n";
const contents = {
  [home]: md,
  [target]: "# 路线\n\n" + "车站周边介绍。\n\n".repeat(64) + "## 车票\n\n上午去南站。",
  [picture]: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Aad0AAAAASUVORK5CYII=",
    "base64",
  ),
  "甲/同名.md": "A",
  "乙/同名.md": "B",
  ".obsidian/plugins/sample/data.json": "{}",
  "画板.canvas": "{}",
};
await desktop(
  "obsidian",
  ({ temp, root }) => {
    fs.writeFileSync(path.join(root, "原工作区.md"), "# 保留原文");
    fs.mkdirSync(path.join(temp, "vault-copies"));
    for (const [file, text] of Object.entries(contents)) {
      const dest = path.join(temp, "vault-source", file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
    }
  },
  async ({ page, qa, root, temp, invoke, status, pass }) => {
    const src = path.join(temp, "vault-source");
    const dest = path.join(temp, "vault-copies");
    const out = path.join(dest, "导入测试");
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const original = () => {
      for (const [file, data] of Object.entries(contents))
        assert.deepEqual(fs.readFileSync(path.join(src, file)), Buffer.from(data));
      assert(!fs.existsSync(path.join(src, ".quicknote")));
    };
    const pick = async () => {
      await btn("选择新库的存放位置…").click();
      await page.getByLabel("新文件夹名称").fill("导入测试");
    };
    await page.locator(".tree-note").first().waitFor();
    await btn("工具").click();
    await page.getByRole("menuitem", { name: "导入 Obsidian 库" }).click();
    await btn("选择 Obsidian 库…").click();
    const review = page.locator(".vault-import");
    await review.getByText(/同名目标不唯一/).waitFor();
    assert.match(await review.innerText(), /4 篇笔记.*1 个附件.*转换 2 处链接/);
    await page.screenshot({ path: path.join(qa, "import-preview.png") });
    await pick();
    for (const [width, height] of [
      [390, 640],
      [800, 600],
      [1180, 760],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert.equal(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
      const confirm = btn("确认复制到新库");
      await confirm.scrollIntoViewIfNeeded();
      const bounds = await confirm.boundingBox();
      assert(
        bounds &&
          bounds.y >= 0 &&
          bounds.y + bounds.height <= height &&
          bounds.x + bounds.width <= width,
      );
      assert((await review.locator(".target .path").innerText()).includes("导入测试"));
      await page.screenshot({ path: path.join(qa, "import-target-" + width + ".png") });
    }
    await btn("取消导入").click();
    original();
    assert.equal(fs.readdirSync(dest).length, 0);
    assert.equal((await invoke("workspace_list")).length, 1);
    pass("选择、预检和取消不登记原库或创建副本，缺省排除配置、画板并报告重名");
    await btn("选择 Obsidian 库…").click();
    await pick();
    fs.appendFileSync(path.join(src, home), "变更");
    await btn("确认复制到新库").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /重新预览/ })
      .waitFor();
    assert.equal(await btn("确认复制到新库").isDisabled(), true);
    assert.equal(fs.readdirSync(dest).length, 0);
    fs.writeFileSync(path.join(src, home), md);
    await btn("重新选择并检查").click();
    await pick();
    await btn("确认复制到新库").click();
    await btn("打开导入的副本").waitFor();
    original();
    assert.equal((await invoke("workspace_get_status")).id, status.id);
    assert.equal(fs.readdirSync(dest).length, 1);
    assert(
      !fs.existsSync(path.join(out, ".obsidian")) && !fs.existsSync(path.join(out, "画板.canvas")),
    );
    assert.deepEqual(fs.readFileSync(path.join(out, picture)), contents[picture]);
    const copy = fs.readFileSync(path.join(out, home), "utf8");
    assert(
      copy.includes("[乘车安排](../项目/路线.md#车票)") &&
        copy.includes("![样 本.png](../附件/样%20本.png)") &&
        copy.includes("[[同名]]"),
    );
    pass("清单过期拦截无残留，确认复制后原库逐字节相同，未自动切换");
    await btn("打开导入的副本").click();
    const tree = page.locator('.tree-note[title="' + home + '"]');
    await tree.waitFor();
    await tree.click();
    await page.locator(".cm-md-link").first().waitFor();
    await page.waitForFunction(
      () => document.querySelector(".cm-image-widget img")?.naturalWidth > 0,
    );
    await btn("阅读").click();
    await page.locator(".cm-md-link").first().click();
    await page.waitForFunction(
      (p) => document.querySelector(".status-path")?.textContent.trim() === p,
      target,
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".cm-scroller")?.scrollTop > 100 &&
        document.querySelector(".cm-content")?.innerText.includes("上午去南站"),
    );
    await btn("文档").click();
    await page.getByRole("menuitem", { name: "反向链接" }).click();
    await page.getByRole("dialog", { name: "反向链接" }).getByText(home, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    const current = await invoke("workspace_get_status");
    assert.notEqual(current.id, status.id);
    const cat = await invoke("attachment_catalog", {
      workspaceId: current.id,
      expectedWorkspaceRoot: current.root,
    });
    assert.deepEqual(cat.files.find((f) => f.path === picture).notes, [home]);
    const bundle = await invoke("portable_selection_preview", {
      source: { workspaceId: current.id, workspaceRoot: current.root, paths: [home, target] },
    });
    assert.deepEqual(bundle.attachments, [picture]);
    assert.equal(fs.readFileSync(path.join(root, "原工作区.md"), "utf8"), "# 保留原文");
    original();
    pass("打开副本后章节跳转、反向链接、附件来源及多篇交付包预览可用");
  },
);

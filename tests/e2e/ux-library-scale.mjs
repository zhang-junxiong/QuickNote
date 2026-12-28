import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { desktop } from "./ux-desktop.mjs";

await desktop(
  "large-library",
  ({ root, config }) => {
    config.noteListCollapsed = true;
    for (let group = 0; group < 12; group++) {
      const parent = "项目" + String(group).padStart(2, "0");
      fs.mkdirSync(path.join(root, parent));
      for (let i = 0; i < 100; i++)
        fs.writeFileSync(
          path.join(root, parent, "笔记" + String(i).padStart(2, "0") + ".md"),
          "# 笔记\n\n仅出现在正文的验收内容 " + group + "-" + i,
        );
    }
  },
  async ({ page, qa, root, pass, quit, launch }) => {
    const button = (name) => page.getByRole("button", { name, exact: true });
    const tree = (name) => page.locator('.tree-note[title="' + name + '"]');
    const open = async (name) => {
      await page.keyboard.press("Control+p");
      await page.locator(".quick-open-input").fill(name);
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (p) => document.querySelector(".status-path")?.textContent.trim() === p,
        name,
      );
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    };
    const views = async () => {
      await button("工具").click();
      await page.getByRole("menuitem", { name: "项目视图", exact: true }).click();
      await page.getByRole("dialog", { name: "项目视图" }).waitFor();
    };
    const first = "项目00/笔记00.md",
      last = "项目11/笔记99.md";
    await tree(first).waitFor();
    if (await button("不再提示").isVisible()) await button("不再提示").click();
    assert.equal(await page.locator("#note-list .note-item").count(), 0);
    assert.ok((await page.locator(".tree-note").count()) < 80);
    await button("不再提示").waitFor({ state: "hidden" });
    await tree(first).hover();
    const source = await tree(first).boundingBox();
    assert(source);
    await tree(first).hover({ position: { x: 20, y: 12 } });
    await page.mouse.down();
    await page.mouse.move(source.x + 56, source.y + 12, { steps: 5 });
    await page.locator(".tree-dragging").waitFor();
    await page.locator(".folder-list").evaluate((el) => {
      el.scrollTop = 101 * 34 - 45;
    });
    const dest = page.locator('.folder-select[title="项目01"]');
    await dest.waitFor();
    const target = await dest.boundingBox();
    assert(target);
    await page.mouse.move(target.x + 18, target.y + 12, { steps: 5 });
    await page.mouse.up();
    await page.getByRole("dialog", { name: "移动笔记" }).waitFor();
    const moveDialog = page.getByRole("dialog", { name: "移动笔记" });
    await moveDialog.getByText(/目标已存在.*项目01/).waitFor();
    await moveDialog.getByRole("combobox").selectOption("");
    await button("预览变更").click();
    await button("确认应用").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert(fs.existsSync(path.join(root, first)));
    await page.locator(".folder-list").evaluate((el) => {
      el.scrollTop = 0;
    });
    await tree(first).waitFor();
    pass("跨滚动范围拖动保留来源，取消后原文件不变");
    await tree(first).focus();
    await page.keyboard.press("End");
    await page.waitForFunction((p) => document.activeElement?.title === p, last);
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      (p) => document.querySelector(".status-path")?.innerText === p,
      last,
    );
    await page.keyboard.press("Control+Shift+3");
    await page.waitForFunction(() => document.activeElement?.title === "项目11");
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.activeElement?.title === "项目00");
    await page.locator('.sidebar [title="全部笔记"]').click();
    await page.locator("#note-list .note-item").first().waitFor();
    assert.ok((await page.locator("#note-list .note-item").count()) < 80);
    await page.locator("#note-list .note-item").first().focus();
    await page.keyboard.press("End");
    await page.waitForFunction(
      () => document.activeElement?.closest("[data-index]")?.getAttribute("data-index") === "1199",
    );
    await page.keyboard.press("F2");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    pass("1200 篇的隐藏行、列表和文件树首尾定位、F2 及取消");
    await open(first);
    await tree(first).waitFor();
    await page.keyboard.press("Control+Shift+f");
    const field = () => page.locator("#note-list input[type=search]");
    await field().fill("验收内容");
    await button("加载更多结果").waitFor();
    await views();
    await page.getByLabel("视图名称").fill("本周项目");
    await page.getByLabel(/记住本机搜索条件/).check();
    await button("保存当前视图").click();
    await button("打开视图").waitFor();
    await page.screenshot({ path: path.join(qa, "project-view.png") });
    const saved = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("quicknote.project-views."))
        .map((k) => localStorage.getItem(k))
        .join(""),
    );
    assert.ok(
      saved.includes("本周项目") &&
        !saved.includes("仅出现在正文") &&
        !saved.includes("quicknote-ux-"),
    );
    await page.keyboard.press("Escape");
    await quit();
    page = (await launch()).page;
    await tree(first).waitFor();
    await open("项目02/笔记23.md");
    await views();
    await button("打开视图").click();
    await page.waitForFunction(
      (p) => document.querySelector(".status-path")?.innerText === p,
      first,
    );
    await field().waitFor();
    assert.equal(await field().inputValue(), "验收内容");
    assert.equal(await page.locator(".doc-tab-item").count(), 3);
    await page.locator(".doc-tab-item").filter({ hasText: "笔记99" }).getByRole("tab").click();
    await page.waitForFunction(
      (p) => document.querySelector(".status-path")?.innerText === p,
      last,
    );
    await tree(last).waitFor();
    pass("视图跨重启恢复查询和标签，保留已有文档，按需打开远处笔记");
    await quit();
    fs.renameSync(path.join(root, last), path.join(root, "改名后的笔记.md"));
    page = (await launch()).page;
    await tree(first).waitFor();
    await views();
    await page.getByText("已跳过 1 个缺失文件").waitFor();
    await button("打开视图").click();
    await page.waitForFunction(
      (p) => document.querySelector(".status-path")?.innerText === p,
      first,
    );
    assert.equal(await page.locator(".doc-tab-item").count(), 1);
    assert.equal(fs.existsSync(path.join(root, last)), false);
    pass("项目视图跳过缺失文件，不擅自重建");
  },
);

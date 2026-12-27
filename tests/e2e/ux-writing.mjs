import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

await desktop(
  "writing",
  ({ root, temp, config }) => {
    config.noteListCollapsed = true;
    fs.mkdirSync(path.join(root, "资料"));
    fs.writeFileSync(
      path.join(root, "资料/旅行清单.md"),
      "# 旅行清单\n\n[跳到行李](#行李)\n\n## 车票\n\n准备 **车票** 与证件\n\n" +
        Array.from({ length: 44 }, (_, n) => "- 路线 " + n).join("\n") +
        "\n\n## 行李\n\n充电器与相机\n",
    );
    fs.writeFileSync(path.join(root, "资料/周末.md"), "# 周末\n");
    fs.writeFileSync(path.join(temp, "外部.md"), "# 外部\n\n**行李**\n");
  },
  async ({ page, qa, invoke, context, temp, root, pass, quit, launch }) => {
    const file = path.join(root, "资料/旅行清单.md");
    const note = (p) => p.locator('.tree-note[title="资料/旅行清单.md"]');
    const button = (name) => page.getByRole("button", { name, exact: true });
    const width = (selector) =>
      page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));
    const content = page.locator("#note-editor .cm-content");
    const waitActive = async () => {
      await content.waitFor();
      await page.locator(".cm-md-link").first().waitFor();
    };
    await note(page).click();
    await waitActive();
    if (await button("不再提示").isVisible()) await button("不再提示").click();
    assert(!(await page.locator("#note-list").isVisible()));
    const first = await width("#note-navigation");
    const handle = page.locator('[aria-label="导航栏宽度"]');
    const rect = await handle.boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 30);
    await page.mouse.down();
    await page.mouse.move(rect.x + 52, rect.y + 30, { steps: 5 });
    await page.mouse.up();
    assert.equal(await width("#note-navigation"), first + 50);
    await handle.dblclick();
    assert.equal(await width("#note-navigation"), first);
    await handle.press("ArrowRight");
    assert.equal(await width("#note-navigation"), first + 12);
    await button("展开笔记列表").click();
    const listWidth = await width("#note-list");
    await page.locator('[aria-label="笔记列表宽度"]').press("ArrowLeft");
    assert.equal(await width("#note-list"), listWidth - 12);
    await button("收起笔记列表").click();
    pass("分栏拖动、双击还原、键盘调整与临时列表");
    await page.keyboard.press("Control+Shift+1");
    await page.locator(".outline-dock .document-outline").waitFor();
    assert(await note(page).isVisible());
    await content.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("保留输入");
    await page.waitForFunction(() =>
      document.querySelector(".cm-content").innerText.includes("保留输入"),
    );
    await page.keyboard.press("Control+z");
    await page.waitForFunction(
      () => !document.querySelector(".cm-content").innerText.includes("保留输入"),
    );
    await page.keyboard.press("Control+y");
    await page.waitForFunction(() =>
      document.querySelector(".cm-content").innerText.includes("保留输入"),
    );
    await button("阅读").click();
    assert.equal(await content.getAttribute("contenteditable"), "false");
    assert.equal(await button("插入").count(), 0);
    await content.focus();
    await page.keyboard.insertText("不得写入");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+b");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.innerText.includes("已保存"),
    );
    const saved = fs.readFileSync(file, "utf8");
    assert(saved.includes("保留输入") && !saved.includes("不得写入"));
    await page.locator(".cm-scroller").evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.locator(".cm-md-link").first().click();
    await page.waitForFunction(() => document.querySelector(".cm-scroller").scrollTop > 100);
    const scroll = () => page.locator(".cm-scroller").evaluate((el) => el.scrollTop);
    const original = await scroll();
    await button("行内").click();
    assert.equal(await content.getAttribute("contenteditable"), "true");
    assert(Math.abs((await scroll()) - original) < 40);
    pass("只读阻止打字，单击锚点跳转，切回行内保留滚动和已输入的文字");
    await button("视图").click();
    await page.getByRole("menuitem", { name: "正文宽度…" }).click();
    await page.locator('#page-width input[value="800"]').check();
    await button("应用").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.keyboard.press("F7");
    await page.locator(".app-shell.immersive").waitFor();
    assert.equal(await width("#note-editor"), await page.evaluate(() => innerWidth));
    assert.equal(await width("#note-editor .cm-content"), 800);
    await page.keyboard.press("Escape");
    await page.locator(".topbar").waitFor();
    assert(
      (await note(page).isVisible()) &&
        (await page.locator(".outline-dock .document-outline").isVisible()),
    );
    assert(!(await page.locator("#note-list").isVisible()));
    await button("阅读").click();
    await page.locator('.tree-note[title="资料/周末.md"]').click();
    await page.locator(".cm-content[contenteditable=true]").waitFor();
    await note(page).click();
    await page.locator(".cm-content[contenteditable=false]").waitFor();
    await page.locator(".cm-scroller").evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.screenshot({ path: path.join(qa, "reading.png") });
    pass("F7 沉浸、正文宽度、Esc 恢复布局、各标签独立阅读状态");
    const external = path.join(temp, "外部.md");
    const opened = context.waitForEvent("page", { timeout: 15000 });
    await invoke("external_open", { path: external });
    const other = await opened;
    other.setDefaultTimeout(9000);
    await other.locator(".external-editor .cm-content[contenteditable=false]").waitFor();
    await other.keyboard.press("Control+s");
    assert.equal(fs.readFileSync(external, "utf8"), "# 外部\n\n**行李**\n");
    await other.getByRole("button", { name: "行内", exact: true }).click();
    await other.keyboard.press("Control+End");
    await other.keyboard.insertText("已编辑");
    await other.keyboard.press("Control+s");
    await other.waitForFunction(
      () => document.querySelector(".external-state").innerText === "已保存",
    );
    assert(fs.readFileSync(external, "utf8").includes("已编辑"));
    pass("独立外部文档默认阅读，手动切换编辑后可保存原文件");
    await quit();
    const reopened = (await launch()).page;
    await note(reopened).click();
    await reopened.locator(".cm-content").waitFor();
    assert.equal(
      await reopened.locator("#note-navigation").evaluate((el) => el.offsetWidth),
      first + 12,
    );
    assert(!(await reopened.locator("#note-list").isVisible()));
    assert.equal(await reopened.locator(".cm-content").evaluate((el) => el.offsetWidth), 800);
    assert.equal(fs.readFileSync(file, "utf8"), saved);
    pass("重启后恢复本机栏宽和正文宽度，不额外改写笔记");
  },
);

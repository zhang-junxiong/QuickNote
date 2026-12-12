import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { desktop } from "./ux-desktop.mjs";

await desktop(
  "workbench",
  ({ root }) => {
    for (const name of ["项目", "学习"]) fs.mkdirSync(path.join(root, name));
    for (const [name, content] of [
      ["项目/甲.md", "# 开始\n\n出行安排\n"],
      ["项目/乙.md", "# 准备\n\n备用雨伞\n"],
      [
        "学习/丙.md",
        "# 阅读\n\n地理常识\n\n" +
          Array.from({ length: 65 }, (_, i) => "资料行 " + i).join("\n") +
          "\n\n末行标记",
      ],
    ])
      fs.writeFileSync(path.join(root, name), content);
  },
  async ({ page, root, qa, pass, quit, launch }) => {
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const tree = (name) => page.locator('.tree-note[title="' + name + '"]');
    const tabs = () => page.locator(".doc-tab-label").allTextContents();
    const tab = (name) => page.locator(".doc-tab-item").filter({ hasText: name });
    const active = (name) =>
      page.waitForFunction(
        (name) => document.querySelector(".status-path")?.textContent.trim() === name,
        name,
      );
    const menu = (name) => page.getByRole("menuitem", { name, exact: true }).click();
    const quick = async (term) => {
      await page.keyboard.press("Control+p");
      await page.locator(".quick-open-input").fill(term);
    };
    const submit = async () => {
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    };
    const point = async (name) => {
      const box = await tab(name).locator(".doc-tab").boundingBox();
      assert(box);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const setting = async (mode) => {
      await page.getByRole("link", { name: "设置", exact: true }).click();
      await page.getByLabel("启动时打开").selectOption(mode);
      await page.getByRole("link", { name: "返回主窗口" }).click();
      await tree("项目/甲.md").waitFor();
    };
    await tree("项目/甲.md").waitFor();
    if (await btn("不再提示").isVisible()) await btn("不再提示").click();
    await page.keyboard.press("Control+Shift+p");
    await page.locator(".command-filter").fill("新建笔记");
    await page.keyboard.press("Enter");
    await page.locator("#create-note-form").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".dialog-overlay").waitFor({ state: "hidden" });
    pass("无文档时由全局命令打开新建笔记");
    await tree("项目/甲.md").click();
    await active("项目/甲.md");
    await quick("备用雨伞");
    await btn("正文").click();
    await page.locator("#quick-open-results li").first().waitFor();
    await page.screenshot({ path: path.join(qa, "search.png") });
    await submit();
    await active("项目/乙.md");
    assert.equal(await page.evaluate(() => getSelection().toString()), "备用雨伞");
    await quick("");
    assert((await page.locator(".recent-terms").innerText()).includes("备用雨伞"));
    await btn("截图").click();
    await page.getByLabel("截图关键词").fill("不存在的图片");
    await page.locator(".quick-open form button[type=submit]").click();
    await page.getByText(/搜索完成|部分结果/).waitFor();
    await page.keyboard.press("Escape");
    pass("正文结果跨笔记定位、最近搜索、按需打开本机截图检索");
    await tree("学习/丙.md").click();
    await active("学习/丙.md");
    await quick(":61");
    await submit();
    await page.waitForFunction(() => document.querySelector(".cm-scroller").scrollTop > 100);
    await quick(">大纲");
    await submit();
    await page.locator(".outline-dock .document-outline").waitFor();
    await page.keyboard.press("Control+Shift+p");
    await page.locator(".command-filter").fill("切换文档大纲");
    await submit();
    await page.locator(".outline-dock").waitFor({ state: "hidden" });
    pass("快速打开的行号和命令、编辑面板的全局命令");
    const from = await point("丙"),
      to = await point("甲");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(await tabs(), ["丙", "甲", "乙"]);
    await tab("乙").click({ button: "right" });
    await menu("固定标签");
    assert.deepEqual(await tabs(), ["乙", "丙", "甲"]);
    await tab("甲").click({ button: "middle" });
    await tab("甲").waitFor({ state: "hidden" });
    await page.keyboard.press("Control+Shift+t");
    await active("项目/甲.md");
    await tab("丙").click({ button: "right" });
    await menu("与当前笔记对照阅读");
    await page.locator(".reference-shadow").waitFor();
    assert.equal(await page.getByLabel("参考笔记").inputValue(), "学习/丙.md");
    await btn("关闭参考").click();
    await tab("丙").click({ button: "right" });
    await menu("关闭右侧未固定标签");
    await tab("甲").waitFor({ state: "hidden" });
    await active("学习/丙.md");
    assert.deepEqual(await tabs(), ["乙", "丙"]);
    pass("拖动排序、固定、中键、重开、指定标签对照和批量关闭");
    await setting("tabs");
    await active("学习/丙.md");
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    await btn("阅读").click();
    await page.waitForFunction(() => document.querySelector(".cm-scroller").scrollTop > 200);
    await quit();
    page = (await launch()).page;
    await active("学习/丙.md");
    await page.locator(".cm-content[contenteditable=false]").waitFor();
    assert.deepEqual(await tabs(), ["乙", "丙"]);
    await page.waitForFunction(() => document.querySelector(".cm-scroller").scrollTop > 200);
    const stored = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("quicknote.session."))
        .map((k) => localStorage.getItem(k)),
    );
    assert(
      !stored.join("").includes("末行标记") &&
        !stored.join("").includes("备用雨伞") &&
        !stored.join("").includes("quicknote-ux-"),
    );
    await tab("丙").click({ button: "right" });
    await menu("关闭全部未固定标签");
    await active("项目/乙.md");
    assert.deepEqual(await tabs(), ["乙"]);
    pass("真实重启恢复标签顺序、固定状态、阅读位置，无正文或绝对路径");
    await tree("学习/丙.md").click();
    await active("学习/丙.md");
    await setting("last");
    await quit();
    page = (await launch([path.join(root, "项目/甲.md")])).page;
    await active("项目/甲.md");
    assert.deepEqual(await tabs(), ["甲"]);
    pass("命令行打开指定文件优先于启动恢复");
    const old = path.join(root, "项目/甲.md");
    fs.renameSync(old, path.join(root, "学习/迁入.md"));
    fs.writeFileSync(path.join(root, "学习/新增.md"), "# 新增");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await tree("学习/迁入.md").waitFor({ timeout: 20000 });
    await tree("学习/新增.md").waitFor();
    assert(!(await tree("项目/甲.md").count()));
    await page.getByText("文件已在 QuickNote 外部被删除").waitFor();
    assert((await page.locator(".cm-content").innerText()).includes("出行安排"));
    assert(!fs.existsSync(old));
    pass("外部移动与新增自动刷新，原编辑器保留且未重建文件");
  },
);

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

await desktop(
  "files",
  ({ root }) => {
    for (const dir of ["工作", "阅读", "归档", "空目录"]) fs.mkdirSync(path.join(root, dir));
    for (const [file, text] of [
      ["工作/周报.md", "# 工作周报\n\n[计划](计划.md)"],
      ["阅读/周报.md", "# 阅读周报\n\n阅读清单"],
      ["工作/计划.md", "# 计划\n\n周末笔记"],
    ])
      fs.writeFileSync(path.join(root, file), text);
  },
  async ({ page, context, root, status, pass, invoke, qa }) => {
    const tree = (name) => page.locator('.tree-note[title="' + name + '"]');
    const dir = (name) => page.locator('.folder-select[title="' + name + '"]');
    const button = (name) => page.getByRole("button", { name, exact: true });
    const action = (name) => page.getByRole("menuitem", { name, exact: true }).click();
    const active = (name) =>
      page.waitForFunction(
        (name) => document.querySelector(".status-path")?.textContent.trim() === name,
        name,
      );
    const close = async () => {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".dialog-overlay"));
    };
    await tree("工作/周报.md").click();
    await active("工作/周报.md");
    await page.keyboard.press("Control+p");
    await page.locator(".quick-open-input").fill("阅读/周报");
    await page.locator("#quick-open-results li").first().click();
    await active("阅读/周报.md");
    assert.equal(await page.locator(".pane-title h2").innerText(), "阅读");
    assert.deepEqual(await page.locator(".doc-tab-context").allInnerTexts(), ["工作 /", "阅读 /"]);
    await page.keyboard.press("Control+n");
    const parent = page.locator("#create-note-form select").first();
    assert.equal(await parent.inputValue(), "阅读");
    await close();
    pass("跨目录快速打开、同名标签和 Ctrl+N 默认目录");
    await tree("工作/计划.md").click();
    await active("工作/计划.md");
    await page.getByRole("tab").nth(0).click();
    await active("工作/周报.md");
    await page.getByRole("tab").nth(1).click();
    await active("阅读/周报.md");
    await page.locator(".doc-tab-item.active .doc-tab-close").click();
    await active("工作/周报.md");
    pass("A → B → C → A → B 关闭 B 回 A");
    await button("收起笔记列表").click();
    await dir("归档").click({ button: "right" });
    await action("新建笔记");
    assert.equal(await parent.inputValue(), "归档");
    await page.locator("#create-note-form input").first().fill("资料");
    await button("创建").click();
    await active("归档/资料.md");
    await page.locator(".dialog-overlay").waitFor({ state: "hidden" });
    assert(fs.existsSync(path.join(root, "归档/资料.md")));
    assert.equal(await page.locator(".doc-tab-item").count(), 3);
    pass("中栏收起仍能在指定目录创建，原标签保留");
    await tree("工作/计划.md").click({ button: "right" });
    await page.screenshot({ path: path.join(qa, "tree-menu.png") });
    await page.keyboard.press("ArrowDown");
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent.trim()),
      "在独立窗口查看",
    );
    await action("在文件树中定位");
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("title") === "工作/计划.md",
    );
    assert.equal(await page.locator(".status-path").innerText(), "归档/资料.md");
    await page.keyboard.press("F2");
    await page.getByRole("dialog", { name: "重命名笔记" }).waitFor();
    await close();
    await tree("工作/计划.md").click({ button: "right" });
    await action("在独立窗口查看");
    const reader = await (async () => {
      for (let i = 0; i < 50; i++) {
        const p = context.pages().find((p) => p.url().includes("#/reader"));
        if (p) return p;
        await page.waitForTimeout(100);
      }
      throw Error("missing reader");
    })();
    await reader.locator(".cm-content").waitFor({ timeout: 10000 });
    assert.equal(await reader.locator(".cm-content").getAttribute("contenteditable"), "false");
    assert((await reader.locator(".cm-content").innerText()).includes("周末笔记"));
    await reader.close();
    pass("右键定位、F2、只读独立窗口");
    await tree("工作/计划.md").dragTo(dir("阅读"));
    await page.getByRole("dialog", { name: "移动笔记" }).waitFor();
    await button("确认应用").waitFor();
    await close();
    assert(fs.existsSync(path.join(root, "工作/计划.md")));
    assert(!fs.existsSync(path.join(root, "阅读/计划.md")));
    const dest = page.locator(".cm-content .cm-line").first();
    await tree("工作/计划.md").dragTo(dest);
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.innerText.includes("已保存"),
    );
    await button("保存").click();
    await page.waitForFunction(() =>
      document.querySelector(".save-badge")?.innerText.includes("已保存"),
    );
    assert(
      fs
        .readFileSync(path.join(root, "归档/资料.md"), "utf8")
        .includes(encodeURIComponent("计划") + ".md"),
    );
    pass("拖到目录有预览且可无损取消，拖到编辑区插入相对链接");
    await dir("工作").click({ button: "right" });
    await action("移动到…");
    const move = page.getByRole("dialog", { name: "移动文件夹" });
    await move.locator("select").selectOption("归档");
    await button("预览变更").click();
    await button("确认应用").waitFor();
    assert(fs.existsSync(path.join(root, "工作/计划.md")));
    await button("确认应用").click();
    await move.waitFor({ state: "hidden" });
    assert(fs.existsSync(path.join(root, "归档/工作/计划.md")));
    assert.equal(await page.locator(".doc-tab-item").count(), 3);
    await page.locator('.doc-tab[title*="归档/工作/周报"]').click();
    await active("归档/工作/周报.md");
    pass("目录移动预览前无写入，确认后文件与后台标签一同迁移");
    const request = { workspaceId: status.id, expectedWorkspaceRoot: root, relativePath: "空目录" };
    const receipt = await invoke("folder_recycle_preview", request);
    fs.writeFileSync(path.join(root, "空目录", "保留.md"), "test");
    await assert.rejects(
      invoke("folder_recycle", { ...request, confirm: true, token: receipt.token }),
    );
    assert(fs.existsSync(path.join(root, "空目录", "保留.md")));
    pass("目录回收范围改变后拒绝且内容保持");
    assert.equal(await page.locator(".sync-badge").innerText(), "未配置同步");
    assert((await page.locator(".save-badge").innerText()).includes("本机"));
    await page.locator(".sidebar-footer [href*='sync']").click();
    await page.locator(".sync-setup").waitFor();
    assert.equal(await page.locator(".sync-counts").count(), 0);
    assert.equal(await page.getByRole("button", { name: "开始同步" }).count(), 0);
    pass("保存本机与云同步分离，未预览不展示零");
  },
);

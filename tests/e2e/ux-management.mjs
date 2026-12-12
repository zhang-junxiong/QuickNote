import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { desktop } from "./ux-desktop.mjs";

const sample = "assets/images/image-20261212-101530-100100-5-3.jpg";
await desktop(
  "management",
  ({ root }) => {
    fs.mkdirSync(path.join(root, "assets/images"), { recursive: true });
    fs.writeFileSync(path.join(root, sample), "test-image");
    fs.writeFileSync(path.join(root, "assets/手册 #1.pdf"), "synthetic handout");
    fs.writeFileSync(path.join(root, "assets/不可见.key"), "not a key");
    fs.writeFileSync(
      path.join(root, "会议.md"),
      "# 会议\n\n[手册](assets/手册%20%231.pdf)\n\n![未找到](assets/缺失.png)",
    );
    fs.writeFileSync(path.join(root, "计划.md"), "[手册](assets/手册%20%231.pdf)");
  },
  async ({ page, pass, root, qa, invoke, status }) => {
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const link = (name) => page.getByRole("link", { name, exact: true });
    const shot = (name) => page.screenshot({ path: path.join(qa, name + ".png") });
    await page.locator('.tree-note[title="会议.md"]').waitFor();
    if (await btn("不再提示").isVisible()) await btn("不再提示").click();
    await btn("文件夹操作").click();
    await page.getByRole("menuitem", { name: "附件管理" }).click();
    const files = page.locator(".asset-results article");
    await files.first().waitFor();
    assert.equal(await files.count(), 3);
    assert(!(await page.locator(".asset-results").innerText()).includes(".key"));
    await shot("attachments");
    const filter = page.getByLabel("附件筛选");
    await filter.selectOption("missing");
    assert.equal(await files.count(), 1);
    assert((await files.innerText()).includes("缺失.png"));
    await filter.selectOption("used");
    assert.equal(await files.count(), 1);
    assert((await files.innerText()).includes("2 篇笔记"));
    await files.getByRole("button", { name: "计划.md" }).click();
    await page.waitForFunction(
      () => document.querySelector(".status-path")?.textContent.trim() === "计划.md",
    );
    pass("文件夹菜单检查附件，区分引用、缺失，排除密钥并跳到引用笔记");
    await page.keyboard.press("Control+Shift+p");
    await page.locator(".command-filter").fill("附件管理");
    await page.keyboard.press("Enter");
    await filter.selectOption("unused");
    assert.equal(await files.count(), 1);
    await btn("回收图片…").click();
    await btn("取消").click();
    assert.equal(fs.readFileSync(path.join(root, sample), "utf8"), "test-image");
    const params = { workspaceId: status.id, expectedWorkspaceRoot: root, relativePath: sample };
    const proof = await invoke("attachment_recycle_preview", params);
    fs.writeFileSync(path.join(root, "新引用.md"), "![保护](" + sample + ")");
    const blocked = await page.evaluate(
      async (args) => {
        try {
          await window.__TAURI_INTERNALS__.invoke("attachment_recycle", args);
          return null;
        } catch (e) {
          return e.message;
        }
      },
      { ...params, token: proof.token, confirm: true },
    );
    assert.match(blocked, /引用/);
    assert.equal(fs.readFileSync(path.join(root, sample), "utf8"), "test-image");
    await btn("重新检查").click();
    await page.getByText("没有符合条件的附件。").waitFor();
    await page.keyboard.press("Escape");
    pass("命令面板打开附件，取消零写入，预览后新引用阻止回收");
    await link("设置").click();
    await page.keyboard.press("Control+f");
    const field = page.getByLabel("搜索设置");
    await field.waitFor();
    await page.keyboard.press("Control+f");
    assert(await field.evaluate((el) => el === document.activeElement));
    await field.fill("自动换行");
    await field.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "code-wrap");
    await field.fill("快捷键");
    await shot("settings-search");
    await field.fill("备份");
    await field.press("Enter");
    await page.locator("#backup").waitFor();
    pass("Ctrl+F 搜设置并聚焦开关，备份搜索结果直接进入备份页");
    await page.evaluate(() => {
      location.hash = "#/sync";
    });
    await page.locator(".sync-setup").waitFor();
    await link("将本机笔记同步到云端").waitFor();
    await link("从另一台电脑获取已有笔记").waitFor();
    assert(!(await page.locator(".sync-config input").first().isVisible()));
    assert(!(await btn("在这台电脑打开已有笔记库").isVisible()));
    await shot("sync-first");
    await page.locator(".sync-config summary").click();
    await page.getByPlaceholder("https://gitee.com/owner/notes.git").waitFor();
    assert(!fs.existsSync(path.join(root, ".git")));
    pass("未绑定展示两条接入路径，PAT 默认折叠且不初始化仓库");
  },
);

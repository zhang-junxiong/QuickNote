import { desktop } from "./ux-desktop.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

const file = "编辑长文.md";
const section =
  "## 第二节\r\n\r\n中英文 mixed text 和 **加粗**。\r\n\r\n- [x] 备忘\r\n- 电影\r\n\r\n";
const original =
  "第一段\r\n\r\n| 名称 | 时间 |\r\n| --- | --- |\r\n| 南门 | 九点 |\r\n\r\n" +
  section.repeat(2000) +
  "末尾保留一行 LF\n文末。";
await desktop(
  "long-writing",
  ({ root }) => {
    fs.writeFileSync(path.join(root, file), original);
  },
  async ({ page, root, context, pass }) => {
    const doc = page.locator(".cm-content");
    const actual = () => fs.readFileSync(path.join(root, file), "utf8");
    async function written(expected) {
      for (let j = 0; j < 110; j++) {
        if (actual() === expected) return;
        await pause(100);
      }
      const a = actual();
      assert.fail(
        "disk mismatch: " +
          a.length +
          " vs " +
          expected.length +
          ", " +
          JSON.stringify(a.slice(0, 88)),
      );
    }
    await page.locator('.tree-note[title="' + file + '"]').click();
    await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("End");
    const cdp = await context.newCDPSession(page);
    try {
      for (const text of ["中", "中文"])
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      await cdp.send("Input.insertText", { text: "中文" });
    } finally {
      await cdp.detach();
    }
    await page.keyboard.press("Control+s");
    await written(original.replace("第一段", "第一段中文"));
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+s");
    await written(original);
    pass("长文中文组字落盘一次，撤销后还原混合换行和完整原文");
    const cell = page
      .locator(".cm-table-widget tbody tr")
      .first()
      .locator("td .cm-table-cell")
      .first();
    await cell.fill("北门");
    await cell.press("Tab");
    await written(original.replace("南门", "北门"));
    await doc.focus();
    await page.keyboard.press("Control+End");
    await page.waitForFunction(() =>
      document.querySelector(".cm-content")?.innerText.includes("文末。"),
    );
    await page.keyboard.insertText("已核对");
    await page.keyboard.press("Control+s");
    await written(original.replace("南门", "北门") + "已核对");
    pass("正文上方的表格和长文末尾都能编辑，磁盘仅包含明确修改");
  },
);

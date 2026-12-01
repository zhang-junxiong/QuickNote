// @vitest-environment jsdom

import { expect, it } from "vitest";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import { markdownToClipboardHtml } from "@/features/editor/markdown/rich-clipboard";
import { renderTableInline } from "@/features/editor/markdown/table-inline";
import { renderDocumentBody } from "@/features/export/document-export";

const inline = "请**注意：**下一步，按[**确认。**继续](#目标)，再看 `**示例：**77`。";
const source = [
  inline,
  "",
  "1. **配置： **77 条",
  "",
  "| 项目 |",
  "| --- |",
  "| 请**确认！**提交 |",
].join("\r\n");

it.each(["reference", "html", "pdf"] as const)(
  "%s 的中文加粗与正在编辑的原文一致",
  async (format) => {
    const body = await renderDocumentBody({ markdown: source, format, notePath: "中文.md" });
    const doc = new DOMParser().parseFromString(body, "text/html");
    expect([...doc.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "注意：",
      "确认。",
      "配置： ",
      "确认！",
    ]);
    expect(doc.querySelector("code")?.textContent).toBe("**示例：**77");
  },
);

it("表格可见文字和富文本序列化保留正文原有的中文加粗", () => {
  const tree = quicknoteMarkdownParser.parse(inline);
  const spans: string[] = [];
  tree.iterate({
    enter({ name, from, to }) {
      if (name === "StrongEmphasis") spans.push(inline.slice(from + 2, to - 2));
    },
  });
  expect(spans).toEqual(["注意：", "确认。"]);
  const cell = renderTableInline(document, inline, {});
  const fragment = new DOMParser().parseFromString(markdownToClipboardHtml(inline), "text/html");
  for (const root of [cell.fragment, fragment]) {
    expect([...root.querySelectorAll("strong")].map((node) => node.textContent)).toEqual(spans);
    expect(root.querySelector("code")?.textContent).toBe("**示例：**77");
  }
});

it("保留转义的星号、代码、未配对标记和普通半角标点的 Markdown 语义", async () => {
  const controls = [
    String.raw`\*\*注意：\*\*下一步`,
    "`**示例：**77`",
    "请**未闭合：",
    "中**Latin:**后",
    "**正常**。",
  ].join("\n\n");
  const body = await renderDocumentBody({
    markdown: controls,
    format: "html",
    notePath: "中文.md",
  });
  const doc = new DOMParser().parseFromString(body, "text/html");
  expect([...doc.querySelectorAll("strong")].map((node) => node.textContent)).toEqual(["正常"]);
  expect(doc.querySelector("code")?.textContent).toBe("**示例：**77");
  expect(doc.body.textContent).toContain("中**Latin:**后");
});

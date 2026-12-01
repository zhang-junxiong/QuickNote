// @vitest-environment jsdom

import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import { useMarkdownMath } from "@/features/editor/markdown/markdown-it-math";
import {
  encodeInlineLiteralText,
  encodePlainMarkdownText,
} from "@/features/editor/markdown/plain-text-paste";
import { renderTableInline } from "@/features/editor/markdown/table-inline";
import { encodeTableCellBreaks, encodeTablePipes } from "@/features/editor/markdown/table-model";
import { useMarkdownTypography } from "@/features/editor/markdown/typographic-syntax";

const markdown = new MarkdownIt({ html: true, linkify: true, breaks: true });
useMarkdownMath(markdown);
useMarkdownTypography(markdown);

function renderedParagraphs(source: string) {
  return Array.from(
    new DOMParser().parseFromString(markdown.render(source), "text/html").body.children,
  );
}

describe("literal Markdown paste", () => {
  it("keeps block starters, physical newlines and tabs as readable text", () => {
    const clipboard = [
      "# 中文标题",
      "> 引言",
      "- [x] 完成",
      "+ 项目",
      "2. 列表",
      "3) 列表",
      "---",
      "===",
      "```md",
      "| 列 | 次列 |",
      "| --- | --- |",
      "| 甲 | 乙 |",
      "甲\t乙",
      "````",
    ].join("\r\n");
    const source = encodePlainMarkdownText(clipboard);
    const [paragraph] = renderedParagraphs(source);
    expect(paragraph?.tagName).toBe("P");
    expect(paragraph?.textContent).toBe(clipboard.replaceAll("\r\n", "\n"));
    expect(source).toContain("甲\t乙\n");
    const tree = quicknoteMarkdownParser.parse(source).toString();
    expect(tree).not.toMatch(/Heading|CodeBlock|FencedCode|Blockquote|List|HorizontalRule|Table/);
  });

  it("preserves inline marks, entities, HTML and URLs without making active elements", () => {
    const clipboard =
      String.raw`文字，**粗体** _斜体_ ~~删除~~ ==标记== H~2~ x^2^ ` +
      "`代码` $x$ &amp; &#32; <br> <script> ![示图](a.png) [链接](a.md) [^注] [TOC] " +
      String.raw`C:\Notes\ https://example.test www.example.com me@example.test //example.com`;
    const source = encodePlainMarkdownText(clipboard);
    const [paragraph] = renderedParagraphs(source);
    expect(paragraph?.textContent).toBe(clipboard);
    expect(paragraph?.childElementCount).toBe(0);
    expect(quicknoteMarkdownParser.parse(source).toString()).not.toMatch(
      /Link|Image|URL|InlineCode|Emphasis|Strong|Strikethrough|Highlight|Subscript|Superscript/,
    );
    expect(encodePlainMarkdownText("普通中文，句号。对比 v1.2 和 A-B! 🙂")).toBe(
      "普通中文，句号。对比 v1.2 和 A-B! 🙂",
    );
  });

  it("uses portable entities for literal line padding, including indented code-like text", () => {
    const raw = "    左侧留白  \r\tTab 编排\t\r\n   两端  \n末行 ";
    const encoded = encodePlainMarkdownText(raw);
    expect(encoded).not.toContain("\r");
    expect(encoded).toContain("&#32;   左侧留白 &#32;");
    expect(encoded).toContain("&#9;Tab 编排&#9;");
    expect(renderedParagraphs(encoded)[0]?.textContent).toBe(raw.replace(/\r\n?/g, "\n"));
    expect(quicknoteMarkdownParser.parse(encoded).toString()).not.toContain("CodeBlock");
  });

  it("leaves cell pipes and real newlines for the table layer while escaping Markdown glyphs", () => {
    const input = "**内容** " + String.raw`C:\原件|<br>` + "\r\nhttps://example.com";
    const encoded = encodeInlineLiteralText(input);
    expect(encoded).toContain("|");
    expect(encoded).toContain("\n");
    const source = encodeTableCellBreaks(encodeTablePipes(encoded));
    const result = renderTableInline(document, source, {});
    expect(result.text).toBe(input.replaceAll("\r\n", "\n"));
    expect(result.fragment.querySelectorAll("br")).toHaveLength(1);
    expect(result.fragment.querySelector("strong, a")).toBeNull();
  });
});

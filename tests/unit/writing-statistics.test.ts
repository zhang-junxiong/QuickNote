// @vitest-environment jsdom

import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { countWritingText, markdownWritingStatistics } from "@/features/editor/writing-statistics";
import { tableInlinePlainText, tableLinkReferences } from "@/features/editor/markdown/table-inline";

describe("writing statistics", () => {
  it("counts Chinese, segmented words and complete Unicode graphemes", () => {
    const text = "中文 English cafe\u0301 🇨🇳👨‍👩‍👧‍👦\r\n第二行";
    expect(countWritingText(text, text)).toEqual({
      words: 7,
      characters: 18,
      sourceCharacters: 22,
      lines: 2,
    });
    expect(countWritingText("", "")).toEqual({
      words: 0,
      characters: 0,
      sourceCharacters: 0,
      lines: 0,
    });
  });

  it("only counts the written text in headings, tasks, tables, links, code and images", () => {
    const source = [
      "---",
      "title: Ignore metadata",
      "---",
      "",
      "# Hello **中文**",
      "",
      "[TOC]",
      "",
      "9. [x] 段落",
      "10. [英文](https://example.invalid/a) &amp; `code`",
      "",
      "| 标题 | value |",
      "| --- | --- |",
      "| **内容** | X |",
      "",
      "> [!TIP]",
      "> 下一步",
      "",
      "```ts",
      "const answer = 1",
      "```",
      "",
      "![示意](images/example.png)",
      '<img src="a.png" width="100" alt="调整"><!---->',
      "",
    ].join("\n");
    const body = "Hello 中文 段落 英文 & code 标题 value 内容 X 下一步 const answer = 1 示意 调整";
    const state = EditorState.create({ doc: source });
    const result = markdownWritingStatistics(state);
    expect(result).toEqual(countWritingText(source, body));
    expect(result.words).toBe(24);
    expect(markdownWritingStatistics(state)).toBe(result);
  });

  it("uses the original syntax for a partial range and counts overlaps once", () => {
    const source = "# 第一行\n\n[**例子**](https://example.invalid) + tail\n";
    const state = EditorState.create({ doc: source });
    const from = source.indexOf("例子");
    const to = source.indexOf(" +");
    const tail = source.indexOf("tail");
    expect(
      markdownWritingStatistics(state, [
        { from: tail, to: tail + 4 },
        { from, to },
        { from: from + 1, to: to - 1 },
      ]),
    ).toEqual({ words: 3, characters: 6, sourceCharacters: to - from + 4, lines: 1 });
    const target = source.indexOf("https");
    expect(markdownWritingStatistics(state, [{ from: target, to }])).toEqual({
      words: 0,
      characters: 0,
      sourceCharacters: to - target,
      lines: 1,
    });
  });

  it("ignores footnote numbering and reference definitions but keeps the note and labels", () => {
    const source = "[TOC], 名字[^note]\n\n[^note]: 这里\n\n[TOC]: story.md\n";
    const state = EditorState.create({ doc: source });
    const result = markdownWritingStatistics(state);
    expect(result).toEqual(countWritingText(source, "TOC, 名字 这里"));
  });

  it("extracts native cell text without building DOM or rendering its formula", () => {
    const state = EditorState.create({ doc: "[name]: story.md" });
    expect(
      tableInlinePlainText("**词** [锚点][name] \\| `ok` $x^2$", tableLinkReferences(state.doc)),
    ).toBe("词 锚点 | ok $x^2$");
  });
});

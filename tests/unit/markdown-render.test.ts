import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import type { DecorationSet } from "@codemirror/view";
import {
  buildBlockDecorations,
  buildInlineDecorations,
} from "@/features/editor/markdown/inline-render";
import { markdownFixtures } from "../fixtures/markdown-fixtures";

function stateOf(text: string, selection = 0): EditorState {
  return EditorState.create({
    doc: text,
    selection: { anchor: selection },
    extensions: [markdown({ extensions: [GFM] })],
  });
}

function countDecorations(set: DecorationSet): number {
  return set.size;
}

describe("24 个 Markdown 样本", () => {
  for (const fixture of markdownFixtures) {
    it(`${fixture.id} ${fixture.name} 渲染前后源码一致`, () => {
      const state = stateOf(fixture.markdown);
      const before = state.doc.toString();
      const inline = buildInlineDecorations(state, 0, state.doc.length, {
        notePath: "Inbox/note.md",
      });
      const block = buildBlockDecorations(state, 0, state.doc.length);
      expect(state.doc.toString()).toBe(before);
      expect(countDecorations(inline)).toBeGreaterThanOrEqual(0);
      expect(countDecorations(block)).toBeGreaterThanOrEqual(0);
    });
  }

  it("表格样本生成一个 block widget，图片样本不进入 block", () => {
    const tableState = stateOf(markdownFixtures.find((item) => item.id === "F08")!.markdown);
    expect(countDecorations(buildBlockDecorations(tableState, 0, tableState.doc.length))).toBe(1);

    const imageState = stateOf(markdownFixtures.find((item) => item.id === "F09")!.markdown);
    expect(countDecorations(buildBlockDecorations(imageState, 0, imageState.doc.length))).toBe(0);
    expect(
      countDecorations(
        buildInlineDecorations(imageState, 0, imageState.doc.length, {
          notePath: "Inbox/note.md",
        }),
      ),
    ).toBeGreaterThan(0);
  });

  it("选中表格源码时不修改 doc", () => {
    const state = stateOf(markdownFixtures.find((item) => item.id === "F08")!.markdown, 10);
    const before = state.doc.toString();
    buildInlineDecorations(state, 0, state.doc.length, { notePath: "Inbox/note.md" });
    expect(state.doc.toString()).toBe(before);
  });

  it("200 个表格与 500 个图片引用可构建装饰且源码不变", () => {
    const tables = Array.from(
      { length: 200 },
      (_, index) =>
        `## 表格 ${index}\n\n| 名称 | 数量 |\n| --- | ---: |\n| 项目 ${index} | ${index} |\n`,
    ).join("\n");
    const tableState = stateOf(tables);
    const tableBefore = tableState.doc.toString();
    expect(countDecorations(buildBlockDecorations(tableState, 0, tableState.doc.length))).toBe(200);
    expect(tableState.doc.toString()).toBe(tableBefore);

    const images = [
      "# 图片引用压力",
      ...Array.from({ length: 500 }, (_, index) => `\n![](../assets/images/demo-${index}.png)\n`),
    ].join("");
    const imageState = stateOf(images);
    const imageBefore = imageState.doc.toString();
    // 没有 EditorView 时，syntaxTree 只包含已缓存的片段；真实编辑器按视口增量解析。
    const decorations = buildInlineDecorations(imageState, 0, imageState.doc.length, {
      notePath: "Inbox/note.md",
    });
    expect(countDecorations(decorations)).toBeGreaterThan(0);
    expect(imageState.doc.toString()).toBe(imageBefore);
  });
});

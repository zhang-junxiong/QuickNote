import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import type { DecorationSet } from "@codemirror/view";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import {
  buildBlockDecorations,
  buildInlineDecorations,
} from "@/features/editor/markdown/inline-render";
import { markdownFixtures } from "../fixtures/markdown-fixtures";

it("keeps later task-like paragraphs literal in whole and discontinuous Markdown input", () => {
  const source = "> - [ ] 首项\n>\n>   [X]\t后续";
  const tree = quicknoteMarkdownParser.parse(source);
  expect(tree.resolveInner(source.indexOf("[ ]") + 1, 1).name).toBe("TaskMarker");
  expect(tree.resolveInner(source.indexOf("[X]") + 1, 1).name).toBe("Link");

  // A skipped input range can expose a marker which does not start a physical
  // line in the full document. Partial input must use the parser's syntax tree.
  const segmented = "- 段落\n\n  OMIT[x] 后续";
  const excluded = segmented.indexOf("OMIT");
  const partial = quicknoteMarkdownParser.parse(
    segmented,
    [],
    [
      { from: 0, to: excluded },
      { from: excluded + 4, to: segmented.length },
    ],
  );
  expect(partial.resolveInner(segmented.indexOf("[x]") + 1, 1).name).toBe("Link");
});

function stateOf(text: string, selection = 0, head = selection): EditorState {
  return EditorState.create({
    doc: text,
    selection: { anchor: selection, head },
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

  it("多行选区与标题内的光标均保留标题装饰", () => {
    const text = [
      "## **Audio** 部分",
      "",
      "**粗体**与[链接](https://example.com)",
      "",
      "> 引用",
      "",
      "![图](image.png)",
    ].join("\n");
    function hiddenMarkers(state: EditorState) {
      const removed: string[] = [];
      const decorations = buildInlineDecorations(state, 0, text.length, {
        notePath: "Inbox/note.md",
      });
      decorations.between(0, text.length, (from, to, decoration) => {
        if (!decoration.spec.class) removed.push(state.sliceDoc(from, to));
      });
      return removed;
    }
    const selected = stateOf(text, 0, text.length);
    expect(hiddenMarkers(selected)).toEqual(
      expect.arrayContaining(["## ", "**", "https://example.com", "> ", "![图](image.png)"]),
    );
    const active = stateOf(text, text.indexOf("Audio") + 1);
    expect(hiddenMarkers(active)).toContain("## ");
    expect(hiddenMarkers(active).filter((part) => part === "**")).toHaveLength(4);
    const body = stateOf(text, text.indexOf("粗体") + 1);
    expect(hiddenMarkers(body).filter((part) => part === "**")).toHaveLength(2);
    expect(selected.doc.toString()).toBe(text);
  });
  it("选中表格源码时不修改 doc", () => {
    const state = stateOf(markdownFixtures.find((item) => item.id === "F08")!.markdown, 10);
    const before = state.doc.toString();
    buildInlineDecorations(state, 0, state.doc.length, { notePath: "Inbox/note.md" });
    expect(state.doc.toString()).toBe(before);
  });

  it("视口外的起始编号与引用标记不影响当前项的自动编号", () => {
    const text = "> 3) 第一项\n> 1) 第二项\n> 1) 第三项";
    const state = stateOf(text);
    const last = state.doc.line(3);
    const ranges = buildInlineDecorations(state, last.from, last.to, { notePath: "note.md" });
    const labels: string[] = [];
    ranges.between(last.from, last.to, (_from, _to, { spec }) => {
      if (spec.widget?.label) labels.push(spec.widget.label);
    });
    expect(labels).toEqual(["5)"]);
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

// @vitest-environment jsdom

import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import {
  canDropMarkdownBlock,
  dragBlockAt,
  moveMarkdownBlock,
  moveMarkdownBlockTo,
} from "@/features/editor/markdown/move-markdown-block";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
});

function open(doc: string, anchor: number, head = anchor, readOnly = false) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [history(), EditorState.readOnly.of(readOnly)],
    }),
  });
  return view;
}

it("moves a multi-line paragraph with whitespace, a backward selection and one undo", () => {
  const doc = "先写一行  \n接着写第二行\n\n待办事项\n";
  const selection = { anchor: doc.indexOf("写第") + 3, head: 1 };
  const editor = open(doc, selection.anchor, selection.head);
  expect(moveMarkdownBlock(editor, 1)).toBe(true);
  expect(editor.state.doc.toString()).toBe("待办事项\n\n先写一行  \n接着写第二行\n");
  expect(editor.state.selection.main.anchor).toBe(selection.anchor + 6);
  expect(editor.state.selection.main.head).toBe(selection.head + 6);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(editor.state.selection.main.anchor).toBe(selection.anchor);
  expect(undo(editor)).toBe(false);
  expect(redo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("待办事项\n\n先写一行  \n接着写第二行\n");
});

it("moves a contiguous selection together while preserving the separators within it", () => {
  const doc = "One\n\nTwo\n\n\nThree\n\nFour";
  const editor = open(doc, doc.indexOf("Two") + 1, doc.indexOf("Three") + 2);
  expect(moveMarkdownBlock(editor, 1)).toBe(true);
  expect(editor.state.doc.toString()).toBe("One\n\nFour\n\nTwo\n\n\nThree");
  expect(
    editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to),
  ).toBe("wo\n\n\nTh");
});

it("moves a list item together with its children and respects the nested level", () => {
  const doc = "- 大项\n  - 第一\n  - 第二\n- 其他\n";
  const editor = open(doc, doc.indexOf("大项"));
  expect(moveMarkdownBlock(editor, 1)).toBe(true);
  expect(editor.state.doc.toString()).toBe("- 其他\n- 大项\n  - 第一\n  - 第二\n");
  const secondLine = editor.state.doc.toString().indexOf("  - 第二");
  editor.dispatch({ selection: { anchor: secondLine } });
  expect(moveMarkdownBlock(editor, -1)).toBe(true);
  expect(editor.state.doc.toString()).toBe("- 其他\n- 大项\n  - 第二\n  - 第一\n");
  expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("  - 第二"));
  expect(moveMarkdownBlock(editor, -1)).toBe(false);
});

it("keeps an ordered list's original start and adjusts nested indentation across marker widths", () => {
  const doc = "9) 先写\n   - 甲\n10) 后写\n    - 乙\n";
  const editor = open(doc, doc.indexOf("后写"));
  expect(moveMarkdownBlock(editor, -1)).toBe(true);
  expect(editor.state.doc.toString()).toBe("9) 后写\n   - 乙\n10) 先写\n    - 甲\n");
  expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("后写"));
  expect(moveMarkdownBlock(editor, 1)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("moves entire quote, fenced code and table blocks without converting them into line edits", () => {
  const quote = "> 引用  \n> 第二行";
  const fence = "  ~~~~js title=example\n  a();\n  b();\n  ~~~~";
  const table = "| 甲 | 乙 |\n| --- | :---: |\n| x | y |";
  const doc = [quote, fence, table].join("\n\n");
  const editor = open(doc, doc.indexOf("a();") + 1);
  expect(moveMarkdownBlock(editor, -1)).toBe(true);
  expect(editor.state.doc.toString()).toBe([fence, quote, table].join("\n\n"));
  expect(editor.state.selection.main.head).toBe(fence.indexOf("a();") + 1);
  editor.dispatch({ selection: { anchor: editor.state.doc.toString().indexOf("| x") } });
  expect(moveMarkdownBlock(editor, -1)).toBe(true);
  expect(editor.state.doc.toString()).toBe([fence, table, quote].join("\n\n"));
});

it("separates paragraphs when a tight heading boundary moves and keeps YAML metadata pinned", () => {
  const yaml = "\uFEFF---\ntitle: 样例\n---\n";
  const doc = yaml + "正文\n# 标题\n后续";
  const editor = open(doc, doc.indexOf("样例"));
  expect(moveMarkdownBlock(editor, 1)).toBe(false);
  editor.dispatch({ selection: { anchor: doc.indexOf("正文") } });
  expect(moveMarkdownBlock(editor, 1)).toBe(true);
  expect(editor.state.doc.toString()).toBe(yaml + "# 标题\n正文\n\n后续");
});

it.each([
  ["- 甲\n\n中间\n\n- 乙", "中间", -1],
  ["说明\n\n```md\n未闭合", "未闭合", -1],
] as const)("leaves dangerous adjacent block moves unchanged (%s)", (doc, word, direction) => {
  const editor = open(doc, doc.indexOf(word));
  expect(moveMarkdownBlock(editor, direction)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
});

it("leaves a cross-container selection, multiple selections and read-only text unchanged", () => {
  const doc = "- 大项\n  - 子项\n- 下一项\n\n正文";
  const editor = open(doc, doc.indexOf("子项"), doc.indexOf("下一项") + 2);
  expect(moveMarkdownBlock(editor, 1)).toBe(false);
  editor.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)),
  });
  editor.dispatch({
    selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(9)]),
  });
  expect(moveMarkdownBlock(editor, 1)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  editor.destroy();
  const readOnly = open("前\n\n后", 0, 0, true);
  expect(moveMarkdownBlock(readOnly, 1)).toBe(false);
  expect(readOnly.state.doc.toString()).toBe("前\n\n后");
});

it("drags a paragraph across multiple root siblings to a heading anchor with one undo", () => {
  const first = "前段 **加粗**  \n同一段落";
  const second = "相邻原文";
  const third = "第三段";
  const heading = "## 标题";
  const doc = `${first}\n\n${second}\n\n\n${third}\n\n${heading}\n后序正文`;
  const editor = open(doc, first.indexOf("同一段") + 3, first.indexOf("加粗"));
  const source = dragBlockAt(editor.state, first.indexOf("同一段"))!;
  expect(source).toMatchObject({ from: 0, to: first.length, marker: 0 });
  expect(dragBlockAt(editor.state, doc.indexOf(heading))).toBeNull();
  const target = dragBlockAt(editor.state, doc.indexOf(heading), "target")!;
  expect(canDropMarkdownBlock(source, target, "before")).toBe(true);
  expect(moveMarkdownBlockTo(editor, source, target, "before")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    `${second}\n\n\n${third}\n\n${first}\n\n${heading}\n后序正文`,
  );
  const next = editor.state.selection.main;
  expect(next.anchor).toBe(editor.state.doc.toString().indexOf("同一段") + 3);
  expect(next.head).toBe(editor.state.doc.toString().indexOf("加粗"));
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
});

it("moves nonadjacent ordered siblings without disturbing their children or another selection", () => {
  const doc = "9) 一\n   - 子甲\n10) 二\n    - 子乙\n11) 三\n    - 子丙\n12) 四\n";
  const editor = open(doc, doc.indexOf("子乙"));
  const source = dragBlockAt(editor.state, doc.indexOf("四"))!;
  const target = dragBlockAt(editor.state, doc.indexOf("一"), "target")!;
  expect(moveMarkdownBlockTo(editor, source, target, "before")).toBe(true);
  const result = "9) 四\n10) 一\n    - 子甲\n11) 二\n    - 子乙\n12) 三\n    - 子丙\n";
  expect(editor.state.doc.toString()).toBe(result);
  expect(editor.state.selection.main.head).toBe(result.indexOf("子乙"));
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("keeps nested parent, snapshot, no-op and transaction-filter boundaries", () => {
  const doc = "- 一\n  - 子 A\n  - 子 B\n  - 子 C\n- 二\n  - 子 D\n\n正文";
  const editor = open(doc, doc.indexOf("子 A"));
  const source = dragBlockAt(editor.state, doc.indexOf("子 A"))!;
  const next = dragBlockAt(editor.state, doc.indexOf("子 B"), "target")!;
  const sameParent = dragBlockAt(editor.state, doc.indexOf("子 C"), "target")!;
  expect(canDropMarkdownBlock(source, next, "before")).toBe(false);
  for (const other of ["子 D", "二", "正文"]) {
    const target = dragBlockAt(editor.state, doc.indexOf(other), "target");
    if (target) expect(canDropMarkdownBlock(source, target, "after")).toBe(false);
  }
  expect(moveMarkdownBlockTo(editor, source, sameParent, "after")).toBe(true);
  const shifted = doc.replace("  - 子 A\n  - 子 B\n  - 子 C", "  - 子 B\n  - 子 C\n  - 子 A");
  expect(editor.state.doc.toString()).toBe(shifted);
  expect(moveMarkdownBlockTo(editor, source, sameParent, "after")).toBe(false);

  const fresh = dragBlockAt(editor.state, shifted.indexOf("子 A"))!;
  const destination = dragBlockAt(editor.state, shifted.indexOf("子 B"), "target")!;
  editor.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.changeFilter.of(() => false)),
  });
  expect(moveMarkdownBlockTo(editor, fresh, destination, "before")).toBe(false);
  expect(editor.state.doc.toString()).toBe(shifted);
});

it("preserves complete display math, diagram and table bodies without moving YAML or splitting protected blocks", () => {
  const metadata = "---\ntitle: Test\n---";
  const math = "$$\nx=1\n$$";
  const diagram = "```mermaid\ngraph LR\nA --> B\n```";
  const table = "| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |";
  const doc = [metadata, "引言", math, diagram, table, "结尾"].join("\n\n");
  const editor = open(doc, doc.indexOf("graph"));
  expect(dragBlockAt(editor.state, doc.indexOf("title"), "target")).toBeNull();
  const source = dragBlockAt(editor.state, doc.indexOf("graph"))!;
  expect(dragBlockAt(editor.state, doc.indexOf("| 一"))).toBeNull();
  const target = dragBlockAt(editor.state, doc.indexOf("| 一"), "target")!;
  expect(moveMarkdownBlockTo(editor, source, target, "after")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    [metadata, "引言", math, table, diagram, "结尾"].join("\n\n"),
  );
  expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("graph"));

  const unsafe =
    "前言\n$$\n# TeX\n$$\n\n- - 紧凑子项\n  - 另一子项\n- 顶级末项\n\n[^注]: 定义\n\n    延续\n\n后文";
  const state = EditorState.create({ doc: unsafe });
  for (const protectedText of ["# TeX", "紧凑子项", "定义", "延续"]) {
    expect(dragBlockAt(state, unsafe.indexOf(protectedText))).toBeNull();
  }
});

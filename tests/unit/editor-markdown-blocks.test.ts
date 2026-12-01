// @vitest-environment jsdom

import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import {
  deleteMarkdownBlocks,
  insertParagraphBesideBlock,
  selectMarkdownBlocks,
} from "@/features/editor/markdown/move-markdown-block";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
  vi.restoreAllMocks();
});

function open(doc: string, anchor: number, head = anchor, readOnly = false) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [
        history(),
        EditorState.allowMultipleSelections.of(true),
        EditorState.readOnly.of(readOnly),
      ],
    }),
  });
  return view;
}

function selectedText(editor: EditorView) {
  const { from, to } = editor.state.selection.main;
  return editor.state.sliceDoc(from, to);
}

it("selects a whole paragraph and preserves a backward selection over adjacent Markdown blocks", () => {
  const paragraph = "第一行  \n仍是同段";
  const heading = "## 小节";
  const doc = `${paragraph}\n\n${heading}\n\n小节正文`;
  const editor = open(doc, doc.indexOf("仍是") + 1);
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(paragraph);

  editor.dispatch({ selection: { anchor: doc.indexOf("小节") + 1, head: 2 } });
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(`${paragraph}\n\n${heading}`);
  expect(editor.state.selection.main.head).toBe(0);

  editor.dispatch({ selection: { anchor: doc.indexOf("小节") } });
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(heading);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("stops a forward selection before an adjacent heading touched only in its indentation", () => {
  const doc = "删除这段\n\n  ## 保留标题\n\n尾部";
  const edge = doc.indexOf("  ##") + 1;
  const editor = open(doc, 0, edge);
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("  ## 保留标题\n\n尾部");
});

it("selects only touched text in either direction and leaves whitespace-only ranges alone", () => {
  const doc = "  ## 保留标题  \n\n接下来一段";
  const trailingSpaces = doc.indexOf("  \n");
  const start = doc.indexOf("接下来");
  const editor = open(doc, start + 1, trailingSpaces + 1);
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe("接下来一段");
  expect(editor.state.selection.main.head).toBe(start);
  editor.dispatch({ selection: { anchor: 0, head: 1 } });
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: 1 } });
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe("  ## 保留标题  ");
});

it("does not include the outer marker in a compact nested item's selection or deletion", () => {
  const doc = "- - inner\n  - inner next\n- outer next";
  const editor = open(doc, doc.indexOf("inner"));
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe("- inner");
  expect(editor.state.selection.main.from).toBe(2);
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("- \n  - inner next\n- outer next");
});

it("selects and deletes an innermost list item with its descendants without changing its siblings", () => {
  const item = "  - 子项甲\n    - 孙项一\n    - 孙项二  ";
  const doc = `- 父项\n${item}\n  - 子项乙\n- 其他`;
  const editor = open(doc, doc.indexOf("子项甲"));
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(item);
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("- 父项\n  - 子项乙\n- 其他");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(selectedText(editor)).toBe(item);
});

it("removes all selected siblings and their empty nested list without touching the parent item", () => {
  const first = "  - 子项甲";
  const second = "  - 子项乙";
  const doc = `- 父项\n${first}\n${second}\n- 其他`;
  const editor = open(doc, doc.indexOf("子项乙") + 2, doc.indexOf("子项甲") + 1);
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(`${first}\n${second}`);
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("- 父项\n- 其他");
});

it("deletes the sole root list with its own separators and retains the rest of the document", () => {
  const doc = "前文\n\n1. 项目\n   - 子项\n\n后文\n";
  const editor = open(doc, doc.indexOf("项目"));
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("前文\n\n后文\n");
});

it("selects complete quote, fenced code and explicit table units independently of the body selection", () => {
  const quote = "> 引用\n>\n> - 引用列表";
  const code = "```md\n\n# 字面量\n```";
  const table = "| 甲 | 乙 |\n| --- | --- |\n| x | y |";
  const doc = [quote, code, table, "尾声"].join("\n\n");
  const editor = open(doc, doc.indexOf("引用列表"));
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(quote);
  editor.dispatch({ selection: { anchor: doc.indexOf("# 字面量") - 1 } });
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(code);
  expect(selectMarkdownBlocks(editor, doc.indexOf("| x"))).toBe(false);
  expect(selectMarkdownBlocks(editor, doc.indexOf(table))).toBe(true);
  expect(selectedText(editor)).toBe(table);

  editor.dispatch({ selection: { anchor: 0 } });
  expect(deleteMarkdownBlocks(editor, doc.indexOf(table))).toBe(true);
  expect(editor.state.doc.toString()).toBe([quote, code, "尾声"].join("\n\n"));
});

it("isolates deletion in undo history and uses an existing separator to keep neighbors distinct", () => {
  const doc = "前文\n# 删除\n后文";
  const editor = open(doc, doc.indexOf("删除"));
  editor.dispatch({ changes: { from: doc.length, insert: "。" }, userEvent: "input.type" });
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("前文\n\n后文。");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(`${doc}。`);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(redo(editor)).toBe(true);
  expect(redo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("前文\n\n后文。");
});

it("declines deletion that would combine two separate lists or remove existing front matter", () => {
  const doc = "\uFEFF---\ntitle: 样例\n---\n\n- 甲\n\n分隔\n\n- 乙\n";
  const editor = open(doc, doc.indexOf("样例"));
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: doc.indexOf("分隔") } });
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
});

it("preserves the BOM and prevents the next lines from becoming newly active front matter", () => {
  const first = "\uFEFF先说明";
  const rest = "\n\n---\ntitle: 仍是正文\n---\n\n正文";
  const editor = open(first + rest, first.indexOf("说明"));
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe("先说明");
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(`\uFEFF${rest}`);
});

it("selects a complete rendered display formula split into several Markdown syntax nodes", () => {
  const formula = "$$\n# x\n$$";
  const doc = `前文\n\n${formula}\n\n后文`;
  const start = doc.indexOf("# x");
  const editor = open(doc, start + 2, start + 1);
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: start + 3, head: start + 2 } });
  expect(selectMarkdownBlocks(editor)).toBe(true);
  expect(selectedText(editor)).toBe(formula);
  expect(editor.state.selection.main.head).toBe(doc.indexOf("$$"));
  expect(deleteMarkdownBlocks(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("前文\n\n后文");
});

it("declines selecting just part of a rendered formula or widening it into its neighboring prose", () => {
  const formula = "$$\n# x\n$$";
  const doc = `前文\n${formula}\n\n后文`;
  const editor = open(doc, doc.indexOf("# x") + 2);
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: 0, head: doc.indexOf("# x") + 2 } });
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("leaves ambiguous cross-level, multi-range, read-only and composing deletions alone", () => {
  const doc = "- 父项\n  - 子项\n- 下一项\n\n尾声";
  const editor = open(doc, doc.indexOf("子项"), doc.indexOf("下一项") + 1);
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({
    selection: EditorSelection.create([
      EditorSelection.cursor(2),
      EditorSelection.cursor(doc.indexOf("尾声")),
    ]),
  });
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: doc.indexOf("尾声") } });
  vi.spyOn(editor, "compositionStarted", "get").mockReturnValue(true);
  expect(selectMarkdownBlocks(editor)).toBe(false);
  expect(deleteMarkdownBlocks(editor)).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);

  editor.destroy();
  const readOnly = open(doc, doc.indexOf("尾声"), doc.indexOf("尾声"), true);
  expect(selectMarkdownBlocks(readOnly)).toBe(true);
  expect(deleteMarkdownBlocks(readOnly)).toBe(false);
  expect(readOnly.state.doc.toString()).toBe(doc);
});

it.each([
  ["# 标题", "标题"],
  ["下划线标题\n===", "标题"],
  ["引用说明第一行\n第二行", "第二行"],
  ["- 父项\n  - 子项\n- 最后列表项", "子项"],
  ["> 引用\n> - 引用中的项目\n>   - 子项", "子项"],
  ["```js\nconsole.log(3)\n```", "console"],
  ["| 一 | 二 |\n| --- | --- |\n| 阶段 | 完成 |", "阶段"],
  ["$$\n# x\n$$", "# x"],
] as const)("places text outside the entire top-level block (%s)", (doc, word) => {
  const editor = open(doc, doc.indexOf(word) + 1);
  expect(insertParagraphBesideBlock(editor, "before")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`\n\n${doc}`);
  expect(editor.state.selection.main.head).toBe(0);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(editor.state.selection.main.head).toBe(doc.indexOf(word) + 1);
  expect(insertParagraphBesideBlock(editor, "after")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`${doc}\n\n`);
  expect(editor.state.selection.main.head).toBe(doc.length + 2);
});

it("uses both outer owners for a reversed selection across a heading and nested list", () => {
  const list = "- 父项\n  - 子项\n- 两项";
  const doc = `# 标题\n\n${list}\n\n ## 旁边的标题`;
  const start = doc.indexOf("标题");
  const end = doc.indexOf("子项") + 1;
  const editor = open(doc, end, start);
  expect(insertParagraphBesideBlock(editor, "after")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`# 标题\n\n${list}\n\n\n\n ## 旁边的标题`);
  expect(editor.state.selection.main.head).toBe(doc.indexOf(list) + list.length + 2);
  expect(undo(editor)).toBe(true);
  expect(editor.state.selection.main).toMatchObject({ anchor: end, head: start });

  editor.dispatch({ selection: { anchor: doc.indexOf(" ##") + 1, head: start } });
  expect(insertParagraphBesideBlock(editor, "after")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`# 标题\n\n${list}\n\n\n\n ## 旁边的标题`);
});

it("reuses a writable blank without recording a document undo entry", () => {
  const doc = "# 标题\n\n\n\n正文";
  const editor = open(doc, doc.indexOf("标题"));
  expect(insertParagraphBesideBlock(editor, "after")).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(editor.state.selection.main.head).toBe(6);
  expect(undo(editor)).toBe(false);
});

it("places text on either side of display delimiters even alongside tight prose", () => {
  const formula = "$$\n# x\n$$";
  const doc = `前文\n${formula}\n尾声`;
  const editor = open(doc, doc.indexOf("# x") + 2);
  expect(insertParagraphBesideBlock(editor, "before")).toBe(true);
  editor.dispatch(editor.state.replaceSelection("上方"));
  expect(editor.state.doc.toString()).toBe(`前文\n\n上方\n\n${formula}\n尾声`);
  editor.dispatch({ selection: { anchor: editor.state.doc.toString().indexOf("# x") + 2 } });
  expect(insertParagraphBesideBlock(editor, "after")).toBe(true);
  editor.dispatch(editor.state.replaceSelection("下方"));
  expect(editor.state.doc.toString()).toBe(`前文\n\n上方\n\n${formula}\n\n下方\n\n尾声`);
});

it.each([
  ["```js\n未闭合的代码", "未闭合"],
  ["<!--\n未闭合的注释", "未闭合"],
  ["<script>\n未闭合的 HTML 块", "未闭合"],
  ["$$\n未闭合的公式", "未闭合"],
] as const)("accepts only the safe side of an unclosed block (%s)", (doc, text) => {
  const editor = open(doc, doc.indexOf(text));
  expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
  expect(insertParagraphBesideBlock(editor, "before")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`\n\n${doc}`);
  expect(editor.state.selection.main.head).toBe(0);
});

it("protects existing YAML and preserves a BOM when a paragraph is placed ahead of the first block", () => {
  const yaml = "\uFEFF---\ntitle: 测试\n---\n";
  const doc = `${yaml}正文`;
  const editor = open(doc, doc.indexOf("测试"));
  expect(insertParagraphBesideBlock(editor, "before")).toBe(false);
  expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
  editor.dispatch({ selection: { anchor: doc.indexOf("正文") } });
  expect(insertParagraphBesideBlock(editor, "before")).toBe(true);
  expect(editor.state.doc.toString()).toBe(`${yaml}\n\n\n正文`);
  expect(editor.state.selection.main.head).toBe(yaml.length + 1);

  editor.destroy();
  const bom = open("\uFEFF# 标题", 3);
  expect(insertParagraphBesideBlock(bom, "before")).toBe(true);
  expect(bom.state.doc.toString()).toBe("\uFEFF\n\n# 标题");
  expect(bom.state.selection.main.head).toBe(1);
});

it("keeps incomplete metadata untouched but allows a leading ordinary thematic break", () => {
  const yaml = "---\n# 待选属性\n\ntitle: 待写完";
  const editor = open(yaml, yaml.indexOf("待写完"));
  for (const anchor of [1, yaml.indexOf("待选属性"), yaml.indexOf("待写完")]) {
    editor.dispatch({ selection: { anchor } });
    expect(insertParagraphBesideBlock(editor, "before")).toBe(false);
    expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
    expect(editor.state.selection.main.head).toBe(anchor);
  }
  expect(editor.state.doc.toString()).toBe(yaml);
  expect(undo(editor)).toBe(false);
  editor.destroy();

  const thematic = open("---\n# 标题\n普通正文", 1);
  expect(insertParagraphBesideBlock(thematic, "after")).toBe(true);
  expect(thematic.state.doc.toString()).toBe("---\n\n\n\n# 标题\n普通正文");
});

it("requires a block and a sole editable noncomposing cursor or selection", () => {
  const doc = "甲\n\n乙";
  const editor = open(doc, 2);
  expect(insertParagraphBesideBlock(editor, "before")).toBe(false);
  editor.dispatch({ selection: { anchor: 1, head: 3 } });
  expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
  editor.dispatch({
    selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(3)]),
  });
  expect(insertParagraphBesideBlock(editor, "before")).toBe(false);
  editor.dispatch({ selection: { anchor: 0 } });
  vi.spyOn(editor, "compositionStarted", "get").mockReturnValue(true);
  expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  editor.destroy();

  const readOnly = open(doc, 0, 0, true);
  expect(insertParagraphBesideBlock(readOnly, "after")).toBe(false);
  expect(readOnly.state.doc.toString()).toBe(doc);
});

it("respects editor editability and a vetoed CodeMirror transaction", () => {
  const doc = "# 原文";
  const editor = open(doc, 2);
  editor.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.changeFilter.of(() => false)),
  });
  expect(insertParagraphBesideBlock(editor, "after")).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(editor.state.selection.main.head).toBe(2);
  expect(undo(editor)).toBe(false);
  editor.destroy();

  const locked = open(doc, 2);
  locked.dispatch({ effects: StateEffect.appendConfig.of(EditorView.editable.of(false)) });
  expect(insertParagraphBesideBlock(locked, "before")).toBe(false);
  expect(locked.state.doc.toString()).toBe(doc);
  expect(locked.state.selection.main.head).toBe(2);
});

// @vitest-environment jsdom

import { history, undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteCurrentLine } from "@/features/editor/markdown/delete-current-line";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
  vi.restoreAllMocks();
});

function open(doc: string, anchor: number, head = anchor, extensions: Extension = []) {
  view?.destroy();
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [history(), extensions],
    }),
  });
  return view;
}

describe("delete line or sentence", () => {
  it("deletes only the chosen sentence, skipping syntax in links and code, in one undo", () => {
    const source = "第一句。 第二句包含 **强调**、[链接](example.md) 和 `fmt. call`。 最后一句。";
    const editor = open(source, source.indexOf("链接"));
    expect(deleteCurrentLine(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe("第一句。 最后一句。");
    expect(editor.state.selection.main.head).toBe("第一句。 ".length);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(source);
    expect(undo(editor)).toBe(false);
  });

  it("retains decimal, web and surrounding punctuation when deleting Latin sentences", () => {
    const source = "Version 2.5. Visit https://example.org/a.md for details! Keep this.";
    const editor = open(source, source.indexOf("example"));
    expect(deleteCurrentLine(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe("Version 2.5. Keep this.");

    const last = open("Keep this. Remove this?", 14);
    expect(deleteCurrentLine(last)).toBe(true);
    expect(last.state.doc.toString()).toBe("Keep this.");
  });

  it("keeps list/task/quote/heading prefixes and a single separator between remaining sentences", () => {
    for (const [source, selected, expected] of [
      ["- [x] 第一句。 最后一句。\n  - 子项", "最后", "- [x] 第一句。\n  - 子项"],
      ["> 第一句跨\n> 两行。 第二句。", "两行", "> 第二句。"],
      ["## 第一句。 第二句。 ##", "第一", "## 第二句。 ##"],
      ["**第一句。第二句。** 后文。", "第一", "**第二句。** 后文。"],
    ]) {
      const editor = open(source!, source!.indexOf(selected!));
      expect(deleteCurrentLine(editor), source).toBe(true);
      expect(editor.state.doc.toString()).toBe(expected);
    }
  });

  it("deletes literal body lines in fences and display math without touching delimiters", () => {
    const source = "- ```js\n  keep();\n  erase();\n  ```\n- 后项\n\n$$\na=1 \\\\\nb=2\n$$";
    const code = open(source, source.indexOf("erase"));
    expect(deleteCurrentLine(code)).toBe(true);
    const withoutCode = source.replace("  erase();\n", "");
    expect(code.state.doc.toString()).toBe(withoutCode);
    const math = open(withoutCode, withoutCode.indexOf("b=2"));
    expect(deleteCurrentLine(math)).toBe(true);
    expect(math.state.doc.toString()).toBe(withoutCode.replace("b=2\n", ""));
    for (const forbidden of ["```js", "$$"]) {
      const editor = open(source, source.indexOf(forbidden));
      expect(deleteCurrentLine(editor)).toBe(false);
      expect(editor.state.doc.toString()).toBe(source);
    }
  });

  it("removes empty lines and empty blocks but refuses changed list/table/heading structure", () => {
    const body = "第一段。\n\n第二段。";
    const between = open(body, "第一段。\n".length);
    expect(deleteCurrentLine(between)).toBe(true);
    expect(between.state.doc.toString()).toBe("第一段。\n第二段。");
    const empty = open("- \n- 数据", 1);
    expect(deleteCurrentLine(empty)).toBe(true);
    expect(empty.state.doc.toString()).toBe("- 数据");

    for (const [source, position] of [
      ["| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |", 3],
      ["唯一标题\n---\n\n后文", 2],
      ["两个标题。 保留标题。\n---", "两个标题。 保留标题。\n".length],
      ["---\ntitle: 说明\n---\n正文", 6],
    ] as const) {
      const editor = open(source, position);
      expect(deleteCurrentLine(editor), source).toBe(false);
      expect(editor.state.doc.toString()).toBe(source);
    }
  });

  it("source mode deletes whole original lines and excludes a next-line selection endpoint", () => {
    const source = "\uFEFF# 标题\r\n- 项目\r\n保留\r\n末尾";
    const normalized = source.replaceAll("\r\n", "\n");
    const editor = open(source, normalized.indexOf("保留"), 2);
    expect(deleteCurrentLine(editor, true)).toBe(true);
    expect(editor.state.doc.toString()).toBe("\uFEFF保留\n末尾");
    expect(editor.state.selection.main.head).toBe(1);
    editor.dispatch({ selection: { anchor: editor.state.doc.length } });
    expect(deleteCurrentLine(editor, true)).toBe(true);
    expect(editor.state.doc.toString()).toBe("\uFEFF保留");
    expect(undo(editor)).toBe(true);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(normalized);
  });

  it("refuses keyboard mutations during composition, read-only or transaction veto", () => {
    const source = "甲。 乙。";
    const readonly = open(source, 0, 0, EditorState.readOnly.of(true));
    expect(deleteCurrentLine(readonly)).toBe(false);
    const readonlyView = open(source, 0, 0, EditorView.editable.of(false));
    expect(deleteCurrentLine(readonlyView)).toBe(false);
    const composing = open(source, 0);
    const started = vi.spyOn(composing, "compositionStarted", "get").mockReturnValue(true);
    expect(deleteCurrentLine(composing)).toBe(false);
    started.mockRestore();
    const veto = open(
      source,
      0,
      0,
      EditorState.changeFilter.of(() => false),
    );
    expect(deleteCurrentLine(veto)).toBe(false);
    expect(veto.state.doc.toString()).toBe(source);
  });
});

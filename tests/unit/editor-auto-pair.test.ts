// @vitest-environment jsdom

import { redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { createEditorExtensions } from "@/features/editor/editor-adapter";
import { editorAutoPair, type EditorAutoPair } from "@/features/editor/markdown/auto-pair";

let view: EditorView;
const both = { brackets: true, markdown: true };

function open(
  doc = "",
  selection = EditorSelection.single(doc.length),
  settings: EditorAutoPair = both,
) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection,
      extensions: [...createEditorExtensions(), editorAutoPair(settings)],
    }),
  });
}

function type(text: string, userEvent = "input.type") {
  const { state } = view;
  const { from, to } = state.selection.main;
  const fallback = () => state.update(state.replaceSelection(text), { userEvent });
  const handled = state
    .facet(EditorView.inputHandler)
    .some((handler) => handler(view, from, to, text, fallback));
  if (!handled) view.dispatch(fallback());
  return handled;
}

function enterText(characters: string) {
  for (const character of characters) type(character);
}

function assertDocument(text: string, anchor?: number, head = anchor) {
  expect(view.state.doc.toString()).toBe(text);
  if (anchor !== undefined) {
    expect(view.state.selection.main).toMatchObject({ anchor, head });
  }
}

afterEach(() => view.destroy());

describe("editor auto-pair", () => {
  it("adds parentheses, skips its own closing bracket and does not add an undo event for skipping", () => {
    open("前缀 ");
    expect(type("(")).toBe(true);
    assertDocument("前缀 ()", 4);
    expect(type(")")).toBe(true);
    assertDocument("前缀 ()", 5);
    expect(undo(view)).toBe(true);
    assertDocument("前缀 ");
    expect(redo(view)).toBe(true);
    assertDocument("前缀 ()");
  });

  it("leaves a manually authored closing character and an escaped bracket literal", () => {
    open("(x)", EditorSelection.single(2));
    expect(type(")")).toBe(false);
    assertDocument("(x))");
    view.dispatch({ changes: { from: 0, to: 4, insert: "\\" }, selection: { anchor: 1 } });
    expect(type("(")).toBe(false);
    assertDocument("\\(");
  });

  it("wraps reverse selections and keeps closing pairs after ordinary text input", () => {
    open("第一项", EditorSelection.single(3, 0));
    expect(type("[")).toBe(true);
    assertDocument("[第一项]", 4, 1);
    view.dispatch({ selection: { anchor: 4 } });
    type("。");
    expect(type("]")).toBe(true);
    assertDocument("[第一项。]", 6);
  });

  it("deletes an automatic empty pair with Backspace while manual pairs keep normal Backspace", () => {
    open();
    type("{");
    expect(
      runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Backspace" }), "editor"),
    ).toBe(true);
    assertDocument("", 0);
    type("{", "input.type.compose");
    type("}");
    view.dispatch({ selection: { anchor: 1 } });
    expect(
      runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Backspace" }), "editor"),
    ).toBe(true);
    assertDocument("}", 0);
  });

  it.each(["*", "_"])("types full double %s emphasis without duplicating its ending", (char) => {
    open("前缀 ");
    enterText(char.repeat(2) + "加粗" + char.repeat(2) + " 完");
    assertDocument("前缀 " + char.repeat(2) + "加粗" + char.repeat(2) + " 完");
  });

  it("uses double strike and highlight markers and keeps the original reverse selection", () => {
    open("需要保留", EditorSelection.single(4, 0));
    type("~");
    assertDocument("~~需要保留~~", 6, 2);
    expect(undo(view)).toBe(true);
    expect(type("=")).toBe(true);
    assertDocument("==需要保留==", 6, 2);
  });

  it("encodes spaces in superscript and leaves selection-only symbols literal at an empty caret", () => {
    open("前缀 有 空", EditorSelection.single(6, 3));
    expect(type("^")).toBe(true);
    assertDocument("前缀 ^有\\ 空^", 8, 4);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    enterText("~^=");
    assertDocument("前缀 ^有\\ 空^~^=");
  });

  it("keeps a bullet, fenced code, word apostrophe and an in-word underscore literal", () => {
    open();
    enterText("* 条目\n```ts\nconst code = `x`;\n```\n\nIt's test_name");
    assertDocument("* 条目\n```ts\nconst code = `x`;\n```\n\nIt's test_name");
  });

  it("pairs inline math without changing currency or block delimiters", () => {
    open("算式 ");
    enterText("$x$；金额 $19 和\n$$\nx ` y\n$$");
    assertDocument("算式 $x$；金额 $19 和\n$$\nx ` y\n$$");
  });

  it("keeps Markdown pairing out of front matter and existing inline code", () => {
    const doc = "---\ntitle: x  next\n---\n\n`y  next`";
    open(doc, EditorSelection.single(doc.indexOf("  ") + 1));
    expect(type("$")).toBe(false);
    view.dispatch({ selection: { anchor: view.state.doc.toString().lastIndexOf("  ") + 1 } });
    expect(type("*")).toBe(false);
    assertDocument("---\ntitle: x $ next\n---\n\n`y * next`");
  });

  it("does not treat dollars in an earlier fenced code block as an open display formula", () => {
    open("```sh\n$$\n```\n正文 ");
    expect(type("*")).toBe(true);
    assertDocument("```sh\n$$\n```\n正文 **");
  });

  it("pairs multiple selections in one undo without changing the direction of the main selection", () => {
    open(
      "甲 乙",
      EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(3, 2)], 1),
    );
    type('"');
    assertDocument('"甲" "乙"', 6, 5);
    expect(undo(view)).toBe(true);
    assertDocument("甲 乙", 3, 2);
  });

  it("does not pair paste or composed changes and keeps preferences independent", () => {
    open("前缀 ", undefined, { brackets: true, markdown: false });
    expect(type("(", "input.paste")).toBe(false);
    expect(type("*")).toBe(false);
    expect(type('"', "input.type.compose")).toBe(false);
    assertDocument('前缀 (*"');
  });
});

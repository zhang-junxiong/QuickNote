// @vitest-environment jsdom

import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { chineseTyping, type EditorChineseTyping } from "@/features/editor/markdown/chinese-typing";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view?.dom.remove();
  view = undefined;
});

function open(
  doc: string,
  caret = doc.length,
  settings: EditorChineseTyping = { spacing: true, cornerQuotes: true },
  readOnly = false,
): EditorView {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: caret },
      extensions: [history(), chineseTyping(settings), EditorState.readOnly.of(readOnly)],
    }),
  });
  return view;
}

function type(editor: EditorView, insert: string, userEvent = "input.type") {
  const from = editor.state.selection.main.from;
  editor.dispatch({
    changes: { from, to: editor.state.selection.main.to, insert },
    selection: { anchor: from + insert.length },
    userEvent,
  });
}

function compose(editor: EditorView, kind: "compositionstart" | "compositionend", data: string) {
  editor.contentDOM.dispatchEvent(new CompositionEvent(kind, { data, bubbles: true }));
}

async function afterComposition() {
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
}

it("adds newly typed spacing on both sides, leaves old boundaries untouched and undoes once", () => {
  const editor = open("历史A文。中文", 6);
  type(editor, "API");
  expect(editor.state.doc.toString()).toBe("历史A文。中 API 文");
  expect(editor.state.selection.main.head).toBe(10);
  type(editor, "2");
  expect(editor.state.doc.toString()).toBe("历史A文。中 API2 文");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("历史A文。中文");
});

it("only changes newly completed matched quote pairs, including mixed corner nesting", () => {
  const original = "历史“保持”与 O’Brien。新句“English ‘内层";
  const editor = open(original);
  type(editor, "’");
  expect(editor.state.doc.toString()).toBe("历史“保持”与 O’Brien。新句“English 『内层』");
  type(editor, "”");
  expect(editor.state.doc.toString()).toBe("历史“保持”与 O’Brien。新句「English 『内层』」");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(original);
});

it.each([
  "`代码标记`",
  "文字 与 `代码标记",
  "围栏\n\n~~~md\n标记\n~~~",
  "字词 $x=标记$",
  "$$\n标记",
  "标题\n\n[链接](路径/标记.md)",
  "前文[链接](标记",
  "前文[链接](附件(标记",
  '当作 <span title="标记">样式</span>',
  "当作 <b>标记</b>",
  "路径/笔记标记.md",
  "| 标题 |\n| --- |\n| 标记 |",
  "---\ntitle: 标记\n---",
])("keeps protected Markdown literal %s", (source) => {
  const editor = open(source, source.indexOf("标记") + 1);
  type(editor, "A");
  expect(editor.state.doc.toString()).toBe(source.replace("标记", "标A记"));
});

it.each([
  "正文 \\` 与标记",
  "正文 `已闭合` 与标记",
  '正文 <span title="`x">标注</span> 与标记',
  "正文 [链接](folder/file.md) 与标记",
])("still formats later prose after a literal or closed link %s", (source) => {
  const editor = open(source, source.indexOf("标记") + 1);
  type(editor, "A");
  expect(editor.state.doc.toString()).toBe(source.replace("标记", "标 A 记"));
});

it("ignores paste, programmatic edits, read-only states and each disabled rule", () => {
  const original = "中文“稿";
  const editor = open(original, 1, { spacing: false, cornerQuotes: true });
  type(editor, "A");
  type(editor, "B", "input.paste");
  type(editor, "C", "input");
  expect(editor.state.doc.toString()).toBe("中ABC文“稿");
  editor.dispatch({ selection: { anchor: editor.state.doc.length } });
  type(editor, "”", "input.paste");
  expect(editor.state.doc.toString()).toBe("中ABC文“稿”");

  const disabled = EditorState.create({
    doc: original,
    extensions: [chineseTyping({ spacing: true, cornerQuotes: false })],
  });
  expect(
    disabled
      .update({ changes: { from: 4, insert: "”" }, userEvent: "input.type" })
      .newDoc.toString(),
  ).toBe("中文“稿”");
  const readonly = EditorState.create({
    doc: "中",
    extensions: [
      chineseTyping({ spacing: true, cornerQuotes: true }),
      EditorState.readOnly.of(true),
    ],
  });
  expect(
    readonly
      .update({ changes: { from: 1, insert: "A" }, userEvent: "input.type" })
      .newDoc.toString(),
  ).toBe("中A");
});

it("does not format candidate updates and joins the finalized IME edit in the same undo", async () => {
  const editor = open("历史A。版本API");
  const start = editor.state.doc.length;
  compose(editor, "compositionstart", "");
  type(editor, "中", "input.type.compose.start");
  expect(editor.state.doc.toString()).toBe("历史A。版本API中");
  editor.dispatch({
    changes: { from: start, to: start + 1, insert: "中文" },
    selection: { anchor: start + 2 },
    userEvent: "input.type.compose",
  });
  compose(editor, "compositionend", "中文");
  await afterComposition();
  expect(editor.state.doc.toString()).toBe("历史A。版本API 中文");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("历史A。版本API");
});

it.each(["cancel", "stale", "paste", "retired"])(
  "never applies a postponed %s composition",
  async (mode) => {
    const editor = open("版本API");
    const start = editor.state.doc.length;
    compose(editor, "compositionstart", "");
    type(editor, "中文", "input.type.compose.start");
    compose(editor, "compositionend", mode === "cancel" ? "" : "中文");
    if (mode === "cancel")
      editor.dispatch({ changes: { from: start, to: start + 2 }, userEvent: "input.type.compose" });
    if (mode === "stale") editor.dispatch({ selection: { anchor: 0 }, userEvent: "select" });
    if (mode === "paste") type(editor, "A", "input.paste");
    if (mode === "retired") {
      editor.destroy();
      editor.dom.remove();
      view = undefined;
    }
    await afterComposition();
    expect(editor.state.doc.toString()).toBe(
      mode === "cancel" ? "版本API" : mode === "paste" ? "版本API中文A" : "版本API中文",
    );
  },
);

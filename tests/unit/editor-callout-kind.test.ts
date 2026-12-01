import { redo, undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { prepareCalloutKind, readEditorCallouts } from "@/features/editor/markdown/callout-editor";
import { canInsertCallout, insertCalloutBlock } from "@/features/editor/markdown/preview-insert";

let editor: EditorView | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

function open(source: string, from: number, to = from, readOnly = false) {
  editor = new EditorView({
    state: createEditorState(source, { readOnly }),
    parent: document.body,
  });
  editor.dispatch({ selection: EditorSelection.single(from, to) });
  return editor;
}

it("replaces only the original callout marker, preserving backward selection and one undo", () => {
  const source = "前文\n\n >\t[!NoTe]  \n > 保留 **格式**\n > 继续\n\n后文";
  const selected = "**格式**";
  const from = source.indexOf(selected);
  const editor = open(source, from + selected.length, from);
  const action = prepareCalloutKind(editor)!;
  expect(action.kind).toBe("note");
  expect(action.apply("warning")).toBe(true);
  expect(editor.state.doc.toString()).toBe(source.replace("[!NoTe]", "[!WARNING]"));
  expect(editor.state.selection.main).toMatchObject({
    anchor: from + selected.length + 3,
    head: from + 3,
  });
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source);
  expect(redo(editor)).toBe(true);
  expect(readEditorCallouts(editor.state, 0, editor.state.doc.length)).toMatchObject([
    { kind: "warning" },
  ]);
});

it("converts an ordinary quote by adding a marker and quoted blank line before untouched body", () => {
  const source = [
    "前文",
    "",
    "  > [参考]: <附件.md>",
    "  >",
    "  > **正文**",
    "  >",
    "  > > 原引用",
    "",
    "尾文 [连接][参考]",
  ].join("\n");
  const from = source.indexOf("正文") + 1;
  const editor = open(source, from);
  const action = prepareCalloutKind(editor)!;
  expect(action.kind).toBeNull();
  expect(action.apply("tip")).toBe(true);
  const prefix = "  > [!TIP]\n  >\n";
  const actual = editor.state.doc.toString();
  expect(actual).toBe(source.replace("  > [参考]", prefix + "  > [参考]"));
  expect(editor.state.selection.main.head).toBe(from + prefix.length);
  expect(readEditorCallouts(editor.state, 0, editor.state.doc.length)).toMatchObject([
    { kind: "tip" },
  ]);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(source);
});

it("inserts the chosen GitHub callout type at an allowed block boundary", () => {
  const original = "现有正文";
  const editor = open(original, original.length);
  expect(canInsertCallout(editor)).toBe(true);
  expect(insertCalloutBlock(editor, "caution")).toBe(true);
  const actual = editor.state.doc.toString();
  expect(actual).toBe("现有正文\n\n> [!CAUTION]\n> 提示内容\n\n");
  expect(
    editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to),
  ).toBe("提示内容");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(original);
});

it("keeps same-kind no-op and rejects a stale document or selection", () => {
  const source = "> [!NOTE]\n> 第一处文字\n\n第二处文字";
  const editor = open(source, source.indexOf("第一处"));
  const same = prepareCalloutKind(editor)!;
  expect(same.apply("note")).toBe(true);
  expect(undo(editor)).toBe(false);
  editor.dispatch({ selection: { anchor: source.indexOf("第二处") } });
  expect(same.apply("warning")).toBe(false);
  editor.dispatch({ selection: { anchor: source.indexOf("第一处") } });
  const stale = prepareCalloutKind(editor)!;
  editor.dispatch({ changes: { from: source.length, insert: "更新" } });
  expect(stale.apply("warning")).toBe(false);
  expect(editor.state.doc.toString()).toBe(source + "更新");
});

it.each([
  ["> 正文和 `代码`\n", "代码"],
  ["> 正文和 $x+1$", "x+1"],
  ["> 正文\n> > 内层引用", "内层引用"],
  ["```markdown\n> 引用字面\n```", "引用字面"],
  ["$$\n> 未闭合公式", "未闭合公式"],
])("declines literal or nested scope %j", (source, target) => {
  const editor = open(source, source.indexOf(target) + 1);
  expect(prepareCalloutKind(editor)).toBeNull();
  expect(canInsertCallout(editor)).toBe(false);
  expect(insertCalloutBlock(editor, "important")).toBe(false);
  expect(editor.state.doc.toString()).toBe(source);
});

it("declines cross-block selections and a read-only quote", () => {
  const source = "> 第一段\n\n> 另一个引用";
  const editor = open(source, 3, source.length);
  expect(prepareCalloutKind(editor)).toBeNull();
  expect(canInsertCallout(editor)).toBe(false);
  editor.destroy();
  const readonly = open(source, 3, 3, true);
  expect(prepareCalloutKind(readonly)).toBeNull();
  expect(canInsertCallout(readonly)).toBe(false);
});

it.each(["```md\n代码\n```", "$$\nx+1\n$$", "> 普通引用"])(
  "does not insert in a protected opener when the caret is at its first character",
  (source) => {
    const editor = open(source, 0);
    expect(canInsertCallout(editor)).toBe(false);
    expect(insertCalloutBlock(editor, "tip")).toBe(false);
    expect(editor.state.doc.toString()).toBe(source);
  },
);

it("preserves a document BOM on insertion at an empty beginning", () => {
  const editor = open("\uFEFF", 1);
  expect(insertCalloutBlock(editor, "important")).toBe(true);
  expect(editor.state.doc.toString()).toBe("\uFEFF\n\n> [!IMPORTANT]\n> 提示内容\n\n");
  expect(readEditorCallouts(editor.state, 0, editor.state.doc.length)).toMatchObject([
    { kind: "important" },
  ]);
});

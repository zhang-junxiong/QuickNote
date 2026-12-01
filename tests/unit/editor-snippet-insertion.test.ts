// @vitest-environment jsdom

import { completionStatus } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import { renderNoteSnippet } from "@/features/editor/note-snippets";

const context = { title: "📝 {{time}}", now: new Date(2026, 11, 1, 8, 3), selection: "" };
let adapter: EditorAdapter | undefined;
const stubGeometry = !Range.prototype.getClientRects;

beforeAll(() => {
  if (!stubGeometry) return;
  Object.defineProperties(Range.prototype, {
    getClientRects: { value: () => [], configurable: true },
    getBoundingClientRect: { value: () => new DOMRect(), configurable: true },
  });
});

afterAll(() => {
  if (!stubGeometry) return;
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(doc = "", mode: "inline" | "source" = "inline") {
  adapter = createCodeMirrorAdapter({ parent: document.body, initial: doc, mode });
  const view = EditorView.findFromDOM(document.querySelector(".cm-editor")!)!;
  adapter.setSelection(doc.length);
  const key = (key: string, extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
    view.contentDOM.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = (text: string) =>
    view.dispatch({ ...view.state.replaceSelection(text), userEvent: "input.type" });
  const selections = () =>
    view.state.selection.ranges.map(({ from, to }) => view.state.sliceDoc(from, to));
  return { editor: adapter, view, key, type, selections };
}

it("expands documented values once and inserts literal braces and unknown variables", () => {
  const { editor, selections } = open("原选区 ${JS}", "source");
  editor.setSelection(0, editor.getValue().length);
  const target = editor.prepareSnippetInsertion()!;
  const text =
    "\uFEFF{{title}} {{date}} {{time}}\r\n{{selection}} \\{{date}} \\{x} #{x} {{clipboard}}";
  const expanded = renderNoteSnippet(text, { ...context, selection: target.selection });
  expect(target.apply(expanded)).toBe(true);
  expect(editor.getValue()).toBe(
    "📝 {{time}} 2026-12-01 08:03\n原选区 ${JS} {{date}} \\{x} #{x} {{clipboard}}",
  );
  expect(selections()).toEqual([""]);
  editor.undo();
  expect(editor.getValue()).toBe("原选区 ${JS}");
  expect(selections()).toEqual(["原选区 ${JS}"]);
});

it("cycles and mirrors numbered fields, ordering by number instead of appearance", () => {
  const { editor, view, key, type, selections } = open("段落\n\n");
  const template = "{{2:后填}} {{1:先填}} {{1:先填}}{{cursor}} 完成";
  expect(editor.prepareSnippetInsertion()?.apply(renderNoteSnippet(template, context))).toBe(true);
  expect(selections()).toEqual(["先填", "先填"]);
  expect(key("Tab", { shiftKey: true })).toBe(true);
  expect(selections()).toEqual(["先填", "先填"]);
  type("🧪完成");
  expect(editor.getValue()).toBe("段落\n\n后填 🧪完成 🧪完成 完成");
  expect(key("Tab")).toBe(true);
  expect(selections()).toEqual(["后填"]);
  expect(key("Tab", { shiftKey: true })).toBe(true);
  expect(selections()).toEqual(["🧪完成", "🧪完成"]);
  expect(key("Tab")).toBe(true);
  expect(key("Tab")).toBe(true);
  expect(view.state.selection.main.head).toBe(editor.getValue().lastIndexOf(" 完成"));
  expect(selections()).toEqual([""]);
});

it("undoes only direct slash insertion and does not reintroduce the query", async () => {
  const { editor, view, key, type, selections } = open("前一段\n\n");
  type("/");
  type("action");
  await vi.waitFor(() => expect(completionStatus(view.state)).toBe("active"));
  expect(key("Enter")).toBe(true);
  expect(editor.getValue()).toBe("前一段\n\n- [ ] 行动事项｜负责人：姓名｜截止：日期");
  expect(selections()).toEqual(["行动事项"]);
  editor.undo();
  expect(editor.getValue()).toBe("前一段\n\n");
});

it("keeps adjacent empty fields distinct and maps the explicit cursor to its own side", () => {
  const { editor, view, key, type } = open();
  const plan = renderNoteSnippet("{{2:}}{{cursor}}{{1:}}!\n\t代码", context);
  expect(editor.prepareSnippetInsertion()?.apply(plan)).toBe(true);
  type("右");
  expect(key("Tab")).toBe(true);
  type("左");
  expect(key("Tab")).toBe(true);
  expect(editor.getValue()).toBe("左右!\n\t代码");
  expect(view.state.selection.main.head).toBe(1);
});

it("requires a separator between repeated fields so their carets cannot merge", () => {
  expect(() => renderNoteSnippet("开头 {{1:}}{{1:}} 结尾", context)).toThrow("需要分隔文字");
  expect(() => renderNoteSnippet("{{1:甲}}{{1:乙}}", context)).toThrow("需要分隔文字");
  const { editor, type } = open();
  expect(
    editor.prepareSnippetInsertion()?.apply(renderNoteSnippet("{{1:}} / {{1:}}", context)),
  ).toBe(true);
  type("内容");
  expect(editor.getValue()).toBe("内容 / 内容");
});

it("clears repeated selections on Escape and when switching to read-only", () => {
  const { editor, view, key } = open();
  const plan = renderNoteSnippet("{{1:一}} 和 {{1:一}}", context);
  expect(editor.prepareSnippetInsertion()?.apply(plan)).toBe(true);
  expect(view.state.selection.ranges.length).toBe(2);
  expect(key("Escape")).toBe(true);
  expect(view.state.selection.ranges.length).toBe(1);
  editor.undo();
  expect(editor.prepareSnippetInsertion()?.apply(plan)).toBe(true);
  editor.setReadOnly(true);
  expect(view.state.selection.ranges.length).toBe(1);
  expect(editor.prepareSnippetInsertion()).toBeNull();
});

it("rejects stale edits, selections and mode changes", () => {
  const { editor } = open("上一段\n\n");
  const plan = renderNoteSnippet("选区 {{selection}}", context);
  const oldText = editor.prepareSnippetInsertion()!;
  editor.setValue("新笔记正文");
  expect(oldText.apply(plan)).toBe(false);
  const oldSelection = editor.prepareSnippetInsertion()!;
  editor.setSelection(0, 1);
  expect(oldSelection.apply(plan)).toBe(false);
  const oldMode = editor.prepareSnippetInsertion()!;
  editor.setRenderMode("source");
  expect(oldMode.apply(plan)).toBe(false);
  expect(editor.getValue()).toBe("新笔记正文");
});

it.each([
  ["```js\nlet a = 1;\n```", "a ="],
  ["`x()`", "x("],
  ["---\ntitle: value\n---\n", "value"],
  ["[引用](file.md)", "file.md"],
  ["| H |\n|---|\n| cell |", "cell"],
])("blocks insertion into inline structural syntax %s", (doc, word) => {
  const { editor } = open(doc);
  editor.setSelection(doc.indexOf(word) + 1);
  expect(editor.prepareSnippetInsertion()).toBeNull();
});

it("rejects excessive expansion and field counts before insertion", () => {
  expect(() => renderNoteSnippet("{{1:x}} ".repeat(129), context)).toThrow("跳转位置过多");
  expect(() =>
    renderNoteSnippet("{{selection}}".repeat(3), {
      ...context,
      selection: "文".repeat(100_000),
    }),
  ).toThrow("片段太长");
});

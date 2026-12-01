// @vitest-environment jsdom

import { completionStatus, currentCompletions } from "@codemirror/autocomplete";
import { history, undo, redo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { quicknoteMarkdownExtensions } from "@/features/editor/markdown/markdown-extensions";
import { createSlashInsert } from "@/features/editor/markdown/slash-insert";

const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const bounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
const slot = new Compartment();
const editability = new Compartment();
let view: EditorView | undefined;

beforeAll(() => {
  if (!rects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      value: () => [],
      configurable: true,
    });
  if (!bounds)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      value: () => new DOMRect(),
      configurable: true,
    });
});

afterAll(() => {
  if (!rects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!bounds) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function insert(text: string) {
  return (editor: EditorView) => {
    editor.dispatch(editor.state.replaceSelection(text));
    return true;
  };
}

const commands = [
  { label: "二级标题", keywords: ["heading", "h2"], run: insert("## ") },
  { label: "代码块", keywords: ["code", "fence"], run: insert("```\n\n```") },
  { label: "有序列表", keywords: ["ordered list", "ol", "编号列表"], run: insert("1. ") },
];

function open(
  doc = "",
  selection = EditorSelection.single(doc.length),
  entries = commands,
  readOnly = false,
) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        markdown({ extensions: quicknoteMarkdownExtensions }),
        history(),
        EditorState.allowMultipleSelections.of(true),
        editability.of(EditorState.readOnly.of(readOnly)),
        slot.of(createSlashInsert(entries)),
      ],
    }),
  });
  view.focus();
  return view;
}

function type(editor: EditorView, text: string, userEvent = "input.type") {
  editor.dispatch({ ...editor.state.replaceSelection(text), userEvent });
}

function key(editor: EditorView, key: string, extra: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
  editor.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

function labels(editor: EditorView) {
  return currentCompletions(editor.state).map((completion) => completion.label);
}

async function expectLabels(editor: EditorView, expected: string[]) {
  await vi.waitFor(() => expect(labels(editor)).toEqual(expected), { interval: 5 });
}

it("anchors an accessible list, supports arrow selection and undoes an insertion without restoring its query", async () => {
  const editor = open();
  type(editor, "上一段\n\n");
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  expect(editor.dom.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe(
    "插入 Markdown 内容",
  );
  expect(editor.hasFocus).toBe(true);
  expect(key(editor, "ArrowDown")).toBe(true);
  expect(key(editor, "Enter")).toBe(true);
  expect(editor.state.doc.toString()).toBe("上一段\n\n```\n\n```");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("上一段\n\n");
  expect(redo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("上一段\n\n```\n\n```");
});

it("filters Chinese IME and English aliases while keeping text in the original editor", async () => {
  const editor = open();
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  type(editor, "da", "input.type.compose");
  editor.dispatch({
    changes: { from: 1, to: 3, insert: "代码" },
    selection: { anchor: 3 },
    userEvent: "input.type.compose",
  });
  await expectLabels(editor, ["代码块"]);
  expect(editor.state.doc.toString()).toBe("/代码");
  expect(key(editor, "Enter", { isComposing: true })).toBe(false);
  expect(editor.state.doc.toString()).toBe("/代码");
  expect(key(editor, "Escape")).toBe(true);
  expect(editor.state.doc.toString()).toBe("/代码");
  expect(completionStatus(editor.state)).toBeNull();

  editor.dispatch({ changes: { from: 0, to: 3 }, selection: { anchor: 0 } });
  type(editor, "/");
  type(editor, "ORDERED LIST");
  await expectLabels(editor, ["有序列表"]);
  const option = editor.dom.querySelector('[role="option"]')!;
  option.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true }));
  expect(editor.state.doc.toString()).toBe("/ORDERED LIST");
  option.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
  expect(editor.state.doc.toString()).toBe("1. ");
});

it("passes Enter through when aliases do not match and recovers from a backspace correction", async () => {
  const editor = open();
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  type(editor, "h2x");
  await expectLabels(editor, []);
  expect(key(editor, "Enter")).toBe(false);
  expect(editor.state.doc.toString()).toBe("/h2x");
  editor.dispatch({
    changes: { from: 3, to: 4 },
    selection: { anchor: 3 },
    userEvent: "delete.backward",
  });
  await expectLabels(editor, ["二级标题"]);
  expect(key(editor, "Enter")).toBe(true);
  expect(editor.state.doc.toString()).toBe("## ");
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.length).toBe(0);
});

it("restores a rejected command's literal query as ordinary undoable input", async () => {
  const command = vi.fn(() => false);
  const editor = open("记录\n\n", EditorSelection.single(4), [
    { label: "表格", keywords: ["table"], run: command },
  ]);
  type(editor, "/");
  type(editor, "table");
  await expectLabels(editor, ["表格"]);
  expect(key(editor, "Enter")).toBe(true);
  expect(command).toHaveBeenCalledTimes(1);
  expect(editor.state.doc.toString()).toBe("记录\n\n/table");
  expect(completionStatus(editor.state)).toBeNull();
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("记录\n\n");
});

it("retains the query through a thrown command without running another action", async () => {
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const editor = open("", EditorSelection.single(0), [
    {
      label: "失败",
      keywords: [],
      run: () => {
        throw new Error("expected test failure");
      },
    },
  ]);
  type(editor, "/");
  await expectLabels(editor, ["失败"]);
  expect(key(editor, "Enter")).toBe(true);
  expect(editor.state.doc.toString()).toBe("/");
  expect(completionStatus(editor.state)).toBeNull();
  expect(failure).toHaveBeenCalled();
});

it.each([
  ["", 0, "/", "input.paste"],
  ["", 0, "/", "input.type.compose"],
  ["", 0, "/h2", "input.type"],
  ["普通正文", 4, "/", "input.type"],
  ["```\n\n```", 4, "/", "input.type"],
] as const)(
  "does not activate for pastes, composition start, or ineligible content (%s)",
  async (doc, pos, input, event) => {
    const editor = open(doc, EditorSelection.single(pos));
    type(editor, input, event);
    expect(completionStatus(editor.state)).toBeNull();
    await Promise.resolve();
    expect(completionStatus(editor.state)).toBeNull();
    expect(editor.state.doc.toString()).toBe(doc.slice(0, pos) + input + doc.slice(pos));
    expect(key(editor, "Enter")).toBe(false);
  },
);

it("rejects read-only and multiple cursors without overriding Ctrl+Space", async () => {
  const readOnly = open("", EditorSelection.single(0), commands, true);
  type(readOnly, "/");
  await vi.waitFor(() => expect(completionStatus(readOnly.state)).toBeNull(), { interval: 5 });
  expect(key(readOnly, " ", { ctrlKey: true, code: "Space" })).toBe(false);
  readOnly.destroy();
  const editor = open(
    "\n",
    EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(1)]),
  );
  type(editor, "/");
  await vi.waitFor(() => expect(completionStatus(editor.state)).toBeNull(), { interval: 5 });
  expect(key(editor, "Enter")).toBe(false);
});

it("drops stale selections, external edits, focus and source-mode reconfiguration", async () => {
  const editor = open();
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  editor.dispatch({ selection: { anchor: 0 } });
  editor.dispatch({ selection: { anchor: 1 } });
  type(editor, "h2");
  await vi.waitFor(() => expect(completionStatus(editor.state)).toBeNull(), { interval: 5 });
  expect(key(editor, "Enter")).toBe(false);
  expect(editor.state.doc.toString()).toBe("/h2");

  editor.dispatch({ changes: { from: 0, to: 3 }, selection: { anchor: 0 } });
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  const outside = document.body.appendChild(document.createElement("input"));
  outside.focus();
  await vi.waitFor(() => expect(completionStatus(editor.state)).toBeNull(), { interval: 5 });
  editor.focus();
  type(editor, "h2");
  await vi.waitFor(() => expect(completionStatus(editor.state)).toBeNull(), { interval: 5 });
  expect(editor.state.doc.toString()).toBe("/h2");

  editor.dispatch({ changes: { from: 0, to: 3 }, selection: { anchor: 0 } });
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  editor.dispatch({ effects: slot.reconfigure([]) });
  type(editor, "h2");
  expect(key(editor, "Enter")).toBe(false);
  expect(editor.state.doc.toString()).toBe("/h2");
});

it("closes an active tooltip on read-only lock and full replacement without another keypress", async () => {
  const editor = open();
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  editor.dispatch({ effects: editability.reconfigure(EditorState.readOnly.of(true)) });
  await vi.waitFor(() => expect(editor.dom.querySelector(".qn-slash-insert")).toBeNull());
  editor.dispatch({ effects: editability.reconfigure(EditorState.readOnly.of(false)) });
  type(editor, "h2");
  expect(completionStatus(editor.state)).toBeNull();
  expect(editor.state.doc.toString()).toBe("/h2");

  editor.dispatch({ changes: { from: 0, to: 3 }, selection: { anchor: 0 } });
  type(editor, "/");
  await expectLabels(editor, ["二级标题", "代码块", "有序列表"]);
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: "/code" },
    selection: { anchor: 5 },
  });
  await vi.waitFor(() => expect(editor.dom.querySelector(".qn-slash-insert")).toBeNull());
  expect(key(editor, "Enter")).toBe(false);
  expect(editor.state.doc.toString()).toBe("/code");
});

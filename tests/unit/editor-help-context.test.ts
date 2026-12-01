// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorContextRequest,
} from "@/features/editor/editor-adapter";

let adapter: EditorAdapter | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const originalBoundingRect = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getBoundingClientRect",
);

beforeAll(() => {
  if (!originalClientRects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  if (!originalBoundingRect)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!originalBoundingRect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(initial: string, onEditorContextMenu?: (request: EditorContextRequest) => void) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ initial, parent, onEditorContextMenu });
  adapter = editor;
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  editor.focus();
  return { editor, view };
}

const table = "# 标题\n\n| 表头 |\n| --- |\n| 正文 |\n";
function bodyCell(view: EditorView) {
  return view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
}

it("打开表格帮助提交草稿，关闭后恢复替换后的同一单元格及反向选区", async () => {
  const { editor, view } = open(table);
  await vi.waitFor(() => expect(bodyCell(view)).not.toBeNull());
  const original = bodyCell(view)!;
  original.focus();
  original.value = "单元格草稿";
  original.dispatchEvent(new Event("input", { bubbles: true }));
  original.setSelectionRange(1, 4, "backward");
  const help = editor.prepareHelp();
  expect(help?.topic).toBe("table");
  expect(editor.getValue()).toContain("| 单元格草稿 |");
  const dialogControl = document.body.appendChild(document.createElement("button"));
  dialogControl.focus();
  view.setState(view.state);
  expect(help?.restoreFocus()).toBe(false);
  expect(document.activeElement).toBe(dialogControl);
  dialogControl.remove();
  const replacement = bodyCell(view)!;
  expect(replacement).not.toBe(original);
  expect(help?.restoreFocus()).toBe(true);
  expect(document.activeElement).toBe(replacement);
  expect([
    replacement.selectionStart,
    replacement.selectionEnd,
    replacement.selectionDirection,
  ]).toEqual([1, 4, "backward"]);
});

it("表格合成输入期间延后帮助，保留输入和焦点", async () => {
  const { editor, view } = open(table);
  await vi.waitFor(() => expect(bodyCell(view)).not.toBeNull());
  const cell = bodyCell(view)!;
  cell.focus();
  cell.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  cell.value = "输入中";
  expect(editor.prepareHelp()).toBeNull();
  expect(cell.value).toBe("输入中");
  expect(editor.getValue()).toBe(table);
  expect(document.activeElement).toBe(cell);
  cell.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
});

it("关闭帮助后下一帧重绘表格时，仍恢复同一单元格的反向选区", async () => {
  const { editor, view } = open(table);
  await vi.waitFor(() => expect(bodyCell(view)).not.toBeNull());
  const original = bodyCell(view)!;
  original.focus();
  original.setSelectionRange(0, 2, "backward");
  const help = editor.prepareHelp();
  expect(help?.topic).toBe("table");
  original.blur();

  const redraw = new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      view.setState(view.state);
      resolve();
    });
  });
  expect(help?.restoreFocus()).toBe(true);
  await redraw;
  await vi.waitFor(() => {
    const replacement = bodyCell(view)!;
    expect(replacement).not.toBe(original);
    expect(document.activeElement).toBe(replacement);
    expect(replacement.selectionDirection).toBe("backward");
    expect(replacement.selectionEnd).toBe(2);
  });
});

it("按光标判断帮助主题，关闭后恢复触发按钮，文档替换后忽略旧焦点", () => {
  const initial = "[笔记](target.md)\n\n```ts\nconst text = '代码';\n```\n";
  const { editor } = open(initial);
  editor.setSelection(1);
  expect(editor.prepareHelp()?.topic).toBe("links");
  editor.setSelection(initial.indexOf("代码"));
  expect(editor.prepareHelp()?.topic).toBe("code");

  const toolbar = document.body.appendChild(document.createElement("button"));
  toolbar.focus();
  const help = editor.prepareHelp("writing");
  expect(help?.topic).toBe("writing");
  toolbar.blur();
  expect(help?.restoreFocus()).toBe(true);
  expect(document.activeElement).toBe(toolbar);

  toolbar.blur();
  editor.setValue("另一份文档");
  expect(help?.restoreFocus()).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

it("右键主题跟随点击位置，不受先前光标或选区影响", () => {
  const menu = vi.fn<(request: EditorContextRequest) => void>();
  const { editor, view } = open("# 标题\n\n普通段落", menu);
  editor.setSelection(0, 4);
  const paragraph = view.contentDOM.lastElementChild!;
  const click = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  vi.spyOn(view, "posAtCoords").mockReturnValue(null);
  paragraph.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(menu.mock.lastCall?.[0].helpTopic).toBe("editing");
});

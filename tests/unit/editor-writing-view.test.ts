// @vitest-environment jsdom

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorPositionSnapshot,
} from "@/features/editor/editor-adapter";
import type { EditorWritingView } from "@/features/editor/writing-view";

let adapter: EditorAdapter | undefined;
const clientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!clientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!clientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  vi.restoreAllMocks();
  adapter?.destroy();
  adapter = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function open(
  initial: string,
  initialPosition?: EditorPositionSnapshot,
  writingView?: EditorWritingView,
) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = (adapter = createCodeMirrorAdapter({
    parent,
    initial,
    initialPosition,
    writingView,
  }));
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror did not mount");
  return {
    editor,
    view,
    activeLines: () =>
      [...view.dom.querySelectorAll(".qn-writing-active-line")].map((line) => line.textContent),
  };
}

it("专注模式随光标和多重选区高亮当前源行，源码模式保留视图设置", () => {
  const content = "# 标题\n\n第一行\n第二行\n第三行";
  const { editor, view, activeLines } = open(content);
  editor.setSelection(content.indexOf("第一行"));
  editor.setWritingView({ focus: true, typewriter: false });
  expect(view.dom.classList.contains("qn-writing-focus")).toBe(true);
  expect(activeLines()).toEqual(["第一行"]);
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.cursor(content.indexOf("第一行")),
      EditorSelection.range(content.indexOf("第三行"), content.length),
    ]),
  });
  expect(activeLines()).toEqual(["第一行", "第三行"]);
  editor.setRenderMode("source");
  expect(activeLines()).toEqual(["第一行", "第三行"]);
  editor.setWritingView();
  expect(activeLines()).toEqual([]);
  expect(view.state.selection.ranges).toHaveLength(2);
  expect(editor.getValue()).toBe(content);
});

it("专注与打字机可独立启停，保留原有选区、正文和撤销历史", () => {
  const { editor, view } = open("文本");
  editor.setSelection(2);
  editor.insertText("编辑");
  editor.setSelection(4, 2);
  editor.setWritingView({ focus: true, typewriter: true });
  expect(view.dom.classList.contains("qn-writing-focus")).toBe(true);
  expect(view.dom.classList.contains("qn-writing-typewriter")).toBe(true);
  expect(view.state.selection.main.anchor).toBe(4);
  expect(view.state.selection.main.head).toBe(2);
  editor.setWritingView({ focus: false, typewriter: true });
  expect(view.dom.classList.contains("qn-writing-focus")).toBe(false);
  expect(view.dom.classList.contains("qn-writing-typewriter")).toBe(true);
  editor.setWritingView();
  expect(view.dom.classList.contains("qn-writing-typewriter")).toBe(false);
  expect(editor.getValue()).toBe("文本编辑");
  editor.undo();
  expect(editor.getValue()).toBe("文本");
});

it("重建编辑器保留主选区方向和多重选区，显式章节跳转仍可覆盖恢复的位置", () => {
  const content = "# 标题\n\n第一行\n第二行\n第三行";
  const first = open(content);
  const selection = EditorSelection.create(
    [EditorSelection.cursor(2), EditorSelection.range(12, 6)],
    1,
  );
  first.view.dispatch({ selection });
  const saved = first.editor.capturePosition();
  first.editor.destroy();

  const { editor, view } = open(content, saved);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.state.selection.main.anchor).toBe(12);
  expect(view.state.selection.main.head).toBe(6);
  expect(view.hasFocus).toBe(false);

  editor.setRenderMode("source");
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(editor.jumpToAnchor("标题")).toBe(true);
  expect(view.state.selection.main.head).toBe(0);
  expect(editor.getValue()).toBe(content);
});

it("恢复打字机标签时聚焦与调整布局保留阅读位置，用户移动光标后恢复居中", async () => {
  const observed = new Map<{ resize: () => void }, Element>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observed.set(this, target);
      }
      unobserve() {
        this.disconnect();
      }
      disconnect() {
        observed.delete(this);
      }
      resize() {
        this.callback([], this);
      }
    },
  );
  const text = "# 标题\n\n正文";
  const first = open(text);
  const position = first.editor.capturePosition();
  first.editor.destroy();

  const { editor, view } = open(text, position, { focus: false, typewriter: true });
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  const centers = () => scroll.mock.calls.filter(([, options]) => options?.y === "center").length;
  const scrollObservers = () =>
    [...observed].filter(([, target]) => target === view.scrollDOM).map(([observer]) => observer);
  const initialObservers = scrollObservers();
  editor.focus();
  Object.defineProperty(view.scrollDOM, "clientHeight", { value: 360 });
  initialObservers.forEach((observer) => observer.resize());
  expect(view.dom.style.getPropertyValue("--qn-typewriter-half-height")).toBe("180px");
  editor.setWritingView({ focus: true, typewriter: true });
  expect(scrollObservers()).toEqual(initialObservers);
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(centers()).toBe(0);

  view.dispatch({ selection: { anchor: 6 }, userEvent: "select.pointer" });
  await vi.waitFor(() => expect(centers()).toBe(1));

  editor.setWritingView({ focus: true, typewriter: false });
  editor.setWritingView({ focus: true, typewriter: true });
  await vi.waitFor(() => expect(centers()).toBe(2));
  expect(scrollObservers()).not.toEqual(initialObservers);
});

it("打字机仅对写作的操作安排居中，查找与锚点跳转保留各自滚动位置", async () => {
  const { editor, view } = open("# 标题\n\n正文");
  editor.focus();
  editor.setWritingView({ focus: false, typewriter: true });
  const scrollIntoView = vi.spyOn(EditorView, "scrollIntoView");
  const centerRequests = () =>
    scrollIntoView.mock.calls.filter(([, options]) => options?.y === "center").length;
  await vi.waitFor(() => expect(centerRequests()).toBe(1));
  scrollIntoView.mockClear();
  view.dispatch({ selection: { anchor: 5 }, userEvent: "select.search" });
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(centerRequests()).toBe(0);
  scrollIntoView.mockClear();
  expect(editor.jumpToAnchor("标题")).toBe(true);
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(centerRequests()).toBe(0);
  scrollIntoView.mockClear();
  view.dispatch({
    changes: { from: 7, insert: "更新" },
    selection: { anchor: 9 },
    userEvent: "input.type",
  });
  await vi.waitFor(() => expect(centerRequests()).toBe(1));
  expect(editor.getValue()).toBe("# 标题\n\n正更新文");
});

const tableNote = "开头\n\n| 标题 |\n| --- |\n| 草稿 |\n\n结尾";

async function focusTableCell(view: EditorView) {
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  return cell;
}

function pressCellBoundary(cell: HTMLTextAreaElement, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  cell.dispatchEvent(event);
  return event.defaultPrevented;
}

it.each(["Home", "End"])("从有草稿的单元格按 Ctrl+%s 提交后跳到笔记边界", async (key) => {
  const { editor, view } = open(tableNote);
  editor.setSelection(1);
  const cell = await focusTableCell(view);
  cell.value = "还没提交的草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));

  expect(pressCellBoundary(cell, key)).toBe(true);
  expect(editor.getValue()).toBe(tableNote.replace("草稿", "还没提交的草稿"));
  expect(view.state.selection.main.head).toBe(key === "Home" ? 0 : view.state.doc.length);
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(document.activeElement).toBe(view.contentDOM);

  editor.undo();
  expect(editor.getValue()).toBe(tableNote);
});

it("表格草稿提交失败时不跳转，组字及 Shift 组合仍交给单元格", async () => {
  const { editor, view } = open(tableNote);
  editor.setSelection(1);
  const cell = await focusTableCell(view);
  cell.value = "未保存的修改";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(0, 2, "backward");

  expect(pressCellBoundary(cell, "Home", { isComposing: true })).toBe(false);
  expect(pressCellBoundary(cell, "End", { shiftKey: true })).toBe(false);
  vi.spyOn(view, "dispatch").mockImplementationOnce(() => {
    throw new Error("测试草稿提交失败");
  });
  expect(pressCellBoundary(cell, "End")).toBe(true);
  expect(view.state.selection.main.head).toBe(1);
  expect(document.activeElement).toBe(cell);
  expect([cell.selectionStart, cell.selectionEnd, cell.selectionDirection]).toEqual([
    0,
    2,
    "backward",
  ]);
  expect(cell.value).toBe("未保存的修改");
  expect(editor.getValue()).toBe(tableNote);
});

it("只读单元格仍可跳到笔记末尾", async () => {
  const { editor, view } = open(tableNote);
  editor.setReadOnly(true);
  const cell = await focusTableCell(view);
  expect(cell.readOnly).toBe(true);
  expect(pressCellBoundary(cell, "End")).toBe(true);
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
  expect(document.activeElement).toBe(view.contentDOM);
  expect(editor.getValue()).toBe(tableNote);
});

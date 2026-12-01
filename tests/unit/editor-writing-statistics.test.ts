// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import { PRINT_PAGE_BREAK } from "@/features/editor/markdown/page-break-syntax";
import {
  countWritingText,
  type WritingStatisticsRequest,
  type WritingStatisticsResponse,
  type WritingStatisticsSnapshot,
} from "@/features/editor/writing-statistics";

const editors: EditorAdapter[] = [];
const clientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const boundingRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

beforeAll(() => {
  if (!clientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  if (!boundingRect) {
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
  }
});

afterAll(() => {
  if (!clientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!boundingRect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(initial: string, table = false) {
  if (!table) vi.useFakeTimers();
  const parent = document.body.appendChild(document.createElement("div"));
  const reported: WritingStatisticsSnapshot[] = [];
  const onChange = vi.fn();
  const adapter = createCodeMirrorAdapter({
    parent,
    initial,
    trackStatistics: true,
    onStatistics: (snapshot) => reported.push(snapshot),
    onChange,
  });
  editors.push(adapter);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  if (!table) vi.advanceTimersByTime(0);
  return { adapter, view, reported, onChange, latest: () => reported.at(-1)! };
}

function tableCell(view: EditorView, row: number, col: number) {
  return view.dom.querySelector<HTMLTextAreaElement>(
    `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
  )!;
}

function typeIn(cell: HTMLTextAreaElement, value: string) {
  cell.value = value;
  cell.dispatchEvent(new Event("input", { bubbles: true }));
}

it("counts a page break only in Markdown source statistics", () => {
  const source = `甲\n\n${PRINT_PAGE_BREAK}\n\n乙`;
  const { latest } = open(source);
  expect(latest().document).toMatchObject({
    words: 2,
    characters: 2,
    sourceCharacters: source.length,
  });
});

it("reports formatted body and selection, debounces edits, and cancels on teardown", () => {
  const source = "# 你好 alpha\n\n**格式** [link](target.md)";
  const { adapter, reported, latest } = open(source);
  expect(latest().document.words).toBe(6);
  expect(latest().selection).toBeNull();

  const from = source.indexOf("**格式**");
  adapter.setSelection(from + 6, from);
  vi.advanceTimersByTime(25);
  expect(latest().selection).toMatchObject({ words: 2, characters: 2, sourceCharacters: 6 });

  const before = reported.length;
  adapter.setValue("新内容");
  vi.advanceTimersByTime(119);
  expect(reported).toHaveLength(before);
  vi.advanceTimersByTime(2);
  expect(latest().document.words).toBe(3);
  expect(latest().selection).toBeNull();

  adapter.setValue("待取消的统计");
  editors.pop()?.destroy();
  const beforeDestroy = reported.length;
  vi.advanceTimersByTime(150);
  expect(reported).toHaveLength(beforeDestroy);
});

it("counts a native table draft and selection without changing Markdown or undo history", async () => {
  const source = "文档\n\n| 名 | 值 |\n| --- | --- |\n| 原 | **项** |";
  const { adapter, view, latest, onChange } = open(source, true);
  await vi.waitFor(() => {
    expect(tableCell(view, 1, 0)).not.toBeNull();
    expect(latest()?.document.words).toBe(6);
  });
  vi.useFakeTimers();

  const input = tableCell(view, 1, 0);
  input.focus();
  typeIn(input, "待写三");
  vi.advanceTimersByTime(125);
  expect(latest().document.words).toBe(8);
  expect(adapter.getValue()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();

  input.setSelectionRange(0, 2, "backward");
  input.dispatchEvent(new Event("select", { bubbles: true }));
  vi.advanceTimersByTime(25);
  expect(latest().selection).toMatchObject({ words: 2, characters: 2 });

  tableCell(view, 1, 1).dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
  );
  vi.advanceTimersByTime(25);
  expect(latest().selection).toMatchObject({ words: 4, characters: 4, lines: 1 });
  expect(adapter.getValue()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();
  adapter.undo();
  expect(adapter.getValue()).toBe(source);
});

it("keeps composition out of counts until a native table IME commit", async () => {
  const source = "| 标头 |\n| --- |\n| 旧 |";
  const { adapter, view, reported, latest, onChange } = open(source, true);
  await vi.waitFor(() => {
    expect(tableCell(view, 1, 0)).not.toBeNull();
    expect(latest()?.document.words).toBe(3);
  });
  vi.useFakeTimers();
  const input = tableCell(view, 1, 0);
  input.focus();
  const before = reported.length;
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  typeIn(input, "zhuanshu");
  vi.advanceTimersByTime(200);
  expect(reported).toHaveLength(before);
  expect(adapter.getValue()).toBe(source);

  typeIn(input, "专属内容");
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  vi.advanceTimersByTime(130);
  expect(latest().document.words).toBe(6);
  expect(adapter.getValue()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps editing while a large document is counted and publishes only the latest request", () => {
  const workers: CounterWorker[] = [];
  class CounterWorker {
    constructor() {
      workers.push(this);
    }

    onmessage: ((message: { data: WritingStatisticsResponse }) => void) | null = null;
    readonly postMessage = vi.fn<(value: WritingStatisticsRequest) => void>();
    readonly terminate = vi.fn();
  }
  vi.stubGlobal("Worker", CounterWorker);
  const source = "English 示例\n".repeat(4_000);
  const { adapter, reported } = open(source);
  const background = workers[0]!;
  const first = background.postMessage.mock.lastCall![0];
  expect(first.markdown).toBe(source);
  expect(reported).toHaveLength(0);

  adapter.setValue(source + "早");
  vi.advanceTimersByTime(125);
  adapter.setValue(source + "后来");
  adapter.setSelection(0, source.length + 2);
  vi.advanceTimersByTime(125);
  expect(background.postMessage).toHaveBeenCalledTimes(1);

  const stale = countWritingText("错误结果", "错误结果");
  background.onmessage!({
    data: { revision: first.revision, snapshot: { document: stale, selection: null } },
  });
  expect(reported).toHaveLength(0);
  const latest = background.postMessage.mock.lastCall![0];
  expect(background.postMessage).toHaveBeenCalledTimes(2);
  expect(latest.markdown).toBe(source + "后来");
  expect(latest.selection).toEqual([{ from: 0, to: latest.markdown.length }]);

  const current = countWritingText(latest.markdown, latest.markdown);
  const response = { document: current, selection: current };
  background.onmessage!({ data: { revision: latest.revision, snapshot: response } });
  expect(reported).toEqual([response]);
  editors.pop()!.destroy();
  expect(background.terminate).toHaveBeenCalledOnce();
});

it("does not fall back to blocking statistics if the background worker cannot start", () => {
  class UnsupportedWorker {
    constructor() {
      throw new Error("worker blocked");
    }
  }
  vi.stubGlobal("Worker", UnsupportedWorker);
  const { adapter, reported } = open("中文 English\n".repeat(4_000));
  expect(reported).toHaveLength(0);
  adapter.setValue("笔记");
  vi.advanceTimersByTime(125);
  expect(reported).toHaveLength(1);
  expect(reported[0]!.document.words).toBe(2);
});

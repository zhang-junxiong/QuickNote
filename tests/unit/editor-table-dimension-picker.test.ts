// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import { openTableInsertDialog } from "@/features/editor/markdown/table-insert";

const blank = "前文\n\n";
let adapter: EditorAdapter | undefined;
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");

beforeAll(() => {
  if (!rangeRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  if (!showModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
  }
  if (!close) {
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    });
  }
});

afterAll(() => {
  if (!rangeRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!showModal) Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (!close) Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

afterEach(() => {
  document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")?.close();
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open() {
  const parent = document.body.appendChild(document.createElement("div"));
  adapter = createCodeMirrorAdapter({ parent, initial: blank });
  adapter.setSelection(blank.length);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror 未挂载");
  return { view, adapter };
}

function dialogControls() {
  const dialog = document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")!;
  const [columns, rows] = dialog.querySelectorAll<HTMLInputElement>('input[type="number"]');
  return {
    dialog,
    columns: columns!,
    rows: rows!,
    grid: dialog.querySelector<HTMLElement>(".qn-table-size-grid")!,
    summary: dialog.querySelector<HTMLElement>(".qn-table-size-summary")!,
    choose: (width: number, height: number) =>
      dialog.querySelector<HTMLButtonElement>(`[data-cols="${width}"][data-rows="${height}"]`)!,
    confirm: dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!,
  };
}

function key(target: HTMLElement, key: string) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

it("悬停预览与点选尺寸不写入正文，确认后一次撤销并保留新表格焦点", async () => {
  const { view, adapter } = open();
  expect(adapter.runCommand("table")).toBe(true);
  const { columns, rows, grid, summary, choose, confirm } = dialogControls();
  expect(summary.textContent).toBe("2 列 · 1 行表头 · 1 行数据");
  expect(document.activeElement).toBe(columns);
  const choice = choose(3, 2);
  choice.dispatchEvent(new Event("pointerenter"));
  expect(summary.textContent).toBe("预览 · 3 列 · 1 行表头 · 2 行数据");
  expect(grid.querySelectorAll(".qn-table-size-header.in-range")).toHaveLength(3);
  expect(grid.querySelectorAll(".qn-table-size-cell.in-range")).toHaveLength(6);
  expect([columns.value, rows.value]).toEqual(["2", "1"]);
  grid.dispatchEvent(new Event("pointerleave"));
  expect(summary.textContent).toContain("2 列");
  choice.click();
  expect([columns.value, rows.value]).toEqual(["3", "2"]);
  expect(summary.textContent).toBe("3 列 · 1 行表头 · 2 行数据");
  expect(choice.getAttribute("aria-pressed")).toBe("true");
  expect(adapter.getValue()).toBe(blank);

  confirm.click();
  expect(adapter.getValue()).toBe(
    blank + "| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n",
  );
  await vi.waitFor(() => {
    const header = view.dom.querySelector('.cm-table-cell[data-row="0"][data-col="0"]');
    expect(header).not.toBeNull();
    expect(document.activeElement).toBe(header);
  });
  adapter.undo();
  expect(adapter.getValue()).toBe(blank);
});

it("方向键在网格预览中移动，精确输入仍可选更大的尺寸", () => {
  const { view } = open();
  const insert = vi.fn(() => true);
  expect(openTableInsertDialog(view, insert)).toBe(true);
  const { columns, rows, grid, summary, choose, confirm } = dialogControls();
  expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  choose(2, 1).focus();
  key(choose(2, 1), "ArrowRight");
  key(choose(3, 1), "ArrowDown");
  expect(document.activeElement).toBe(choose(3, 2));
  expect(summary.textContent).toBe("预览 · 3 列 · 1 行表头 · 2 行数据");
  expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  expect([columns.value, rows.value]).toEqual(["2", "1"]);
  choose(3, 2).click();
  expect([columns.value, rows.value]).toEqual(["3", "2"]);
  columns.value = "12";
  columns.dispatchEvent(new Event("input"));
  rows.value = "50";
  rows.dispatchEvent(new Event("input"));
  expect(summary.textContent).toBe("12 列 · 1 行表头 · 50 行数据");
  expect(insert).not.toHaveBeenCalled();
  confirm.click();
  expect(insert).toHaveBeenCalledExactlyOnceWith(12, 50);
});

it("缩小尺寸仍需勾选内容删除，选择新尺寸会撤回原确认", () => {
  const { view } = open();
  const insert = vi.fn(() => true);
  openTableInsertDialog(view, insert, {
    columns: 4,
    rows: 3,
    removesContent: (cols, rows) => cols < 4 || rows < 3,
  });
  const { dialog, choose, confirm } = dialogControls();
  const consent = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  choose(3, 2).click();
  expect(consent.required).toBe(true);
  confirm.click();
  expect(insert).not.toHaveBeenCalled();
  consent.checked = true;
  choose(2, 1).click();
  expect(consent.checked).toBe(false);
  consent.checked = true;
  confirm.click();
  expect(insert).toHaveBeenCalledExactlyOnceWith(2, 1);
});

it("对话框取消时恢复原来的编辑位置，文档变化后确认仍会拦截", () => {
  const { view } = open();
  const insert = vi.fn(() => true);
  openTableInsertDialog(view, insert);
  const { dialog, choose, confirm } = dialogControls();
  choose(3, 2).focus();
  view.dispatch({ changes: { from: 0, insert: "改" } });
  confirm.click();
  expect(insert).not.toHaveBeenCalled();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("编辑位置已变化");
  dialog.close();
  expect(document.activeElement).toBe(view.contentDOM);
});

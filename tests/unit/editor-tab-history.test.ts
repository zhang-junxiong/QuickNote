// @vitest-environment jsdom

import { redoDepth, undoDepth } from "@codemirror/commands";
import { EditorSelection, Transaction } from "@codemirror/state";
import { currentParagraphStyle } from "@/features/editor/markdown/paragraph-style";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorPositionSnapshot,
} from "@/features/editor/editor-adapter";

const adapters = new Set<EditorAdapter>();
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
  for (const editor of adapters) editor.destroy();
  adapters.clear();
  document.body.replaceChildren();
});

function open(
  initial: string,
  initialPosition?: EditorPositionSnapshot,
  onChange?: (value: string) => void,
) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial, initialPosition, onChange });
  adapters.add(editor);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror did not mount");
  return {
    editor,
    view,
    type(text: string, time: number) {
      const end = view.state.doc.length;
      view.dispatch({
        changes: { from: end, insert: text },
        selection: { anchor: end + text.length },
        annotations: Transaction.time.of(time),
        userEvent: "input.type",
      });
    },
    close() {
      const position = editor.capturePosition();
      editor.destroy();
      adapters.delete(editor);
      parent.remove();
      return position;
    },
  };
}

it("reopens a note with a valid backward image selection after its task is checked", () => {
  const image = "![示意](a.png)";
  const prefix = "说明\n\n";
  const original = prefix + image + "\n- [ ] 检查设备";
  const changed = original.replace("[ ]", "[x]");
  const first = open(original);
  first.view.dispatch({
    selection: EditorSelection.single(prefix.length + image.length, prefix.length),
  });
  first.editor.setValue(changed);
  const reopened = open(changed, first.close());
  const range = reopened.view.state.selection.main;
  expect([range.anchor, range.head]).toEqual([prefix.length + image.length, prefix.length]);
  expect(() => currentParagraphStyle(reopened.view.state)).not.toThrow();
  expect(reopened.editor.captureMarkdown()).toBe(changed);
  reopened.editor.setValue("短");
  expect(reopened.view.state.selection.main.empty).toBe(true);
  expect(reopened.view.state.selection.main.head).toBe(1);
});

it("restores independent undo and redo stacks when rebuilding tabs", () => {
  const left = open("甲");
  left.type("一", 1000);
  left.type("二", 2000);
  left.editor.undo();
  const leftPosition = left.close();

  const right = open("乙");
  expect(undoDepth(right.view.state)).toBe(0);
  expect(redoDepth(right.view.state)).toBe(0);
  right.type("三", 2100);
  const rightPosition = right.close();

  const reopenedLeft = open("甲一", leftPosition);
  expect(undoDepth(reopenedLeft.view.state)).toBe(1);
  expect(redoDepth(reopenedLeft.view.state)).toBe(1);
  reopenedLeft.editor.redo();
  expect(reopenedLeft.editor.getValue()).toBe("甲一二");
  reopenedLeft.editor.undo();
  expect(reopenedLeft.editor.getValue()).toBe("甲一");
  reopenedLeft.editor.undo();
  expect(reopenedLeft.editor.getValue()).toBe("甲");
  reopenedLeft.close();

  const reopenedRight = open("乙三", rightPosition);
  reopenedRight.editor.undo();
  expect(reopenedRight.editor.getValue()).toBe("乙");
  reopenedRight.editor.redo();
  expect(reopenedRight.editor.getValue()).toBe("乙三");
});

it("does not group adjacent typing on the other side of a tab switch", () => {
  const first = open("笔记");
  first.type("前", 1000);
  first.type("半", 1100);
  expect(undoDepth(first.view.state)).toBe(1);
  const reopened = open("笔记前半", first.close());
  reopened.type("后", 1200);
  expect(undoDepth(reopened.view.state)).toBe(2);
  reopened.editor.undo();
  expect(reopened.editor.getValue()).toBe("笔记前半");
  reopened.editor.undo();
  expect(reopened.editor.getValue()).toBe("笔记");
});

it("restores the table page and backward cell selection after note-list blur commits a draft", async () => {
  const markdown = [
    "# 原笔记",
    "",
    "| 标题 | 值 |",
    "| --- | --- |",
    ...Array.from({ length: 120 }, (_, row) => `| 第 ${row + 1} 行 | 值 |`),
  ].join("\n");
  const listButton = document.body.appendChild(document.createElement("button"));
  const original = open(markdown);
  // An edit above the body's last caret changes its source offset during blur.
  original.editor.setSelection(markdown.length);
  const tableCell = (view: EditorView) =>
    view.contentDOM.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="102"]');
  const nextPage = () =>
    Array.from(original.view.dom.querySelectorAll("button")).find(
      (button) => button.textContent === "下一页",
    );
  await vi.waitFor(() => expect(nextPage()).toBeDefined());
  nextPage()!.click();
  const input = tableCell(original.view)!;
  input.focus();
  input.value = "未保存的单元格草稿";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.setSelectionRange(1, 5, "backward");

  listButton.focus();
  const committed = original.editor.getValue();
  expect(committed).toContain("| 未保存的单元格草稿 | 值 |");
  const position = original.close();
  expect(position.selection.main.head).toBe(committed.length);
  expect(position.table?.cell).toMatchObject({
    row: 102,
    page: 1,
    focus: { direction: "backward", from: 1, to: 5 },
  });

  const reopened = open(committed, position);
  await vi.waitFor(() => expect(tableCell(reopened.view)?.selectionDirection).toBe("backward"));
  const restored = tableCell(reopened.view)!;
  expect([restored.selectionStart, restored.selectionEnd]).toEqual([1, 5]);
  expect(document.activeElement).toBe(listButton);
  expect(reopened.editor.getValue()).toBe(committed);

  reopened.view.focus();
  listButton.focus();
  expect(reopened.editor.capturePosition().table?.cell).toBeNull();
  expect(tableCell(reopened.view)).toBe(restored);
});

it("finds a moved selection without restoring stale text or altering undo history", () => {
  const source = "第一行\n保留的正文\n第三行";
  const { editor, view } = open(source);
  const selected = source.indexOf("保留的正文");
  editor.setSelection(selected + 5, selected);
  const saved = editor.captureNavigationPosition()!;

  const prefix = "插入的新段落\n\n";
  view.dispatch({ changes: { from: 0, insert: prefix }, userEvent: "input" });
  editor.setSelection(0);
  expect(undoDepth(view.state)).toBe(1);
  expect(editor.restoreNavigationPosition(saved)).toBe(true);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([
    prefix.length + selected + 5,
    prefix.length + selected,
  ]);
  expect(editor.getValue()).toBe(prefix + source);
  expect(undoDepth(view.state)).toBe(1);
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("retains large notes weakly and restores selection against an unchanged remount", () => {
  const source = "长段落\n".repeat(17000) + "记录位置";
  const first = open(source);
  first.editor.setSelection(source.length);
  const position = first.editor.captureNavigationPosition()!;
  expect(position.document).toBeInstanceOf(WeakRef);
  first.close();
  const reopened = open(source);
  expect(reopened.editor.restoreNavigationPosition(position)).toBe(true);
  expect(reopened.editor.getSelection()).toEqual({ from: source.length, to: source.length });
  expect(undoDepth(reopened.view.state)).toBe(0);
});

it("emits CRLF for saving and keeps LF positions while editing and undoing", () => {
  const onChange = vi.fn();
  const { editor, view, type } = open("第一行\r\n第二行", undefined, onChange);
  type("一", 1000);
  type("二", 2000);
  editor.undo();
  onChange.mockClear();

  editor.setValue("第一行\r\n第二行一");
  expect(undoDepth(view.state)).toBe(1);
  expect(redoDepth(view.state)).toBe(1);
  expect(onChange).not.toHaveBeenCalled();

  editor.setValue("磁盘\r\n正文");
  expect(editor.getValue()).toBe("磁盘\n正文");
  expect(undoDepth(view.state)).toBe(0);
  expect(redoDepth(view.state)).toBe(0);
  editor.undo();
  editor.redo();
  expect(editor.getValue()).toBe("磁盘\n正文");
  expect(onChange).not.toHaveBeenCalled();

  type("新输入", 3000);
  expect(onChange).toHaveBeenLastCalledWith("磁盘\r\n正文新输入");
  editor.undo();
  expect(onChange).toHaveBeenLastCalledWith("磁盘\r\n正文");
  editor.redo();
  expect(onChange).toHaveBeenLastCalledWith("磁盘\r\n正文新输入");

  onChange.mockClear();
  editor.setValue("恢复草稿\r\n正文");
  expect(editor.getValue()).toBe("恢复草稿\n正文");
  expect(undoDepth(view.state)).toBe(0);
  expect(redoDepth(view.state)).toBe(0);
  expect(onChange).not.toHaveBeenCalled();
});

it("honors an authoritative line-ending-only replacement without changing position", () => {
  const onChange = vi.fn();
  const { editor, view, type } = open("甲\r\n乙", undefined, onChange);
  type("丙", 1000);
  editor.setSelection(2, 4);
  const selection = view.state.selection;
  onChange.mockClear();
  editor.setValue("甲\n乙丙");
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(editor.getSourceValue()).toBe("甲\n乙丙");
  expect(undoDepth(view.state)).toBe(0);
  expect(onChange).not.toHaveBeenCalled();
  type("\n另起一行", 2000);
  expect(onChange).toHaveBeenLastCalledWith("甲\n乙丙\n另起一行");
});

it("remembers a tab's line-ending preference after all original line breaks are deleted", () => {
  const first = open("甲\r\n乙");
  first.view.dispatch({ changes: { from: 1, to: 2 }, userEvent: "delete" });
  expect(first.editor.getSourceValue()).toBe("甲乙");
  const saved = first.close();
  const resumed = open("甲乙", saved);
  resumed.type("\n丙", 3000);
  expect(resumed.editor.getSourceValue()).toBe("甲乙\r\n丙");
  resumed.editor.undo();
  resumed.editor.undo();
  expect(resumed.editor.getSourceValue()).toBe("甲\r\n乙");
});

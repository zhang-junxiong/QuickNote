// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type CreateEditorAdapterOptions,
  type EditorAdapter,
  type EditorLinkRequest,
} from "@/features/editor/editor-adapter";
import {
  flushActiveTableEdit,
  prepareTableCellLink,
  runTableCellFormat,
  tableCellAt,
  tableCellLink,
  tableContextActions,
  tableLinkActivateEvent,
} from "@/features/editor/markdown/table-widget";
import { openTableInsertDialog } from "@/features/editor/markdown/table-insert";

const source = [
  "正文",
  "",
  "| 名称 | 备注 |",
  "| --- | --- |",
  "| 甲\\|乙 | 原有备注 |",
  "| 丙 | 丁 |",
].join("\n");
const alignedSource = [
  "| 名称 | 数量 | 小计 | 备注 |",
  "| :--- | :---: | ---: | --- |",
  "| 甲 | 1 | 10 | 记录甲 |",
  "| 乙 | 2 | 20 | 记录乙 |",
].join("\n");
const editors: EditorAdapter[] = [];
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  if (!originalShowModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
  }
  if (!originalClose) {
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
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!originalShowModal) Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (!originalClose) Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

afterEach(() => {
  document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")?.close();
  editors.splice(0).forEach((editor) => editor.destroy());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function open(
  text = source,
  readOnly = false,
  options: Pick<
    CreateEditorAdapterOptions,
    "notePath" | "workspaceId" | "onLinkPicker" | "onLinkError" | "onAnchorNavigated"
  > = {},
) {
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = createCodeMirrorAdapter({ parent, initial: text, readOnly, ...options });
  editors.push(adapter);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror 未挂载");
  await vi.waitFor(() => expect(view.dom.querySelector(".cm-table-cell")).not.toBeNull());
  return { adapter, view };
}

function cell(view: EditorView, row: number, col: number) {
  return view.dom.querySelector<HTMLTextAreaElement>(
    `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
  )!;
}

function press(element: HTMLElement, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options });
  element.dispatchEvent(event);
  return event;
}

function input(element: HTMLTextAreaElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function pasteCell(target: HTMLTextAreaElement, text: string, html = "") {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => (type === "text/plain" ? text : type === "text/html" ? html : ""),
    },
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it("lets Shift+Enter edit a native line break and keeps one Markdown row through undo", async () => {
  const { adapter, view } = await open();
  const target = cell(view, 1, 1);
  target.focus();
  target.setSelectionRange(2, 2);
  expect(press(target, "Enter", { shiftKey: true }).defaultPrevented).toBe(false);

  // jsdom does not perform the native textarea default action for keyboard events.
  target.setRangeText("\n", 2, 2, "end");
  target.dispatchEvent(new Event("input", { bubbles: true }));
  expect(press(target, "Enter").defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(source.replace("原有备注", "原有<br>备注"));
  const updated = await vi.waitFor(() => {
    const active = cell(view, 1, 1);
    expect(active.value).toBe("原有\n备注");
    expect(document.activeElement).toBe(active);
    expect(view.dom.querySelector(".cm-table-cell-preview br")).not.toBeNull();
    return active;
  });
  const writeMarkdown = markdownClipboard();
  updated.setSelectionRange(1, 4, "backward");
  expect(press(updated, "c", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(writeMarkdown).toHaveBeenLastCalledWith("有<br>备"));
  expect(press(updated, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(source);
});

it("切换行内和源码保留表格第 2 页的草稿、原生反向选区和撤销", async () => {
  const source = [
    "正文",
    "",
    "| 名称 | 备注 |",
    "| --- | --- |",
    ...Array.from({ length: 205 }, (_, index) => `| 第${index + 1}行 | 原备注 |`),
  ].join("\n");
  const { adapter, view } = await open(source);
  const next = [...view.dom.querySelectorAll("button")].find(
    (button) => button.textContent === "下一页",
  )!;
  next.click();
  const target = await vi.waitFor(() => {
    const visible = cell(view, 104, 1);
    expect(visible).not.toBeNull();
    return visible;
  });
  target.focus();
  input(target, "甲|乙\n丙");
  target.setSelectionRange(1, 4, "backward");
  const committed = source.replace("| 第104行 | 原备注 |", "| 第104行 | 甲\\|乙<br>丙 |");
  expect(flushActiveTableEdit(view)).toBe(true);
  expect(adapter.getValue()).toBe(committed);

  adapter.setRenderMode("source");
  adapter.focus();
  const { from, to, anchor, head } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe("\\|乙<br>");
  expect(anchor).toBe(to);
  expect(head).toBe(from);
  expect(view.dom.querySelector(".cm-table-widget")).toBeNull();

  adapter.setRenderMode("inline");
  adapter.focus();
  const restored = await vi.waitFor(() => {
    const visible = cell(view, 104, 1);
    expect(visible).not.toBeNull();
    expect(document.activeElement).toBe(visible);
    return visible;
  });
  expect(restored.value).toBe("甲|乙\n丙");
  expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection]).toEqual([
    1,
    4,
    "backward",
  ]);
  adapter.undo();
  expect(adapter.getValue()).toBe(source);
});

it("模式切换等待单元格输入法，返回行内时尊重新的正文选区和外部焦点", async () => {
  const { adapter, view } = await open(source);
  const target = cell(view, 1, 1);
  target.focus();
  target.setSelectionRange(2, 2);
  target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  adapter.setRenderMode("source");
  expect(cell(view, 1, 1)).toBe(target);
  expect(document.activeElement).toBe(target);
  target.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

  adapter.setRenderMode("source");
  expect(view.dom.querySelector(".cm-table-widget")).toBeNull();
  adapter.setSelection(1, 0);
  const outside = document.body.appendChild(document.createElement("button"));
  outside.focus();
  adapter.setRenderMode("inline");
  await vi.waitFor(() => expect(cell(view, 1, 1)).not.toBeNull());
  expect(view.state.selection.main.anchor).toBe(1);
  expect(view.state.selection.main.head).toBe(0);
  expect(document.activeElement).toBe(outside);
  expect(adapter.getValue()).toBe(source);
});

it("表格快捷键粘贴纯文本只写当前单元格，保留符号、换行、草稿和一次撤销", async () => {
  const { adapter, view } = await open();
  const target = cell(view, 1, 1);
  target.focus();
  input(target, "左草稿右");
  target.setSelectionRange(1, 3, "backward");
  const literal = "**甲**\t乙\r\n[示例](https://example.test)\r\n路径\\目录|末尾 <br> `代码`";
  press(target, "V", { ctrlKey: true, shiftKey: true });
  expect(pasteCell(target, literal, "<table><tr><td>应忽略</td><td>应忽略</td></tr></table>")).toBe(
    true,
  );
  const raw = adapter.getValue();
  expect(raw).toContain("| 甲\\|乙 | 左");
  expect(raw).toContain("右 |\n| 丙 | 丁 |");
  expect(raw).not.toContain("应忽略");
  expect(raw.split("\n")).toHaveLength(source.split("\n").length);
  const pasted = await vi.waitFor(() => {
    const active = cell(view, 1, 1);
    expect(view.root.activeElement === active).toBe(true);
    const preview = active.parentElement!.querySelector(".cm-table-cell-preview");
    expect(preview).not.toBeNull();
    expect(preview!.querySelector("strong, a, code")).toBeNull();
    expect(
      [...preview!.childNodes]
        .map((node) => (node.nodeName === "BR" ? "\n" : node.textContent))
        .join(""),
    ).toBe("左" + literal.replaceAll("\r\n", "\n") + "右");
    expect(active.value[active.selectionStart]).toBe("右");
    return active;
  });
  expect(press(pasted, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(source.replace("原有备注", "左草稿右"));
});

it("表格纯文本粘贴在现有行内代码中保留原始字符，拒绝断开代码边界", async () => {
  const markdown = source.replace("原有备注", "`前后`");
  const { adapter, view } = await open(markdown);
  const target = cell(view, 1, 1);
  target.focus();
  target.setSelectionRange(2, 2);
  press(target, "v", { ctrlKey: true, shiftKey: true });
  expect(pasteCell(target, "`")).toBe(true);
  expect(adapter.getValue()).toBe(markdown);
  press(target, "v", { ctrlKey: true, shiftKey: true });
  expect(pasteCell(target, "a*b|c")).toBe(true);
  expect(adapter.getValue()).toBe(markdown.replace("前后", "前a*b\\|c后"));
});

it("表格纯文本粘贴保留相邻的单个反斜线和首个换行", async () => {
  const markdown = source.replace("原有备注", "路径\\");
  const { view } = await open(markdown);
  const target = cell(view, 1, 1);
  target.focus();
  target.setSelectionRange(target.value.length, target.value.length);
  press(target, "v", { ctrlKey: true, shiftKey: true });
  expect(pasteCell(target, "\n**甲**")).toBe(true);
  await vi.waitFor(() => {
    const preview = cell(view, 1, 1).parentElement?.querySelector(".cm-table-cell-preview");
    expect(preview?.textContent).toBe("路径\\**甲**");
    expect(preview?.querySelectorAll("br")).toHaveLength(1);
    expect(preview?.querySelector("strong")).toBeNull();
  });
});

function copy(element: HTMLTextAreaElement, action: "copy" | "cut" = "copy") {
  const setData = vi.fn<(format: string, value: string) => void>();
  const event = new Event(action, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { setData } });
  element.dispatchEvent(event);
  return { event, setData };
}

function clipboardAlignments(html: string): string[][] {
  const template = document.createElement("template");
  template.innerHTML = html;
  return Array.from(template.content.querySelectorAll("tr"), (row) =>
    Array.from(row.cells, (cell) => cell.style.textAlign),
  );
}

function markdownClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  return writeText;
}

function copyMarkdown(element: HTMLTextAreaElement) {
  return press(element, "C", { ctrlKey: true, shiftKey: true });
}

it("只把单元格与原生文选的安全 HTML 代码写入纯文本剪贴板", async () => {
  const original =
    source.replace("原有备注", "前 **甲乙**<br>*丙丁* [链接][ref] <img src=x onerror=evil()> 后") +
    "\n\n[ref]: https://example.com/";
  const { adapter, view } = await open(original, true);
  const target = cell(view, 1, 1);
  target.focus();
  target.setSelectionRange(0, 0);
  const setData = vi.fn<(format: string, value: string) => void>();
  const clearData = vi.fn();
  const descriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: vi.fn((command: string) => {
      expect(command).toBe("copy");
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData, clearData } });
      target.dispatchEvent(event);
      return true;
    }),
  });
  try {
    const copyHtml = () => tableContextActions(target).find(({ id }) => id === "copy-html-code");
    expect(copyHtml()?.label).toBe("复制为 HTML 代码");
    copyHtml()?.run();
    const html = '<strong>甲乙</strong><br><em>丙丁</em> <a href="https://example.com/">链接</a>';
    expect(setData.mock.calls).toEqual([
      ["text/plain", `前 ${html} &lt;img src=x onerror=evil()&gt; 后`],
    ]);

    const start = target.value.indexOf("**甲乙**");
    const end = target.value.indexOf(" <img");
    target.setSelectionRange(start, end, "backward");
    copyHtml()?.run();
    expect(setData.mock.calls.at(-1)).toEqual(["text/plain", html]);
    expect([target.selectionStart, target.selectionEnd, target.selectionDirection]).toEqual([
      start,
      end,
      "backward",
    ]);

    target.setSelectionRange(start + 2, start + 3, "backward");
    copyHtml()?.run();
    expect(setData.mock.calls.at(-1)).toEqual(["text/plain", "<strong>甲</strong>"]);
    const secondLine = target.value.indexOf("丙丁");
    target.setSelectionRange(secondLine, secondLine + 1, "backward");
    copyHtml()?.run();
    expect(setData.mock.calls.at(-1)).toEqual(["text/plain", "<em>丙</em>"]);
    expect(setData).toHaveBeenCalledTimes(4);
    expect(clearData).toHaveBeenCalledTimes(4);
    expect(document.activeElement).toBe(target);
    expect(adapter.getValue()).toBe(original);
  } finally {
    if (descriptor) Object.defineProperty(document, "execCommand", descriptor);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

describe("选择表格单元格样式范围", () => {
  const selectStyle = (target: HTMLTextAreaElement) =>
    tableContextActions(target).find((action) => action.id === "select-style-scope");
  const selected = (target: HTMLTextAreaElement) =>
    target.value.slice(target.selectionStart, target.selectionEnd);
  const deleteShortcut = { ctrlKey: true, altKey: true, shiftKey: true };

  it("Ctrl+E 保留整格选取，删除样式快捷键只移除最小内层并可单步撤销", async () => {
    const original = source.replace("原有备注", "**粗体 *嵌\\|套* 尾部**");
    const { adapter, view } = await open(original);
    const target = cell(view, 1, 1);
    target.focus();
    const inside = target.value.indexOf("嵌");
    target.setSelectionRange(inside, inside + 1, "backward");
    expect(press(target, "e", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(selected(target)).toBe(target.value);
    target.setSelectionRange(inside, inside + 1, "backward");
    expect(press(target, "e", { ...deleteShortcut, isComposing: true }).defaultPrevented).toBe(
      false,
    );
    expect(press(target, "e", { ...deleteShortcut, modifierAltGraph: true }).defaultPrevented).toBe(
      false,
    );
    expect(press(target, "e", { ...deleteShortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(original);

    const updated = original.replace("*嵌\\|套*", "");
    expect(press(target, "E", deleteShortcut).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(updated);
    const rebuilt = await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(active.value).toBe("**粗体  尾部**");
      expect(active.selectionStart).toBe(inside - 1);
      expect(active.selectionEnd).toBe(inside - 1);
      return active;
    });
    expect(press(rebuilt, "e", { ...deleteShortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(updated);
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it("菜单删除样式在草稿提交和表格重绘后仍核对原位置，撤销保留已提交草稿", async () => {
    const { adapter, view } = await open();
    const target = cell(view, 1, 1);
    target.focus();
    const draft = "**保留\n前方 *删除* 末尾**";
    input(target, draft);
    const inside = draft.indexOf("删除");
    target.setSelectionRange(inside, inside + 1, "backward");
    const command = tableContextActions(target).find(({ id }) => id === "delete-style-scope");
    expect(command?.shortcut).toBe("Ctrl+Alt+Shift+E");
    expect(command?.disabled).toBe(false);
    document.body.appendChild(document.createElement("button")).focus();
    const committed = source.replace("原有备注", draft.replace("\n", "<br>"));
    expect(adapter.getValue()).toBe(committed);
    await vi.waitFor(() => expect(target.isConnected).toBe(false));
    adapter.focus();
    command?.run();
    expect(adapter.getValue()).toBe(committed.replace("*删除*", ""));
    await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(active.selectionStart).toBe(inside - 1);
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(committed);
  });

  it("表格样式删除保留引用绑定及只读内容", async () => {
    const withReference =
      source.replace("原有备注", "[**标题** 后缀]") + "\n\n[**标题** 后缀]: https://example.test";
    const { adapter, view } = await open(withReference);
    const target = cell(view, 1, 1);
    target.focus();
    const inside = target.value.indexOf("标题");
    target.setSelectionRange(inside, inside + 1);
    expect(press(target, "e", deleteShortcut).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(withReference);
    expect(tableContextActions(target).some(({ id }) => id === "delete-style-scope")).toBe(false);

    const protectedNote = source.replace("原有备注", "**只读**");
    const other = await open(protectedNote, true);
    const readOnly = cell(other.view, 1, 1);
    readOnly.focus();
    readOnly.setSelectionRange(2, 3);
    for (const key of ["e", "l", "p"])
      expect(press(readOnly, key, deleteShortcut).defaultPrevented).toBe(true);
    expect(other.adapter.getValue()).toBe(protectedNote);
  });

  it.each([false, true])("按层扩选并保留反向选择（只读：%s）", async (readOnly) => {
    const original = source.replace("原有备注", "**粗体 *嵌套* 尾部**");
    const { adapter, view } = await open(original, readOnly);
    const target = cell(view, 1, 1);
    target.focus();
    const inside = target.value.indexOf("嵌套");
    target.setSelectionRange(inside, inside + 1, "backward");

    const inner = selectStyle(target);
    expect(inner?.label).toBe("选择样式范围");
    inner!.run();
    expect(selected(target)).toBe("嵌套");
    expect(target.selectionDirection).toBe("backward");
    expect(document.activeElement).toBe(target);

    selectStyle(target)!.run();
    expect(selected(target)).toBe("粗体 *嵌套* 尾部");
    expect(target.selectionDirection).toBe("backward");
    expect(selectStyle(target)).toBeUndefined();
    expect(adapter.getValue()).toBe(original);
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it("保留多行草稿，在菜单失焦重绘后选择原单元格的新位置", async () => {
    const { adapter, view } = await open();
    const target = cell(view, 1, 1);
    target.focus();
    const draft = "  **顶层\n第一段 *次级* 末尾**  ";
    input(target, draft);
    const inside = draft.indexOf("次级");
    target.setSelectionRange(inside, inside + 1, "backward");
    const action = selectStyle(target);
    expect(action).toBeDefined();
    expect(adapter.getValue()).toBe(source);

    document.body.appendChild(document.createElement("button")).focus();
    const committed = source.replace("原有备注", draft.replace("\n", "<br>"));
    expect(adapter.getValue()).toBe(committed);
    await vi.waitFor(() => {
      expect(target.isConnected).toBe(false);
      expect(cell(view, 1, 1).value).toBe(draft.trim());
    });
    adapter.focus();
    action!.run();
    const rebuilt = cell(view, 1, 1);
    expect(document.activeElement).toBe(rebuilt);
    expect(selected(rebuilt)).toBe("次级");
    expect(rebuilt.selectionDirection).toBe("backward");
    expect(adapter.getValue()).toBe(committed);
  });

  it("多格选择、组字和已变化的文档拒绝旧的样式操作", async () => {
    const original = source.replace("甲\\|乙", "**样式范围**");
    const { adapter, view } = await open(original);
    const target = cell(view, 1, 0);
    target.focus();
    target.setSelectionRange(3, 4, "backward");
    const style = selectStyle(target);
    expect(style).toBeDefined();

    press(target, "ArrowRight", { altKey: true, shiftKey: true });
    expect(selectStyle(target)).toBeUndefined();
    style!.run();
    expect(selected(target)).toBe("式");
    press(target, "Escape");

    target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(selectStyle(target)).toBeUndefined();
    style!.run();
    expect(selected(target)).toBe("式");
    target.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

    adapter.setValue(original.replace("样式范围", "另一段落"));
    adapter.focus();
    style!.run();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(adapter.getValue()).toContain("**另一段落**");
  });

  it("公式内的字面 Markdown 不作为样式", async () => {
    const original = source.replace("原有备注", "$a **公式** b$");
    const { view } = await open(original);
    const target = cell(view, 1, 1);
    target.focus();
    const inside = target.value.indexOf("公式");
    target.setSelectionRange(inside, inside + 1);
    expect(selectStyle(target)).toBeUndefined();
  });

  it("文档中已定义的引用链接可扩选标签，缺失的引用保持普通文字", async () => {
    const original =
      source.replace("原有备注", "[已定义][ref] [未定义][missing]") +
      "\n\n[ref]: https://example.com/";
    const { adapter, view } = await open(original);
    const target = cell(view, 1, 1);
    target.focus();
    const known = target.value.indexOf("已定义");
    target.setSelectionRange(known, known + 1, "forward");
    selectStyle(target)?.run();
    expect(selected(target)).toBe("已定义");
    const missing = target.value.indexOf("未定义");
    target.setSelectionRange(missing, missing + 1, "forward");
    expect(selectStyle(target)).toBeUndefined();
    expect(adapter.getValue()).toBe(original);
  });
});

describe("表格复制为 Markdown", () => {
  it("复制原生选区或整格草稿，保留焦点、方向和文档原文", async () => {
    const write = markdownClipboard();
    const { adapter, view } = await open();
    const target = cell(view, 1, 0);
    target.focus();
    input(target, "前 **选字** 甲|乙");
    target.setSelectionRange(2, 8, "backward");
    expect(copyMarkdown(target).defaultPrevented).toBe(true);
    expect(write).toHaveBeenLastCalledWith("**选字**");
    expect(target.selectionDirection).toBe("backward");
    target.setSelectionRange(0, 0);
    copyMarkdown(target);
    expect(write).toHaveBeenLastCalledWith("前 **选字** 甲|乙");
    expect(view.root.activeElement).toBe(target);
    expect(adapter.getValue()).toBe(source);
  });

  it("行与跨格选区输出带原表头和对应对齐标记的 Markdown", async () => {
    const write = markdownClipboard();
    const { adapter, view } = await open(alignedSource);
    const target = cell(view, 1, 1);
    target.focus();
    input(target, "**新|值**");
    press(target, "l", { ctrlKey: true });
    copyMarkdown(target);
    expect(write).toHaveBeenLastCalledWith(
      "| 名称 | 数量 | 小计 | 备注 |\n| :--- | :---: | ---: | --- |\n| 甲 | **新\\|值** | 10 | 记录甲 |",
    );
    press(target, "ArrowRight", { altKey: true, shiftKey: true });
    press(target, "ArrowDown", { altKey: true, shiftKey: true });
    copyMarkdown(target);
    expect(write).toHaveBeenLastCalledWith(
      "| 数量 | 小计 |\n| :---: | ---: |\n| **新\\|值** | 10 |\n| 2 | 20 |",
    );
    expect(copy(target).setData).toHaveBeenCalledWith("text/plain", "新|值\t10\n2\t20");
    expect(adapter.getValue()).toBe(alignedSource);
  });

  it("第 2 页的右键整表复制保留紧凑源码和焦点内草稿，并拒绝过期菜单", async () => {
    const write = markdownClipboard();
    const raw = [
      "甲|乙",
      ":---|---:",
      ...Array.from({ length: 101 }, (_, i) => `行${i + 1}|值`),
    ].join("\n");
    const start = "前文\n\n";
    const end = "\n\n后文";
    const { adapter, view } = await open(start + raw + end);
    const last = cell(view, 100, 1);
    last.focus();
    press(last, "Tab");
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 0)));
    const secondPage = cell(view, 101, 0);
    input(secondPage, "**草稿|当前**");
    const commands = tableContextActions(secondPage);
    const whole = commands.find(({ id }) => id === "copy-table-markdown");
    whole?.run();
    const copied = raw.replace("行101|值", "**草稿\\|当前**|值");
    expect(write).toHaveBeenLastCalledWith(copied);
    expect(adapter.getValue()).toBe(start + raw + end);
    expect(flushActiveTableEdit(view, false)).toBe(true);
    whole?.run();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(copied);
    adapter.setValue(start + copied.replace("行1|值", "外部修改|值") + end);
    whole?.run();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("只读单元格仍可复制，组字过程和剪贴板失败可保留选区", async () => {
    const write = markdownClipboard();
    const { adapter, view } = await open(source, true);
    const target = cell(view, 1, 0);
    target.focus();
    target.setSelectionRange(0, 2, "backward");
    press(target, "C", { ctrlKey: true, shiftKey: true, isComposing: true });
    expect(write).not.toHaveBeenCalled();
    write.mockRejectedValueOnce(new Error("clipboard denied"));
    copyMarkdown(target);
    expect(write).toHaveBeenCalledWith("甲|");
    await vi.waitFor(() =>
      expect(view.dom.querySelector(".cm-announced")?.textContent).toContain("无法复制 Markdown"),
    );
    expect(target.selectionDirection).toBe("backward");
    expect(adapter.getValue()).toBe(source);
  });
});

describe("表格交互", () => {
  it("命令面板确认源码行列时展开表格第 2 页并映射转义后的单元格光标", async () => {
    const raw = [
      "| 名称 | 值 |",
      "| --- | --- |",
      ...Array.from({ length: 100 }, (_, i) => `| 行${i + 1} | 值 |`),
      "| 行101 | 甲\\|乙 |",
    ].join("\n");
    const { view, adapter } = await open(raw);
    const original = cell(view, 1, 0);
    original.focus();
    const context = adapter.prepareCommandContext()!;
    const line = view.state.doc.line(103);
    const column = line.text.indexOf("乙") + 1;
    context.previewLine({ line: 103, column });
    expect(cell(view, 101, 1)).toBeNull();
    expect(context.jumpToLine({ line: 103, column })).toBe(true);
    expect(view.state.selection.main.head).toBe(line.from + column - 1);
    await vi.waitFor(() => {
      const target = cell(view, 101, 1);
      expect(view.root.activeElement).toBe(target);
      expect(target.value).toBe("甲|乙");
      expect([target.selectionStart, target.selectionEnd]).toEqual([2, 2]);
    });
    expect(adapter.getValue()).toBe(raw);
  });

  it("取消行预览可从命令面板快照恢复表格多格选区", async () => {
    const { view, adapter } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    press(first, "ArrowDown", { altKey: true, shiftKey: true });
    const before = copy(first);
    expect(before.setData).toHaveBeenCalledWith("text/plain", "甲|乙\n丙");
    const command = adapter.prepareCommandContext()!;
    command.previewLine({ line: 1 });
    // Recreated widgets lose their local selection unless it is in the captured position.
    press(first, "Escape");
    expect(copy(first).event.defaultPrevented).toBe(false);
    expect(command.restoreFocus()).toEqual({ cell: first });
    expect(copy(first).setData).toHaveBeenCalledWith("text/plain", "甲|乙\n丙");
    expect(adapter.getValue()).toBe(source);
  });

  it("Ctrl+Shift+Enter 先提交草稿，再在文末表格外插入可单独撤销的段落", async () => {
    const { view, adapter } = await open(source);
    const target = cell(view, 1, 0);
    target.focus();
    input(target, "**续写|草稿**");
    const event = press(target, "Enter", { ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    const committed = source.replace("甲\\|乙", "**续写\\|草稿**");
    expect(adapter.getValue()).toBe(committed + "\n\n");
    expect(view.state.selection.main.head).toBe(committed.length + 2);
    expect(view.root.activeElement).toBe(view.contentDOM);
    adapter.undo();
    expect(adapter.getValue()).toBe(committed);
    adapter.redo();
    expect(adapter.getValue()).toBe(committed + "\n\n");
  });

  it("表格后已有可直接续写的空段时只移动光标", async () => {
    const note = source + "\n\n\n\n后文";
    const { view, adapter } = await open(note);
    const target = cell(view, 1, 0);
    target.focus();
    press(target, "Enter", { ctrlKey: true, shiftKey: true });
    expect(adapter.getValue()).toBe(note);
    expect(view.state.selection.main.head).toBe(source.length + 2);
    expect(view.root.activeElement).toBe(view.contentDOM);
    adapter.undo();
    expect(adapter.getValue()).toBe(note);
  });

  it("第 2 页在表格前插入段落时，表格偏移变化仍保留当前页", async () => {
    const raw = [
      "| 名称 | 值 |",
      "| --- | --- |",
      ...Array.from({ length: 101 }, (_, i) => `| 行${i + 1} | 值 |`),
    ].join("\n");
    const { view, adapter } = await open(raw);
    const lastOnPage = cell(view, 100, 1);
    lastOnPage.focus();
    press(lastOnPage, "Tab");
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 0)));
    tableContextActions(cell(view, 101, 0))
      .find(({ id }) => id === "paragraph-before")
      ?.run();
    expect(adapter.getValue()).toBe("\n\n" + raw);
    expect(view.state.selection.main.head).toBe(0);
    await vi.waitFor(() => expect(cell(view, 101, 0).value).toBe("行101"));
    expect(view.root.activeElement).toBe(view.contentDOM);
  });

  it("组字和只读时不插入表格外段落，草稿提交失败时保留单元格", async () => {
    const { view, adapter } = await open(source);
    const target = cell(view, 1, 0);
    target.focus();
    const key = { ctrlKey: true, shiftKey: true };
    input(target, "待保存");
    expect(press(target, "Enter", { ...key, isComposing: true }).defaultPrevented).toBe(false);
    adapter.setReadOnly(true);
    expect(tableContextActions(target).find(({ id }) => id === "paragraph-after")?.disabled).toBe(
      true,
    );
    press(target, "Enter", key);
    expect(adapter.getValue()).toBe(source);
    adapter.setReadOnly(false);
    const dispatch = vi.spyOn(view, "dispatch").mockImplementationOnce(() => {
      throw new Error("测试提交失败");
    });
    press(target, "Enter", key);
    dispatch.mockRestore();
    expect(target.value).toBe("待保存");
    expect(view.root.activeElement).toBe(target);
    expect(adapter.getValue()).toBe(source);
  });

  it("整块复制按行列输出，剪贴板拒绝写入时不清空单元格", async () => {
    const { adapter, view } = await open();
    const anchor = cell(view, 1, 0);
    anchor.focus();
    cell(view, 2, 1).dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    const result = copy(anchor);
    expect(result.event.defaultPrevented).toBe(true);
    expect(result.setData).toHaveBeenCalledWith("text/plain", "甲|乙\t原有备注\n丙\t丁");
    expect(result.setData).toHaveBeenCalledWith("text/html", expect.stringContaining("<table>"));

    const cut = new Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(cut, "clipboardData", {
      value: {
        setData: () => {
          throw new Error("clipboard unavailable");
        },
      },
    });
    anchor.dispatchEvent(cut);
    expect(cut.defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);
    expect(press(anchor, "Delete").defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(
      source.replace("| 甲\\|乙 | 原有备注 |\n| 丙 | 丁 |", "|  |  |\n|  |  |"),
    );
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("对齐矩形选区中的所有列，保留草稿、选区和一次撤销", async () => {
    const original = [
      "开头",
      "",
      "| 名称 | 数量 | 小计 | 备注 |",
      "| :---- |    :---: | ---:|  -----  |",
      "| 甲 | 1 | 10 | 记录甲 |",
      "| 乙 | 2 | 20 | 记录乙 |",
      "",
      "末尾",
    ].join("\n");
    const { adapter, view } = await open(original);
    const anchor = cell(view, 2, 2);
    anchor.focus();
    input(anchor, "草稿|内容");
    anchor.setSelectionRange(1, 4, "backward");
    cell(view, 1, 0).dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    const align = () => view.dom.querySelector<HTMLButtonElement>("[data-align=center]")!;
    expect(align().getAttribute("aria-pressed")).toBe("false");
    align().click();

    const withDraft = original.replace("| 乙 | 2 | 20 |", "| 乙 | 2 | 草稿\\|内容 |");
    const aligned = withDraft.replace(
      "| :---- |    :---: | ---:|  -----  |",
      "| :---: |    :---: | :---:|  -----  |",
    );
    expect(adapter.getValue()).toBe(aligned);
    await vi.waitFor(() => {
      expect(anchor.isConnected).toBe(false);
      expect(view.root.activeElement).toBe(cell(view, 2, 2));
    });
    const restored = cell(view, 2, 2);
    expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection]).toEqual([
      1,
      4,
      "backward",
    ]);
    expect(align().getAttribute("aria-pressed")).toBe("true");
    expect(copy(restored).setData).toHaveBeenCalledWith(
      "text/plain",
      "甲\t1\t10\n乙\t2\t草稿|内容",
    );
    const alignedDocument = view.state.doc;
    align().click();
    expect(view.state.doc).toBe(alignedDocument);
    adapter.undo();
    expect(adapter.getValue()).toBe(withDraft);
    adapter.redo();
    expect(adapter.getValue()).toBe(aligned);
  });

  it("键盘选区交给对齐按钮，取消选区后仍可单独对齐当前列", async () => {
    const { adapter, view } = await open(alignedSource);
    const anchor = cell(view, 1, 0);
    anchor.focus();
    press(anchor, "ArrowRight", { altKey: true, shiftKey: true });
    press(anchor, "ArrowRight", { altKey: true, shiftKey: true });
    const right = view.dom.querySelector<HTMLButtonElement>("[data-align=right]")!;
    right.focus();
    right.click();
    expect(adapter.getValue()).toBe(
      alignedSource.replace("| :--- | :---: | ---: | --- |", "| ---: | ---: | ---: | --- |"),
    );
    await vi.waitFor(() => expect(view.root.activeElement).toBe(cell(view, 1, 0)));

    expect(press(cell(view, 1, 0), "Escape").defaultPrevented).toBe(true);
    view.dom.querySelector<HTMLButtonElement>("[data-align=left]")!.click();
    expect(adapter.getValue()).toBe(
      alignedSource.replace("| :--- | :---: | ---: | --- |", "| :--- | ---: | ---: | --- |"),
    );
  });

  it("对齐后的表格重绘不会抢走用户随后切换的焦点", async () => {
    const { view } = await open(alignedSource);
    const anchor = cell(view, 1, 0);
    anchor.focus();
    press(anchor, "ArrowRight", { altKey: true, shiftKey: true });
    view.dom.querySelector<HTMLButtonElement>("[data-align=right]")!.click();
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();

    await vi.waitFor(() => expect(anchor.isConnected).toBe(false));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(view.root.activeElement).toBe(outside);
  });

  it("复制或剪切矩形选区时保留相应列的对齐和纯文本", async () => {
    const { adapter, view } = await open(alignedSource);
    const anchor = cell(view, 0, 1);
    anchor.focus();
    cell(view, 1, 2).dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );

    for (const action of ["copy", "cut"] as const) {
      const result = copy(anchor, action);
      expect(result.event.defaultPrevented).toBe(true);
      expect(result.setData).toHaveBeenCalledWith("text/plain", "数量\t小计\n1\t10");
      const html = result.setData.mock.calls.find(([format]) => format === "text/html")?.[1];
      expect(clipboardAlignments(html ?? "")).toEqual([
        ["center", "right"],
        ["center", "right"],
      ]);
    }

    expect(adapter.getValue()).toContain("| :--- | :---: | ---: | --- |");
    expect(adapter.getValue()).toContain("| 甲 |  |  | 记录甲 |");
  });

  it("经大纲筛选和标题跳转后，返回可继续复制原来的矩形表格选区", async () => {
    const note = alignedSource + "\n\n# 跳转目标\n";
    const onAnchorNavigated = vi.fn<NonNullable<CreateEditorAdapterOptions["onAnchorNavigated"]>>();
    const { adapter, view } = await open(note, false, { onAnchorNavigated });
    const anchor = cell(view, 0, 1);
    anchor.focus();
    cell(view, 1, 2).dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    expect(copy(anchor).setData).toHaveBeenCalledWith("text/plain", "数量\t小计\n1\t10");

    const outline = document.body.appendChild(document.createElement("aside"));
    const filter = outline.appendChild(document.createElement("input"));
    const heading = outline.appendChild(document.createElement("button"));
    outline.addEventListener("focusin", ({ relatedTarget }) => {
      if (!(relatedTarget instanceof Node && outline.contains(relatedTarget))) {
        adapter.rememberToolbarOrigin(relatedTarget);
      }
    });
    filter.focus();
    heading.focus();

    const navigation = adapter.prepareHeadingNavigation()!;
    expect(navigation.jump(note.indexOf("# 跳转目标"))).toBe(true);
    expect(onAnchorNavigated).toHaveBeenCalledOnce();
    const origin = onAnchorNavigated.mock.calls[0]![0];
    expect(origin.tableCell?.gridSelection?.kind).toBe("cells");
    expect(adapter.restoreNavigationPosition(origin)).toBe(true);
    await vi.waitFor(() => {
      const restored = cell(view, 0, 1);
      expect(document.activeElement).toBe(restored);
      const copied = copy(restored);
      expect(copied.setData).toHaveBeenCalledWith("text/plain", "数量\t小计\n1\t10");
      const html = copied.setData.mock.calls.find(([format]) => format === "text/html")?.[1];
      expect(clipboardAlignments(html ?? "")).toEqual([
        ["center", "right"],
        ["center", "right"],
      ]);
    });
    expect(adapter.getValue()).toBe(note);
  });

  it("切出表格后若正文有变，不会复用过期的矩形或单元格快照", async () => {
    const note = alignedSource + "\n\n# 跳转目标\n";
    const { adapter, view } = await open(note);
    const first = cell(view, 1, 1);
    first.focus();
    press(first, "ArrowRight", { altKey: true, shiftKey: true });
    expect(copy(first).setData).toHaveBeenCalledWith("text/plain", "1\t10");

    const filter = document.body.appendChild(document.createElement("input"));
    filter.addEventListener("focus", ({ relatedTarget }) => {
      adapter.rememberToolbarOrigin(relatedTarget);
    });
    filter.focus();
    const updated = "新段落\n\n" + note;
    adapter.setValue(updated);

    const position = adapter.captureNavigationPosition();
    expect(position).not.toBeNull();
    expect(position?.tableCell).toBeUndefined();
    expect(adapter.getValue()).toBe(updated);
  });

  it("复制整表、当前行、当前列和菜单选区时保留相应列的对齐", async () => {
    const { view } = await open(alignedSource);
    const anchor = cell(view, 1, 2);
    anchor.focus();

    type ClipboardFormats = Record<string, Blob>;
    vi.stubGlobal(
      "ClipboardItem",
      vi.fn(function (formats: ClipboardFormats) {
        return formats;
      }),
    );
    const write = vi.fn<(items: ClipboardFormats[]) => Promise<void>>(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { write } });

    for (const label of ["复制表格", "复制当前行", "复制当前列"]) {
      view.dom.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
    }
    cell(view, 2, 3).dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );
    tableContextActions(anchor)
      .find((action) => action.id === "copy-region")!
      .run();

    const copies = await Promise.all(
      write.mock.calls.map(async ([[formats]]) => ({
        text: await formats!["text/plain"]!.text(),
        alignments: clipboardAlignments(await formats!["text/html"]!.text()),
      })),
    );
    const allColumns = ["left", "center", "right", ""];
    expect(copies).toEqual([
      {
        text: "名称\t数量\t小计\t备注\n甲\t1\t10\t记录甲\n乙\t2\t20\t记录乙",
        alignments: [allColumns, allColumns, allColumns],
      },
      { text: "甲\t1\t10\t记录甲", alignments: [allColumns] },
      { text: "小计\n10\n20", alignments: [["right"], ["right"], ["right"]] },
      {
        text: "10\t记录甲\n20\t记录乙",
        alignments: [
          ["right", ""],
          ["right", ""],
        ],
      },
    ]);
  });

  it("在菜单中移动数据行，整次移动可撤销且保留之前的单元格草稿", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "移动前草稿");
    const action = tableContextActions(first).find(({ id }) => id === "move-row-down");
    expect(action?.disabled).toBe(false);
    action?.run();
    const drafted = source.replace("甲\\|乙", "移动前草稿");
    const moved = drafted.replace(
      "| 移动前草稿 | 原有备注 |\n| 丙 | 丁 |",
      "| 丙 | 丁 |\n| 移动前草稿 | 原有备注 |",
    );
    expect(adapter.getValue()).toBe(moved);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 0)));
    expect(
      tableContextActions(cell(view, 0, 0)).find(({ id }) => id === "move-row-down")?.disabled,
    ).toBe(true);
    adapter.undo();
    expect(adapter.getValue()).toBe(drafted);
    adapter.redo();
    expect(adapter.getValue()).toBe(moved);
  });

  it("Alt+↑/↓ 调整数据行，保留单元格草稿、反向选区与独立撤销", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "待保存草稿");
    first.setSelectionRange(1, 4, "backward");
    const drafted = source.replace("甲\\|乙", "待保存草稿");
    const moved = drafted.replace(
      "| 待保存草稿 | 原有备注 |\n| 丙 | 丁 |",
      "| 丙 | 丁 |\n| 待保存草稿 | 原有备注 |",
    );
    expect(press(first, "ArrowDown", { altKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(moved);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 0)));
    const destination = cell(view, 2, 0);
    expect([
      destination.selectionStart,
      destination.selectionEnd,
      destination.selectionDirection,
    ]).toEqual([1, 4, "backward"]);
    expect(tableContextActions(destination).find(({ id }) => id === "move-row-up")?.shortcut).toBe(
      "Alt+↑",
    );
    expect(press(destination, "ArrowUp", { altKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(drafted);
    adapter.undo();
    expect(adapter.getValue()).toBe(moved);
    adapter.undo();
    expect(adapter.getValue()).toBe(drafted);
  });

  it("数据行移动不会越过表头和表尾，Alt+Shift+方向键仍选择单元格", async () => {
    const { adapter, view } = await open();
    const bubbled = vi.fn();
    view.dom.addEventListener("keydown", bubbled);
    for (const [row, direction] of [
      [0, "ArrowDown"],
      [1, "ArrowUp"],
      [2, "ArrowDown"],
    ] as const) {
      const target = cell(view, row, 0);
      target.focus();
      expect(press(target, direction, { altKey: true }).defaultPrevented).toBe(true);
    }
    expect(bubbled).not.toHaveBeenCalled();
    expect(adapter.getValue()).toBe(source);

    const first = cell(view, 1, 0);
    first.focus();
    expect(press(first, "ArrowDown", { altKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(copy(first).setData).toHaveBeenCalledWith("text/plain", "甲|乙\n丙");
    expect(adapter.getValue()).toBe(source);
  });

  it("Alt+↓ 跨表格页移动时继续选中同一数据行", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => `| 行${index + 1} | 值 |`);
    const text = ["| 名称 | 备注 |", "| --- | --- |", ...rows].join("\n");
    const { adapter, view } = await open(text);
    const from = cell(view, 100, 1);
    from.focus();
    expect(press(from, "ArrowDown", { altKey: true }).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 1)));
    expect(adapter.getValue()).toBe(
      text.replace("| 行100 | 值 |\n| 行101 | 值 |", "| 行101 | 值 |\n| 行100 | 值 |"),
    );
  });

  it("按行列粘贴前保留待提交单元格，且整次粘贴单独撤销", async () => {
    const { adapter, view } = await open();
    const target = cell(view, 1, 0);
    target.focus();
    input(target, "暂存草稿");
    const paste = (text: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? text : "") },
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    const values = "新甲\t新乙\n新丙\t新丁";
    expect(paste(Array(31).fill("越界").join("\t"))).toBe(true);
    expect(adapter.getValue()).toBe(source);
    expect(target.value).toBe("暂存草稿");
    expect(view.dom.querySelector('[role="status"]')?.textContent).toContain("尺寸限制");

    expect(paste(values)).toBe(true);
    const updated = [
      "正文",
      "",
      "| 名称 | 备注 |",
      "| --- | --- |",
      "| 新甲 | 新乙 |",
      "| 新丙 | 新丁 |",
    ].join("\n");
    expect(adapter.getValue()).toBe(updated);
    adapter.undo();
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "暂存草稿"));
    adapter.redo();
    expect(adapter.getValue()).toBe(updated);
  });

  it("复制整表 Markdown 后能按网格粘贴并保留目标对齐及相邻列", async () => {
    const writeText = markdownClipboard();
    const raw = ["| **名称** | `字\\|面` |", "| :--- | ---: |", "| 左\\|右 | 甲<BR />乙 |"].join(
      "\n",
    );
    const origin = await open(raw);
    const originCell = cell(origin.view, 1, 0);
    originCell.focus();
    tableContextActions(originCell)
      .find(({ id }) => id === "copy-table-markdown")!
      .run();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(raw);
    const copied = writeText.mock.calls[0]![0];

    const original = `前文\n\n${alignedSource}\n\n后文`;
    const { adapter, view } = await open(original);
    const target = cell(view, 1, 1);
    target.focus();
    const paste = (text: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? text : "") },
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(paste(`${copied}\n表格后面的说明`)).toBe(false);
    expect(adapter.getValue()).toBe(original);
    expect(paste(copied.replaceAll("\n", "\r\n"))).toBe(true);
    expect(adapter.getValue()).toBe(
      original
        .replace("| 甲 | 1 | 10 | 记录甲 |", "| 甲 | **名称** | `字\\|面` | 记录甲 |")
        .replace("| 乙 | 2 | 20 | 记录乙 |", "| 乙 | 左\\|右 | 甲<BR />乙 | 记录乙 |"),
    );
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(cell(view, 1, 1));
      expect(cell(view, 2, 2).value).toBe("甲\n乙");
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
    expect(origin.adapter.getValue()).toBe(raw);
  });

  it("选中和删除单元格内的词语时保留表格并可撤销", async () => {
    const text = source.replace("| 丙 | 丁 |", "| **中文** | 丁 |");
    const { adapter, view } = await open(text);
    const target = cell(view, 2, 0);
    target.focus();
    target.setSelectionRange(3, 3);
    expect(press(target, "d", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(target.value.slice(target.selectionStart, target.selectionEnd)).toBe("中文");
    expect(press(target, "D", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(text.replace("| **中文** | 丁 |", "|  | 丁 |"));
    adapter.undo();
    expect(adapter.getValue()).toBe(text);
  });

  it("只读允许选择和复制，阻止任何单元格内容和结构变更", async () => {
    const { adapter, view } = await open(source, true);
    const first = cell(view, 1, 0);
    expect(first.readOnly).toBe(true);
    first.focus();
    expect(press(first, "ArrowDown", { altKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);
    expect(press(first, "e", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(first.value.slice(first.selectionStart, first.selectionEnd)).toBe("甲|乙");
    expect(copy(first).event.defaultPrevented).toBe(false);

    const controls = [
      ...view.dom.querySelectorAll<HTMLButtonElement>("[data-action], [data-align]"),
    ];
    expect(controls).toHaveLength(8);
    expect(controls.every((control) => control.disabled)).toBe(true);
    for (const control of controls) control.dispatchEvent(new MouseEvent("click"));
    press(first, "Enter", { ctrlKey: true });
    press(first, "Backspace", { ctrlKey: true, shiftKey: true });
    const last = cell(view, 2, 1);
    last.focus();
    expect(press(last, "Tab").defaultPrevented).toBe(false);
    input(last, "锁定期间写入");
    press(last, "Enter");
    expect(flushActiveTableEdit()).toBe(false);
    expect(adapter.getValue()).toBe(source);
    last.value = "丁";
    expect(flushActiveTableEdit()).toBe(true);
  });

  it("编辑中切换只读会锁住已渲染单元格、待处理提交和工具栏", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "等待写入的草稿");
    adapter.setReadOnly(true);
    const add = view.dom.querySelector<HTMLButtonElement>('button[data-action="add-row"]')!;
    press(first, "Enter");
    add.dispatchEvent(new MouseEvent("click"));
    await vi.waitFor(() => {
      expect(first.readOnly).toBe(true);
      expect(add.disabled).toBe(true);
    });
    expect(adapter.getValue()).toBe(source);
    adapter.setReadOnly(false);
    await vi.waitFor(() => {
      expect(first.readOnly).toBe(false);
      expect(add.disabled).toBe(false);
    });
    press(first, "Enter");
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "等待写入的草稿"));
  });

  it("输入法组字期间的强制保存会等待，确认组字后可以提交且重复调用无副作用", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    first.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input(first, "组字中的表格内容");
    expect(press(first, "ArrowDown", { altKey: true }).defaultPrevented).toBe(false);
    expect(flushActiveTableEdit()).toBe(false);
    expect(first.value).toBe("组字中的表格内容");
    expect(adapter.getValue()).toBe(source);
    first.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(flushActiveTableEdit()).toBe(true);
    const updated = source.replace("甲\\|乙", "组字中的表格内容");
    expect(adapter.getValue()).toBe(updated);
    expect(flushActiveTableEdit()).toBe(true);
    expect(adapter.getValue()).toBe(updated);
  });

  it("源单元格已变化时拒绝强制提交旧草稿，保留两份内容", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "未提交旧草稿");
    const from = source.indexOf("甲\\|乙");
    view.dispatch({ changes: { from, to: from + "甲\\|乙".length, insert: "其他编辑" } });
    expect(flushActiveTableEdit()).toBe(false);
    expect(first.value).toBe("未提交旧草稿");
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "其他编辑"));

    first.value = "甲|乙";
    expect(flushActiveTableEdit()).toBe(true);
  });

  it("小部件离开视口后可在源文档未变化时提交待处理表格文本", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "待提交草稿");
    first.closest(".cm-table-widget")?.remove();

    expect(first.isConnected).toBe(false);
    expect(flushActiveTableEdit()).toBe(true);
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "待提交草稿"));
  });

  it("销毁旧编辑器后，失效的单元格回调不会阻塞新编辑器", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "旧编辑器的草稿");
    adapter.setReadOnly(true);
    expect(flushActiveTableEdit()).toBe(false);
    expect(first.value).toBe("旧编辑器的草稿");
    adapter.destroy();
    editors.splice(editors.indexOf(adapter), 1);

    const { adapter: current, view: currentView } = await open();
    const inputNow = cell(currentView, 1, 0);
    inputNow.focus();
    input(inputNow, "当前编辑器的草稿");
    expect(flushActiveTableEdit()).toBe(true);
    expect(current.getValue()).toBe(source.replace("甲\\|乙", "当前编辑器的草稿"));
  });

  it("派发失败的强制提交返回失败，可重试且保留原始草稿", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "第一段\n第二段");
    const dispatch = vi.spyOn(view, "dispatch").mockImplementationOnce(() => {
      throw new Error("测试提交失败");
    });
    expect(flushActiveTableEdit()).toBe(false);
    expect(first.value).toBe("第一段\n第二段");
    expect(adapter.getValue()).toBe(source);
    dispatch.mockRestore();
    expect(flushActiveTableEdit()).toBe(true);
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "第一段<br>第二段"));
  });

  it("Ctrl+L 选中当前表格行并复制为行数据，Ctrl+E 恢复单元格原生选区", async () => {
    const { adapter, view } = await open();
    adapter.setSelection(1);
    const first = cell(view, 1, 0);
    first.focus();
    expect(press(first, "l", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(first.closest("tr")?.classList.contains("cm-table-row-selected")).toBe(true);
    expect(adapter.getSelection()).toEqual({ from: 1, to: 1 });
    const row = copy(first);
    expect(row.event.defaultPrevented).toBe(true);
    expect(row.setData).toHaveBeenCalledWith("text/plain", "甲|乙\t原有备注");
    expect(row.setData).toHaveBeenCalledWith(
      "text/html",
      expect.stringContaining("<td>甲|乙</td>"),
    );

    press(first, "e", { ctrlKey: true });
    expect(first.selectionEnd - first.selectionStart).toBe(first.value.length);
    expect(first.closest("tr")?.classList.contains("cm-table-row-selected")).toBe(false);
    expect(copy(first).event.defaultPrevented).toBe(false);
    press(first, "b", { ctrlKey: true });
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "**甲\\|乙**"));
  });

  it("整行复制后粘贴到单元格时插入新行，保留相邻行与原始转义", async () => {
    const { adapter, view } = await open();
    const original = cell(view, 1, 0);
    original.focus();
    press(original, "l", { ctrlKey: true });
    const copied = new Map(copy(original).setData.mock.calls);
    expect(copied.get("text/html")).toContain("data-quicknote-table-structure");

    const target = cell(view, 2, 1);
    target.focus();
    expect(pasteCell(target, copied.get("text/plain")!, copied.get("text/html"))).toBe(true);
    expect(adapter.getValue()).toBe(
      source.replace("| 丙 | 丁 |", "| 甲\\|乙 | 原有备注 |\n| 丙 | 丁 |"),
    );
    const placed = await vi.waitFor(() => {
      const active = cell(view, 2, 1);
      expect(document.activeElement).toBe(active);
      expect(active.closest("tr")?.classList.contains("cm-table-row-selected")).toBe(true);
      return active;
    });
    expect(press(placed, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);
  });

  it("Ctrl+X 剪切明确选中的整行，粘贴可移动该行，撤销保留已提交草稿", async () => {
    const { adapter, view } = await open();
    const second = cell(view, 2, 1);
    second.focus();
    input(second, "草稿|备注");
    press(second, "l", { ctrlKey: true });
    expect(press(second, "x", { ctrlKey: true }).defaultPrevented).toBe(false);
    const cut = copy(second, "cut");
    expect(cut.event.defaultPrevented).toBe(true);
    const fields = new Map(cut.setData.mock.calls);
    expect(fields.get("text/plain")).toBe("丙\t草稿|备注");
    expect(fields.get("text/html")).toContain("data-quicknote-table-structure");
    const remaining = source.replace("\n| 丙 | 丁 |", "");
    expect(adapter.getValue()).toBe(remaining);

    const target = await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(active.value).toBe("原有备注");
      return active;
    });
    expect(pasteCell(target, fields.get("text/plain")!, fields.get("text/html"))).toBe(true);
    expect(adapter.getValue()).toBe(remaining.replace("| 甲", "| 丙 | 草稿\\|备注 |\n| 甲"));
    adapter.undo();
    expect(adapter.getValue()).toBe(remaining);
    adapter.undo();
    expect(adapter.getValue()).toBe(source.replace("| 丁 |", "| 草稿\\|备注 |"));
  });

  it("整行剪切保护表头，富文本写入失败时保留结构与草稿", async () => {
    const { adapter, view } = await open();
    const header = cell(view, 0, 0);
    header.focus();
    press(header, "l", { ctrlKey: true });
    const protectedRow = copy(header, "cut");
    expect(protectedRow.event.defaultPrevented).toBe(true);
    expect(protectedRow.setData).not.toHaveBeenCalled();
    expect(adapter.getValue()).toBe(source);

    const row = cell(view, 1, 1);
    row.focus();
    input(row, "留住的草稿");
    press(row, "l", { ctrlKey: true });
    const denied = new Event("cut", { bubbles: true, cancelable: true });
    const setData = vi.fn((type: string) => {
      if (type === "text/html") throw new Error("clipboard unavailable");
    });
    Object.defineProperty(denied, "clipboardData", { value: { setData } });
    row.dispatchEvent(denied);
    expect(denied.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledTimes(1);
    expect(adapter.getValue()).toBe(source);
    expect(row.value).toBe("留住的草稿");
    expect(document.activeElement).toBe(row);
  });

  it("整列剪切保护唯一列", async () => {
    const single = "| 唯一 |\n| ---: |\n| 内容 |";
    const only = await open(single);
    const inputCell = cell(only.view, 1, 0);
    inputCell.focus();
    tableContextActions(inputCell)
      .find(({ id }) => id === "select-current-column")
      ?.run();
    await vi.waitFor(() =>
      expect(only.view.dom.querySelector(".cm-table-selection-status")?.textContent).toBe(
        "已选 2 行 × 1 列",
      ),
    );
    const protectedCol = copy(inputCell, "cut");
    expect(protectedCol.event.defaultPrevented).toBe(true);
    expect(protectedCol.setData).not.toHaveBeenCalled();
    expect(only.adapter.getValue()).toBe(single);
  });

  it("同一行的其他草稿提交被拦时保留草稿与行，等待解决后再剪切", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "第一次未能提交的草稿");
    const fail = vi.spyOn(view, "dispatch").mockImplementationOnce(() => {
      throw new Error("测试提交失败");
    });
    const second = cell(view, 1, 1);
    second.focus();
    fail.mockRestore();
    expect(adapter.getValue()).toBe(source);
    press(second, "l", { ctrlKey: true });
    const blocked = copy(second, "cut");
    expect(blocked.event.defaultPrevented).toBe(true);
    expect(blocked.setData).not.toHaveBeenCalled();
    expect(adapter.getValue()).toBe(source);
    expect(first.value).toBe("第一次未能提交的草稿");
    expect(flushActiveTableEdit(view, false)).toBe(true);
    expect(adapter.getValue()).toContain("| 第一次未能提交的草稿 | 原有备注 |");
  });

  it("同一工作区跨目录整行复制时保留链接和图片目的地", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const value = [
      "| 名称 | 备注 |",
      "| --- | --- |",
      '| [原文](../docs/文档.md#leaf) | ![图片](../media/图%23.png "图题") |',
    ].join("\n");
    const origin = await open(value, false, { workspaceId, notePath: "旧区/记录/源.md" });
    const original = cell(origin.view, 1, 0);
    original.focus();
    press(original, "l", { ctrlKey: true });
    const copied = new Map(copy(original).setData.mock.calls);
    const destination = await open(source, false, { workspaceId, notePath: "新区/目标.md" });
    const target = cell(destination.view, 2, 0);
    target.focus();
    expect(pasteCell(target, copied.get("text/plain")!, copied.get("text/html"))).toBe(true);
    expect(origin.adapter.getValue()).toBe(value);
    expect(destination.adapter.getValue()).toBe(
      source.replace(
        "| 丙 | 丁 |",
        '| [原文](../%E6%97%A7%E5%8C%BA/docs/%E6%96%87%E6%A1%A3.md#leaf) | ![图片](../%E6%97%A7%E5%8C%BA/media/%E5%9B%BE%23.png "图题") |\n| 丙 | 丁 |',
      ),
    );
  });

  it("菜单选中整列后复制，普通单元格粘贴插入带标题和原对齐的新列", async () => {
    const { adapter, view } = await open(alignedSource);
    const original = cell(view, 1, 2);
    original.focus();
    const action = tableContextActions(original).find(({ id }) => id === "select-current-column");
    expect(action?.label).toBe("选择当前列");
    action?.run();
    const copied = await vi.waitFor(() => {
      const fields = new Map(copy(cell(view, 1, 2)).setData.mock.calls);
      expect(fields.get("text/html")).toContain("data-quicknote-table-structure");
      return fields;
    });
    const target = cell(view, 1, 1);
    target.focus();
    expect(pasteCell(target, copied.get("text/plain")!, copied.get("text/html"))).toBe(true);
    expect(adapter.getValue()).toBe(
      [
        "| 名称 | 小计 | 数量 | 小计 | 备注 |",
        "| :--- | ---: | :---: | ---: | --- |",
        "| 甲 | 10 | 1 | 10 | 记录甲 |",
        "| 乙 | 20 | 2 | 20 | 记录乙 |",
      ].join("\n"),
    );
    const placed = await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(active.value).toBe("10");
      return active;
    });
    expect(press(placed, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(alignedSource);
  });

  it("表格行内预览渲染格式和安全链接，并保留原始 Markdown", async () => {
    const text = [
      "| **名称** | 备注 |",
      "| --- | --- |",
      "| **中文** *斜体* ~~已删除~~ `A\\|B` [**网站**](https://example.com) [参考][ref] \\*字面\\* | <img src=x onerror=alert(1)> [不安全](javascript:alert(1)) |",
      "",
      "[ref]: ./guide.md#说明",
    ].join("\n");
    const { adapter, view } = await open(text);
    const preview = cell(view, 1, 0).nextElementSibling!;
    expect(preview.querySelector("strong")?.textContent).toBe("中文");
    expect(preview.querySelector("em")?.textContent).toBe("斜体");
    expect(preview.querySelector("del")?.textContent).toBe("已删除");
    expect(preview.querySelector("code")?.textContent).toBe("A|B");
    expect(preview.textContent).toContain("*字面*");
    const outerLink = preview.querySelector("a")!;
    expect(tableCellAt(outerLink.firstElementChild)).toBe(cell(view, 1, 0));
    expect(tableCellLink(outerLink.firstElementChild)).toBe("https://example.com");
    expect(outerLink.hasAttribute("href")).toBe(false);
    expect(preview.querySelectorAll("a")[1]?.dataset.href).toContain("./guide.md#");
    expect(view.dom.querySelector(".cm-table-grid img, [data-href^='javascript:']")).toBeNull();

    const navigate = vi.fn();
    view.dom.addEventListener(tableLinkActivateEvent, navigate);
    press(outerLink, "Enter");
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ detail: "https://example.com" }),
    );
    expect(adapter.getValue()).toBe(text);

    adapter.setValue(text.replace("./guide.md#说明", "./revised.md#说明"));
    await vi.waitFor(() => {
      expect(cell(view, 1, 0).nextElementSibling?.querySelectorAll("a")[1]?.dataset.href).toContain(
        "./revised.md#",
      );
    });
  });

  it("调整表格结构时原有 Markdown 转义不会被加倍", async () => {
    const text = source.replace("甲\\|乙", "\\*甲\\|乙\\*");
    const { adapter, view } = await open(text);
    const first = cell(view, 1, 0);
    first.focus();
    press(first, "Enter", { ctrlKey: true });
    expect(adapter.getValue()).toContain("| \\*甲\\|乙\\* | 原有备注 |\n|  |  |");
  });

  it("从单元格格式命令保留反向原生选区、可撤销和原有转义", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    first.setSelectionRange(0, 3, "backward");
    expect(runTableCellFormat(first, "code")).toBe(true);
    const edited = source.replace("甲\\|乙", "`甲\\|乙`");
    expect(adapter.getValue()).toBe(edited);
    await vi.waitFor(() => {
      const current = cell(view, 1, 0);
      expect(current).not.toBe(first);
      expect(document.activeElement).toBe(current);
      expect(current.value.slice(current.selectionStart, current.selectionEnd)).toBe("甲|乙");
      expect(current.selectionDirection).toBe("backward");
      expect(copy(current).event.defaultPrevented).toBe(false);
    });
    press(cell(view, 1, 0), "z", { ctrlKey: true });
    expect(adapter.getValue()).toBe(source);
  });

  it("单元格 Ctrl+K 创建链接，对方括号和管道使用正确 Markdown 转义", async () => {
    const text = source.replace("甲\\|乙", "标签 [甲\\|乙]");
    const { adapter, view } = await open(text);
    const first = cell(view, 1, 0);
    first.focus();
    first.select();
    expect(press(first, "k", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toContain("| [标签 \\[甲\\|乙\\]]() | 原有备注 |");
    await vi.waitFor(() => {
      const current = cell(view, 1, 0);
      expect(document.activeElement).toBe(current);
      expect(current.value.slice(current.selectionStart, current.selectionEnd + 1)).toBe(")");
    });
  });

  it("有链接选择器时，表格 Ctrl+K 保留已有草稿，取消恢复同一单元格的反向选区", async () => {
    const onLinkPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const { adapter, view } = await open(source, false, { notePath: "正文.md", onLinkPicker });
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "准备|检查 草稿");
    first.setSelectionRange(0, 5, "backward");
    expect(press(first, "k", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(onLinkPicker).toHaveBeenCalledOnce();
    const request = onLinkPicker.mock.calls[0]![0];
    const drafted = source.replace("甲\\|乙", "准备\\|检查 草稿");
    expect(request.text).toBe("准备|检查");
    expect(request.markdown).toBe(drafted);
    expect(adapter.getValue()).toBe(drafted);
    const control = document.body.appendChild(document.createElement("button"));
    control.focus();
    expect(request.restoreFocus?.()).toBe(false);
    expect(document.activeElement).toBe(control);
    control.remove();
    expect(request.restoreFocus?.()).toBe(true);
    const current = cell(view, 1, 0);
    expect(document.activeElement).toBe(current);
    expect([current.selectionStart, current.selectionEnd, current.selectionDirection]).toEqual([
      0,
      5,
      "backward",
    ]);
    expect(adapter.getValue()).toBe(drafted);
  });

  it("表格链接确认保持列和管道转义，一次撤销只移除链接", async () => {
    const { adapter, view } = await open(source, false, { notePath: "正文.md" });
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "准备|检查 草稿");
    first.setSelectionRange(0, 5, "backward");
    const request = prepareTableCellLink(first);
    expect(request).not.toBeNull();
    const control = document.body.appendChild(document.createElement("button"));
    control.focus();
    expect(request?.apply("准备|检查", "资料/%E6%A3%80%E6%9F%A5.md#流程")).toBe(true);
    const linked = source.replace("甲\\|乙", "[准备\\|检查](资料/%E6%A3%80%E6%9F%A5.md#流程) 草稿");
    expect(adapter.getValue()).toBe(linked);
    expect(request?.apply("改写", "#另一处")).toBe(false);
    control.remove();
    expect(request?.restoreFocus?.()).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 1, 0)));
    const current = cell(view, 1, 0);
    expect(document.activeElement).toBe(current);
    expect([current.selectionStart, current.selectionEnd, current.selectionDirection]).toEqual([
      1,
      6,
      "backward",
    ]);
    adapter.undo();
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "准备\\|检查 草稿"));
    adapter.redo();
    expect(adapter.getValue()).toBe(linked);
  });

  it("工具栏保留正文选区和当前单元格，焦点离开工具栏后不再使用旧选区", async () => {
    const onLinkPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const onLinkError = vi.fn();
    const { adapter, view } = await open(source, false, {
      notePath: "正文.md",
      onLinkPicker,
      onLinkError,
    });
    adapter.setSelection(0, 2);
    adapter.insertLinkFromToolbar();
    expect(onLinkPicker.mock.calls[0]?.[0].text).toBe("正文");

    const first = cell(view, 1, 0);
    first.focus();
    first.setSelectionRange(0, 3, "backward");
    adapter.insertLinkFromToolbar();
    expect(onLinkPicker.mock.calls[1]?.[0].text).toBe("甲|乙");

    const control = document.body.appendChild(document.createElement("button"));
    control.focus();
    adapter.rememberToolbarOrigin(null);
    adapter.insertLinkFromToolbar();
    expect(onLinkPicker).toHaveBeenCalledTimes(2);
    expect(onLinkError).toHaveBeenCalledOnce();
    expect(adapter.getValue()).toBe(source);
  });

  it("键盘焦点从有草稿的单元格进入工具栏后，转交到重绘的同一单元格", async () => {
    const onLinkPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const { adapter, view } = await open(source, false, { notePath: "正文.md", onLinkPicker });
    const first = cell(view, 1, 0);
    const tool = document.body.appendChild(document.createElement("button"));
    tool.addEventListener("focus", (event) => adapter.rememberToolbarOrigin(event.relatedTarget));
    first.focus();
    input(first, "准备|检查 草稿");
    first.setSelectionRange(0, 5, "backward");
    tool.focus();
    expect(adapter.getValue()).toContain("准备\\|检查 草稿");
    await vi.waitFor(() => expect(cell(view, 1, 0)).not.toBe(first));
    adapter.insertLinkFromToolbar();
    const request = onLinkPicker.mock.calls[0]?.[0];
    expect(request?.text).toBe("准备|检查");
    tool.blur();
    expect(request?.restoreFocus?.()).toBe(true);
    await vi.waitFor(() => {
      const current = cell(view, 1, 0);
      expect(document.activeElement).toBe(current);
      expect([current.selectionStart, current.selectionEnd, current.selectionDirection]).toEqual([
        0,
        5,
        "backward",
      ]);
    });
  });

  it("键盘进入工具栏后文档更新时，拒绝向新表格或旧正文光标插入链接", async () => {
    const onLinkPicker = vi.fn();
    const onLinkError = vi.fn();
    const { adapter, view } = await open(source, false, {
      notePath: "正文.md",
      onLinkPicker,
      onLinkError,
    });
    const tool = document.body.appendChild(document.createElement("button"));
    tool.addEventListener("focus", (event) => adapter.rememberToolbarOrigin(event.relatedTarget));
    cell(view, 1, 0).focus();
    tool.focus();
    const updated = source.replace("原有备注", "另一处编辑");
    adapter.setValue(updated);
    adapter.insertLinkFromToolbar();
    expect(onLinkPicker).not.toHaveBeenCalled();
    expect(onLinkError).toHaveBeenCalledOnce();
    expect(adapter.getValue()).toBe(updated);
  });

  it("表格里的引用链接按原地址打开选择器，改地址只改这一个引用", async () => {
    const text =
      source.replace("甲\\|乙 | 原有备注", "[开始][现场] | [保留][现场]") +
      "\n\n[现场]: 手册.md#检查\n";
    const { adapter, view } = await open(text, false, { notePath: "正文.md" });
    const first = cell(view, 1, 0);
    first.focus();
    first.setSelectionRange(2, 2);
    const request = prepareTableCellLink(first);
    expect(request?.text).toBe("开始");
    expect(decodeURIComponent(request?.href ?? "")).toBe("手册.md#检查");
    expect(request?.apply("开始", "另一本.md#新章节")).toBe(true);
    expect(adapter.getValue()).toBe(text.replace("[开始][现场]", "[开始](另一本.md#新章节)"));
  });

  it("确认前单元格草稿或正文变化时，已打开的表格链接请求无效", async () => {
    const { adapter, view } = await open(source, false, { notePath: "正文.md" });
    const first = cell(view, 1, 0);
    first.focus();
    first.select();
    const request = prepareTableCellLink(first);
    expect(request).not.toBeNull();
    input(first, "新草稿");
    expect(request?.apply("改写", "#目标")).toBe(false);
    expect(first.value).toBe("新草稿");
    expect(adapter.getValue()).toBe(source);
    adapter.setValue(source.replace("甲\\|乙", "外部变更"));
    expect(request?.apply("改写", "#目标")).toBe(false);
    expect(request?.restoreFocus?.()).toBe(false);
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "外部变更"));
  });

  it("复制富文本表格行写出可见纯文本和语义 HTML", async () => {
    const text = source
      .replace("| --- | --- |", "| :---: | ---: |")
      .replace("甲\\|乙", "**甲\\|乙** [网站](https://example.com)");
    const { view } = await open(text);
    const first = cell(view, 1, 0);
    first.focus();
    press(first, "l", { ctrlKey: true });
    const result = copy(first);
    expect(result.setData).toHaveBeenCalledWith("text/plain", "甲|乙 网站\t原有备注");
    expect(result.setData).toHaveBeenCalledWith(
      "text/html",
      expect.stringContaining('<strong>甲|乙</strong> <a href="https://example.com">网站</a>'),
    );
    const html = result.setData.mock.calls.find(([format]) => format === "text/html")?.[1];
    expect(clipboardAlignments(html ?? "")).toEqual([["center", "right"]]);
  });

  it("表格预览和复制保留标记、上下标、下划线及原始 TeX", async () => {
    const formula = String.raw`$x^2 + \frac{a}{b}$`;
    const value = String.raw`==重点== H~2~O X^2^ <u>下划线</u> X~long\ text~`;
    const text = source.replace("甲\\|乙", `${value} ${formula}`);
    const { adapter, view } = await open(text);
    const first = cell(view, 1, 0);
    const preview = first.nextElementSibling!;
    expect(preview.querySelector("mark")?.textContent).toBe("重点");
    expect([...preview.querySelectorAll("sub")].map((node) => node.textContent)).toEqual([
      "2",
      "long text",
    ]);
    expect(preview.querySelector("sup")?.textContent).toBe("2");
    expect(preview.querySelector("u")?.textContent).toBe("下划线");
    expect(preview.querySelector("math annotation")?.textContent).toBe(formula.slice(1, -1));

    first.focus();
    press(first, "l", { ctrlKey: true });
    const copied = copy(first);
    expect(copied.setData).toHaveBeenCalledWith(
      "text/plain",
      `重点 H2O X2 下划线 Xlong text ${formula}\t原有备注`,
    );
    expect(copied.setData).toHaveBeenCalledWith(
      "text/html",
      expect.stringContaining("<mark>重点</mark> H<sub>2</sub>O X<sup>2</sup> <u>下划线</u>"),
    );
    expect(adapter.getValue()).toBe(text);
  });

  it.each([
    ["highlight", "==甲\\|乙=="],
    ["subscript", "~甲\\|乙~"],
    ["superscript", "^甲\\|乙^"],
    ["underline", "<u>甲\\|乙</u>"],
  ] as const)("%s 表格命令保留原生反向选区和管道转义", async (action, markdown) => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    first.setSelectionRange(0, 3, "backward");
    if (action === "underline") {
      expect(press(first, "u", { ctrlKey: true }).defaultPrevented).toBe(true);
    } else {
      expect(runTableCellFormat(first, action)).toBe(true);
    }
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", markdown));
    await vi.waitFor(() => {
      const updated = cell(view, 1, 0);
      expect(updated).not.toBe(first);
      expect(document.activeElement).toBe(updated);
      expect(updated.selectionDirection).toBe("backward");
      expect(updated.value.slice(updated.selectionStart, updated.selectionEnd)).toBe("甲|乙");
    });
    expect(runTableCellFormat(cell(view, 1, 0), action)).toBe(true);
    expect(adapter.getValue()).toBe(source);
  });

  it("右键表格操作使用点中的行列，保留暂存单元格和现有正文", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "右键前输入");
    tableContextActions(cell(view, 2, 1))
      .find((action) => action.id === "add-row")
      ?.run();
    expect(adapter.getValue()).toBe(
      source.replace("甲\\|乙", "右键前输入").replace("| 丙 | 丁 |", "| 丙 | 丁 |\n|  |  |"),
    );
  });

  it("表格上下文菜单拒绝过期选择和只读状态，仍保留复制入口", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    const deleteRow = tableContextActions(first).find((action) => action.id === "delete-row")!;
    const changed = source.replace("正文", "新正文");
    adapter.setValue(changed);
    deleteRow.run();
    expect(adapter.getValue()).toBe(changed);

    await vi.waitFor(() => expect(tableContextActions(cell(view, 1, 0))).not.toHaveLength(0));
    adapter.setReadOnly(true);
    const actions = tableContextActions(cell(view, 1, 0));
    expect(actions.find((action) => action.id === "add-column")?.disabled).toBe(true);
    expect(actions.find((action) => action.id === "copy-table")?.disabled).toBeUndefined();
    actions.find((action) => action.id === "add-column")?.run();
    expect(adapter.getValue()).toBe(changed);
  });

  it("单元格保存触发重绘后不抢回用户已经移到正文的焦点", async () => {
    const { adapter, view } = await open();
    const before = cell(view, 1, 0);
    before.focus();
    input(before, "保存这个单元格");
    expect(flushActiveTableEdit()).toBe(true);
    adapter.focus();
    await vi.waitFor(() => expect(cell(view, 1, 0)).not.toBe(before));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(document.activeElement).toBe(view.contentDOM);
    expect(adapter.getValue()).toContain("| 保存这个单元格 | 原有备注 |");
  });

  it("已选中的行在单元格草稿提交后保持可复制", async () => {
    const { view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    input(first, "新增内容");
    press(first, "l", { ctrlKey: true });
    expect(flushActiveTableEdit()).toBe(true);
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(cell(view, 1, 0));
      expect(cell(view, 1, 0).closest("tr")?.classList.contains("cm-table-row-selected")).toBe(
        true,
      );
    });
    expect(copy(cell(view, 1, 0)).setData).toHaveBeenCalledWith("text/plain", "新增内容\t原有备注");
  });

  it("Ctrl+Enter 在当前行下插入，Ctrl+Shift+Backspace 删除当前行且可撤销", async () => {
    const { adapter, view } = await open();
    const first = cell(view, 1, 0);
    first.focus();
    const inserted = source.replace("\n| 丙", "\n|  |  |\n| 丙");
    press(first, "Enter", { ctrlKey: true });
    expect(adapter.getValue()).toBe(inserted);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 0)));
    press(cell(view, 2, 0), "Backspace", { ctrlKey: true, shiftKey: true });
    expect(adapter.getValue()).toBe(source);
    adapter.undo();
    expect(adapter.getValue()).toBe(inserted);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
    const header = cell(view, 0, 0);
    header.focus();
    press(header, "Backspace", { ctrlKey: true, shiftKey: true });
    expect(adapter.getValue()).toBe(source);
  });

  it("表格删除行快捷键保护表头，长按无副作用并保留撤销时的行草稿", async () => {
    const { adapter, view } = await open();
    const shortcut = { ctrlKey: true, altKey: true, shiftKey: true };
    const header = cell(view, 0, 0);
    header.focus();
    expect(press(header, "L", shortcut).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);
    const current = cell(view, 1, 0);
    current.focus();
    input(current, "当前行草稿");
    expect(press(current, "l", { ...shortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);
    expect(press(current, "l", shortcut).defaultPrevented).toBe(true);
    const remaining = source.replace("| 甲\\|乙 | 原有备注 |\n", "");
    expect(adapter.getValue()).toBe(remaining);
    const focused = await vi.waitFor(() => {
      const active = cell(view, 1, 0);
      expect(document.activeElement).toBe(active);
      expect(active.value).toBe("丙");
      return active;
    });
    expect(press(focused, "l", { ...shortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(remaining);
    adapter.undo();
    expect(adapter.getValue()).toBe(source.replace("甲\\|乙", "当前行草稿"));
  });

  it("Delete 删除明确选中的数据行，长按不影响相邻行，撤销恢复草稿", async () => {
    const { adapter, view } = await open();
    const selected = cell(view, 1, 1);
    selected.focus();
    input(selected, "未保存草稿");
    expect(press(selected, "l", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press(selected, "Delete").defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source.replace("\n| 甲\\|乙 | 原有备注 |", ""));
    const remaining = await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(active.value).toBe("丁");
      return active;
    });
    expect(press(remaining, "Delete", { repeat: true }).defaultPrevented).toBe(true);
    expect(press(remaining, "Delete").defaultPrevented).toBe(false);
    expect(press(remaining, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source.replace("原有备注", "未保存草稿"));
  });

  it("Delete 删除整列并保留相邻列的对齐和内容，撤销还原列名", async () => {
    const { adapter, view } = await open(alignedSource);
    const input = cell(view, 1, 1);
    input.focus();
    tableContextActions(input)
      .find(({ id }) => id === "select-current-column")
      ?.run();
    const selected = await vi.waitFor(() => {
      const active = cell(view, 1, 1);
      expect(document.activeElement).toBe(active);
      expect(view.dom.querySelector(".cm-table-selection-status")?.textContent).toBe(
        "已选 3 行 × 1 列",
      );
      return active;
    });
    expect(press(selected, "Delete").defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(
      [
        "| 名称 | 小计 | 备注 |",
        "| :--- | ---: | --- |",
        "| 甲 | 10 | 记录甲 |",
        "| 乙 | 20 | 记录乙 |",
      ].join("\n"),
    );
    adapter.undo();
    expect(adapter.getValue()).toBe(alignedSource);
  });

  it("Delete 保护表头、唯一一列和只读表格", async () => {
    const { adapter, view } = await open(source);
    const header = cell(view, 0, 0);
    header.focus();
    press(header, "l", { ctrlKey: true });
    expect(press(header, "Delete").defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(source);

    const single = "| 仅一列 |\n| ---: |\n| 内容 |";
    const only = await open(single);
    const data = cell(only.view, 1, 0);
    data.focus();
    tableContextActions(data)
      .find(({ id }) => id === "select-current-column")
      ?.run();
    await vi.waitFor(() => expect(document.activeElement).toBe(data));
    expect(press(data, "Delete").defaultPrevented).toBe(true);
    expect(only.adapter.getValue()).toBe(single);

    const locked = await open(source, true);
    const readOnly = cell(locked.view, 1, 0);
    readOnly.focus();
    press(readOnly, "l", { ctrlKey: true });
    expect(press(readOnly, "Delete").defaultPrevented).toBe(true);
    expect(locked.adapter.getValue()).toBe(source);
  });

  it("单独插入和删除数据行保留原有紧凑分隔线、转义和短行", async () => {
    const original = "前言\n\n名称|备注  \n:------|---:   \nA\\|B|**原注** \n短行  \n\n后记\n";
    const inserted = original.replace("\n短行", "\n|  |  |\n短行");
    const { adapter, view } = await open(original);
    const first = cell(view, 1, 0);
    first.focus();
    press(first, "Enter", { ctrlKey: true });
    expect(adapter.getValue()).toBe(inserted);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 0)));
    press(cell(view, 2, 0), "Backspace", { ctrlKey: true, shiftKey: true });
    expect(adapter.getValue()).toBe(original);
    adapter.undo();
    expect(adapter.getValue()).toBe(inserted);
  });

  it("边缘加号按目标行插入，先保留另一格草稿，再单独撤销结构操作", async () => {
    const { adapter, view } = await open();
    const draft = cell(view, 1, 1);
    draft.focus();
    input(draft, "草稿内容");
    const leading = view.dom.querySelector<HTMLButtonElement>(
      '[data-table-row="2"] [data-table-insert="add-row-before"]',
    )!;
    expect(leading.getAttribute("aria-label")).toBe("在第 2 行上方插入行");
    leading.click();
    const committed = source.replace("原有备注", "草稿内容");
    expect(adapter.getValue()).toBe(committed.replace("| 丙 | 丁 |", "|  |  |\n| 丙 | 丁 |"));
    const fresh = await vi.waitFor(() => {
      const cellInput = cell(view, 2, 1);
      expect(document.activeElement).toBe(cellInput);
      expect(cellInput.value).toBe("");
      return cellInput;
    });
    press(fresh, "z", { ctrlKey: true });
    expect(adapter.getValue()).toBe(committed);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("前一张同内容表有草稿时，首次点击只向第二张表插行", async () => {
    const table = source.slice(source.indexOf("| 名称"));
    const original = `${table}\n\n${table}`;
    const { adapter, view } = await open(original);
    const tables = () => view.dom.querySelectorAll(".cm-table-widget");
    await vi.waitFor(() => expect(tables().length).toBe(2));
    const draft = tables()[0]!.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="1"]')!;
    const add = tables()[1]!.querySelector<HTMLButtonElement>(
      '[data-table-row="2"] [data-table-insert="add-row-before"]',
    )!;
    draft.focus();
    input(draft, "长度改变的草稿 甲|乙");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    add.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    add.click();

    const committed = table.replace("原有备注", "长度改变的草稿 甲\\|乙");
    expect(adapter.getValue()).toBe(
      `${committed}\n\n${table.replace("| 丙 | 丁 |", "|  |  |\n| 丙 | 丁 |")}`,
    );
    const inserted = await vi.waitFor(() => {
      const active = tables()[1]!.querySelector<HTMLTextAreaElement>(
        '[data-row="2"][data-col="0"]',
      )!;
      expect(active.value).toBe("");
      expect(document.activeElement).toBe(active);
      return active;
    });
    expect(press(inserted, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(`${committed}\n\n${table}`);
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it("另一张表有中文组字时，跨表加号留住输入会话", async () => {
    const table = source.slice(source.indexOf("| 名称"));
    const original = `${table}\n\n${table}`;
    const { adapter, view } = await open(original);
    const [first, second] = await vi.waitFor(() => {
      const widgets = view.dom.querySelectorAll(".cm-table-widget");
      expect(widgets.length).toBe(2);
      return widgets;
    });
    const active = first!.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]')!;
    const add = second!.querySelector<HTMLButtonElement>(
      '[data-table-insert="add-column-before"]',
    )!;
    active.focus();
    active.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input(active, "正在输入");
    add.click();
    expect(adapter.getValue()).toBe(original);
    expect(document.activeElement).toBe(active);
    expect(active.value).toBe("正在输入");
    active.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });

  it("旧按钮尚未重绘时，防止相同内容的后续表格占用旧位置后被修改", async () => {
    const duplicate = "| 同名 |\n| --- |\n| 原值 |";
    const padding = "x".repeat(duplicate.length + 2);
    const original = `| 唯一 |\n| --- |\n| ${padding}当前 |\n\n${duplicate}\n\n${duplicate}`;
    const { adapter, view } = await open(original);
    const buttons = () =>
      view.dom.querySelectorAll<HTMLButtonElement>('[data-table-insert="add-row-before"]');
    const stale = await vi.waitFor(() => {
      expect(buttons().length).toBe(3);
      return buttons()[1]!;
    });
    const widget = stale.closest(".cm-table-widget")!;
    const oldStart = view.posAtDOM(widget);
    const from = original.indexOf(padding);
    view.dispatch({ changes: { from, to: from + padding.length } });
    const shortened = original.replace(padding, "");
    expect(stale.isConnected).toBe(true);
    expect(view.posAtDOM(widget)).toBe(oldStart - padding.length);
    expect(shortened.slice(oldStart)).toBe(duplicate);
    stale.click();
    expect(adapter.getValue()).toBe(shortened);

    const current = await vi.waitFor(() => {
      const button = buttons()[1]!;
      expect(button).not.toBe(stale);
      return button;
    });
    current.click();
    expect(adapter.getValue()).toBe(
      shortened.replace(duplicate, duplicate.replace("| 原值 |", "|  |\n| 原值 |")),
    );
  });

  it("表头加号可在第一列左侧和仅有表头时插入，右键保护表头上方", async () => {
    const initial = "| 标题 |\n| ---: |";
    const { adapter, view } = await open(initial);
    const header = cell(view, 0, 0);
    const above = tableContextActions(header).find(({ id }) => id === "add-row-before")!;
    expect(above.disabled).toBe(true);
    above.run();
    expect(adapter.getValue()).toBe(initial);

    const left = view.dom.querySelector<HTMLButtonElement>(
      '[data-table-insert="add-column-before"]',
    )!;
    left.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 0, 0)));
    expect(adapter.getValue()).toBe("|  | 标题 |\n| --- | ---: |");
    const firstRow = view.dom.querySelector<HTMLButtonElement>('[data-table-insert="add-row"]')!;
    expect(firstRow.getAttribute("aria-label")).toBe("在表头下方插入行");
    firstRow.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 1, 0)));
    expect(adapter.getValue()).toBe("|  | 标题 |\n| --- | ---: |\n|  |  |");
  });

  it("边缘控件拒绝只读、组字和过期表格", async () => {
    const selector = '[data-table-row="2"] [data-table-insert="add-row-before"]';
    const locked = await open(source, true);
    const disabled = locked.view.dom.querySelector<HTMLButtonElement>(selector)!;
    expect(disabled.disabled).toBe(true);
    disabled.click();
    expect(locked.adapter.getValue()).toBe(source);

    const { adapter, view } = await open();
    const add = view.dom.querySelector<HTMLButtonElement>(selector)!;
    const draft = cell(view, 1, 1);
    draft.focus();
    draft.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    add.click();
    expect(adapter.getValue()).toBe(source);
    draft.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    const updated = source.replace("丙", "外部替换");
    adapter.setValue(updated);
    add.click();
    expect(adapter.getValue()).toBe(updated);
  });

  it("末格 Tab 保留草稿和表格原样，撤销只移除新行", async () => {
    const original = "开头\n\n名称|备注\n---|---\n甲 | 原稿  \n\n末尾";
    const withDraft = original.replace("原稿", "草稿\\|内容");
    const { adapter, view } = await open(original);
    const last = cell(view, 1, 1);
    last.focus();
    input(last, "草稿|内容");
    press(last, "Tab");
    expect(adapter.getValue()).toBe(withDraft.replace("\n\n末尾", "\n|  |  |\n\n末尾"));
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 0)));
    adapter.undo();
    expect(adapter.getValue()).toBe(withDraft);

    const onlyRow = cell(view, 1, 1);
    onlyRow.focus();
    press(onlyRow, "Backspace", { ctrlKey: true, shiftKey: true });
    expect(adapter.getValue()).toBe("开头\n\n名称|备注\n---|---\n\n末尾");
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 0, 1)));
  });

  it("跨页新增末行后在新格按 Ctrl+Z 仍可连续撤销草稿", async () => {
    const rows = Array.from({ length: 100 }, (_, index) => `行${index + 1}| 原稿  `);
    const original = ["前文", "", "名称|备注", ":---|---:", ...rows, "", "后文"].join("\r\n");
    const draft = original.replace("行100| 原稿", "行100| 已输入的草稿");
    const { adapter, view } = await open(original);
    const last = cell(view, 100, 1);
    last.focus();
    input(last, "已输入的草稿");
    last.setSelectionRange(1, 4, "backward");
    press(last, "Tab");
    const added = await vi.waitFor(() => {
      const target = cell(view, 101, 0);
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
      return target;
    });
    expect(adapter.getSourceValue()).toBe(draft.replace("\r\n\r\n后文", "\r\n|  |  |\r\n\r\n后文"));

    expect(press(added, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getSourceValue()).toBe(draft);
    const remaining = await vi.waitFor(() => {
      const active = document.activeElement as HTMLTextAreaElement;
      expect([active.tagName, active.dataset.row, active.dataset.col]).toEqual([
        "TEXTAREA",
        "100",
        "1",
      ]);
      expect([active.selectionStart, active.selectionEnd, active.selectionDirection]).toEqual([
        1,
        4,
        "backward",
      ]);
      return active;
    });
    expect(press(remaining, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getSourceValue()).toBe(original);
  });

  it("第 101 行长单元格仅改中段时保留两侧原始换行标记、复制选区与撤销", async () => {
    const prefix = "重复旧稿".repeat(80);
    const raw = `${prefix}<BR />旧稿<br/>右\\|边`;
    const rows = Array.from({ length: 100 }, (_, index) => `行${index + 1}| 原稿  `);
    const original = [
      "前文",
      "",
      "名称|备注",
      ":---|---:",
      ...rows,
      `末行| ${raw}  `,
      "",
      "后文",
    ].join("\r\n");
    const { adapter, view } = await open(original);
    const next = [...view.dom.querySelectorAll("button")].find(
      (button) => button.textContent === "下一页",
    )!;
    next.click();
    const target = cell(view, 101, 1);
    target.focus();
    const from = target.value.lastIndexOf("旧稿");
    target.setRangeText("新稿", from, from + 2, "end");
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.setSelectionRange(from, target.value.length, "backward");
    adapter.setRenderMode("source");
    adapter.focus();
    expect(adapter.getSourceValue()).toBe(original.replace("旧稿<br/>", "新稿<br/>"));
    const selection = view.state.selection.main;
    expect(view.state.sliceDoc(selection.from, selection.to)).toBe("新稿<br/>右\\|边");
    expect(selection.anchor).toBe(selection.to);

    adapter.setRenderMode("inline");
    adapter.focus();
    const restored = await vi.waitFor(() => {
      const visible = cell(view, 101, 1);
      expect(visible).not.toBeNull();
      expect(document.activeElement).toBe(visible);
      return visible;
    });
    expect(restored.value.slice(restored.selectionStart, restored.selectionEnd)).toBe(
      "新稿\n右|边",
    );
    expect(restored.selectionDirection).toBe("backward");
    const writeMarkdown = markdownClipboard();
    press(restored, "c", { ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(writeMarkdown).toHaveBeenLastCalledWith("新稿<br>右|边"));
    tableContextActions(restored)
      .find(({ id }) => id === "copy-table-markdown")!
      .run();
    const tableSource = original.replace("旧稿<br/>", "新稿<br/>").split("\r\n\r\n")[1]!;
    expect(writeMarkdown).toHaveBeenLastCalledWith(tableSource.replaceAll("\r\n", "\n"));
    expect(press(restored, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getSourceValue()).toBe(original);
  });

  it("同一份草稿两端分别输入、在相邻换行间插入时保留每个旧标记", async () => {
    const original = "名称|备注\r\n---|---\r\n甲|旧一<Br  />中间<BR /><br/>旧二";
    const { adapter, view } = await open(original);
    const target = cell(view, 1, 1);
    target.focus();
    function replace(from: number, to: number, text: string) {
      target.setRangeText(text, from, to, "end");
      target.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }),
      );
    }
    replace(0, 1, "新");
    replace(target.value.lastIndexOf("旧二"), target.value.length, "新二");
    const between = target.value.indexOf("\n\n") + 1;
    replace(between, between, "\n");
    const saved = original
      .replace("旧一", "新一")
      .replace("旧二", "新二")
      .replace("<BR /><br/>", "<BR /><br><br/>");
    const write = markdownClipboard();
    tableContextActions(target)
      .find(({ id }) => id === "copy-table-markdown")!
      .run();
    expect(write).toHaveBeenLastCalledWith(saved.replaceAll("\r\n", "\n"));
    expect(adapter.getSourceValue()).toBe(original);
    expect(flushActiveTableEdit(view)).toBe(true);
    expect(adapter.getSourceValue()).toBe(saved);
    adapter.undo();
    expect(adapter.getSourceValue()).toBe(original);
  });

  it.each([1, 2, 3, 4])(
    "紧凑行编辑后以反斜杠结尾时保留三列和原标记（原有 %i 个）",
    async (count) => {
      const prefix = "首|中|尾\n---|---|---\n左|旧<BR />x";
      const original = prefix + "\\".repeat(count) + "qZ|右";
      const nativeSlashes = "\\".repeat(Math.ceil(count / 2));
      const value = "旧\nx" + nativeSlashes;
      const { adapter, view } = await open(original);
      const target = cell(view, 1, 1);
      target.focus();
      expect(target.value).toBe(value + "qZ");
      input(target, value);
      expect(flushActiveTableEdit(view)).toBe(true);
      expect(adapter.getSourceValue()).toBe(prefix + nativeSlashes.repeat(2) + "|右");
      await vi.waitFor(() => {
        const row = view.dom.querySelectorAll<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
        expect(Array.from(row, (input) => input.value)).toEqual(["左", value, "右"]);
      });
      adapter.undo();
      expect(adapter.getSourceValue()).toBe(original);
    },
  );

  it("Ctrl+Tab 冒泡且不新增末行；普通 Tab 可跨第 100/101 行双向移动", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => `| 行${index + 1} | 值 |`);
    const text = ["| 名称 | 备注 |", "| --- | --- |", ...rows].join("\n");
    const { adapter, view } = await open(text);
    const lastOnPage = cell(view, 100, 1);
    lastOnPage.focus();
    input(lastOnPage, "跨页前新增内容");
    press(lastOnPage, "Tab");
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 0)));
    expect(adapter.getValue()).toContain("| 行100 | 跨页前新增内容 |");
    const last = cell(view, 101, 1);
    last.focus();
    const windowKey = vi.fn();
    window.addEventListener("keydown", windowKey, { once: true });
    const ctrlTab = press(last, "Tab", { ctrlKey: true });
    expect(windowKey).toHaveBeenCalledWith(ctrlTab);
    expect(ctrlTab.defaultPrevented).toBe(false);
    expect(adapter.getValue().split("\n")).toHaveLength(103);

    cell(view, 101, 0).focus();
    press(cell(view, 101, 0), "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(cell(view, 100, 1));
  });
});

describe("跨页表格选区", () => {
  const extend = { altKey: true, shiftKey: true };
  const paged = [
    "前文",
    "",
    "| 名称 | 数量 | 小计 | 备注 |",
    "| :--- | :---: | ---: | --- |",
    ...Array.from(
      { length: 103 },
      (_, index) => `| 行${index + 1} | 数${index + 1} | 金${index + 1} | 备注${index + 1} |`,
    ),
    "",
    "# 跳转目标",
    "",
    "后文",
  ].join("\n");

  async function secondPageCell(view: EditorView) {
    const last = cell(view, 100, 3);
    last.focus();
    press(last, "Tab");
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 0)));
    return cell(view, 101, 0);
  }

  it("跨页矩形可粘贴字面单值，保留焦点、选区、旁列和一次撤销", async () => {
    const { adapter, view } = await open(paged);
    const anchor = cell(view, 100, 1);
    anchor.focus();
    expect(pasteCell(anchor, "普通文本")).toBe(false);
    press(anchor, "ArrowDown", extend);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 1)));
    const active = cell(view, 101, 1);
    press(active, "ArrowRight", extend);

    const plain = "**值**|测试";
    press(active, "v", { ctrlKey: true });
    expect(pasteCell(active, plain)).toBe(true);
    const escaped = String.raw`\*\*值\*\*\|测试`;
    expect(adapter.getValue()).toBe(
      paged
        .replace("数100 | 金100", `${escaped} | ${escaped}`)
        .replace("数101 | 金101", `${escaped} | ${escaped}`),
    );
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(cell(view, 101, 1));
      expect(cell(view, 101, 1).value).toBe(String.raw`\*\*值\*\*|测试`);
      expect(view.dom.querySelector(".cm-table-selection-status")?.textContent).toBe(
        "已选 2 行 × 2 列",
      );
    });
    expect(copy(cell(view, 101, 1)).setData).toHaveBeenCalledWith(
      "text/plain",
      `${plain}\t${plain}\n${plain}\t${plain}`,
    );
    const plainTarget = cell(view, 101, 1);
    plainTarget.setSelectionRange(0, plainTarget.value.length);
    press(plainTarget, "V", { ctrlKey: true, shiftKey: true });
    const filled = adapter.getValue();
    expect(pasteCell(plainTarget, "另一个值")).toBe(true);
    expect(adapter.getValue()).toBe(
      filled.replace(`| 行101 | ${escaped} |`, "| 行101 | 另一个值 |"),
    );
    adapter.undo();
    expect(adapter.getValue()).toBe(filled);
    adapter.undo();
    expect(adapter.getValue()).toBe(paged);
  });

  it("富文本单元格填充保留换行和粗体，撤销填充后原草稿仍在", async () => {
    const { adapter, view } = await open(alignedSource);
    const active = cell(view, 1, 1);
    active.focus();
    input(active, "草稿");
    press(active, "ArrowRight", extend);
    expect(adapter.getValue()).toBe(alignedSource);
    const html = "<table><tr><td><strong>甲</strong><br>乙</td></tr></table>";
    expect(pasteCell(active, "", html)).toBe(true);
    const committed = alignedSource.replace("甲 | 1 | 10", "甲 | 草稿 | 10");
    expect(adapter.getValue()).toBe(committed.replace("草稿 | 10", "**甲**<br>乙 | **甲**<br>乙"));
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(cell(view, 1, 1));
      expect(cell(view, 1, 2).value).toBe("**甲**\n乙");
      expect(view.dom.querySelector(".cm-table-selection-status")?.textContent).toBe(
        "已选 1 行 × 2 列",
      );
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(committed);
  });

  it("整理表格源码保留跨页矩形和焦点，一次撤销还原原始布局", async () => {
    const { adapter, view } = await open(paged);
    const anchor = cell(view, 100, 1);
    anchor.focus();
    press(anchor, "ArrowDown", extend);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 1)));
    const active = cell(view, 101, 1);
    press(active, "ArrowRight", extend);
    const selection = "数100\t金100\n数101\t金101";
    expect(copy(active).setData).toHaveBeenCalledWith("text/plain", selection);
    const tidy = tableContextActions(active).find(({ id }) => id === "tidy-table-source");
    expect(tidy?.label).toBe("整理表格源码");
    tidy?.run();
    expect(adapter.getValue()).not.toBe(paged);
    expect(adapter.getValue().endsWith("\n\n# 跳转目标\n\n后文")).toBe(true);
    await vi.waitFor(() => {
      expect(active.isConnected).toBe(false);
      expect(document.activeElement).toBe(cell(view, 101, 1));
    });
    expect(copy(cell(view, 101, 1)).setData).toHaveBeenCalledWith("text/plain", selection);
    adapter.undo();
    expect(adapter.getValue()).toBe(paged);
  });

  it("整理先独立提交第二页草稿，拒绝失效菜单和只读表格", async () => {
    const { adapter, view } = await open(paged);
    const target = await secondPageCell(view);
    input(target, "草稿|上\n下行");
    target.setSelectionRange(1, 5, "backward");
    const tidy = tableContextActions(target).find(({ id }) => id === "tidy-table-source")!;
    tidy.run();
    const committed = paged.replace("行101 |", "草稿\\|上<br>下行 |");
    expect(adapter.getValue()).not.toBe(committed);
    expect(adapter.getValue()).toContain("草稿\\|上<br>下行");
    await vi.waitFor(() => {
      const focus = cell(view, 101, 0);
      expect(document.activeElement).toBe(focus);
      expect(focus.selectionStart).toBe(1);
      expect(focus.selectionEnd).toBe(5);
      expect(focus.selectionDirection).toBe("backward");
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(committed);
    tidy.run();
    expect(adapter.getValue()).toBe(committed);

    adapter.setReadOnly(true);
    const locked = cell(view, 101, 0);
    const disabled = tableContextActions(locked).find(({ id }) => id === "tidy-table-source")!;
    expect(disabled.disabled).toBe(true);
    disabled.run();
    expect(adapter.getValue()).toBe(committed);
  });

  it("整表快捷键保留第二页草稿，且只选中当前表格源码", async () => {
    const { adapter, view } = await open(paged);
    const target = await secondPageCell(view);
    input(target, "草稿|上\n下行");
    const shortcut = { ctrlKey: true, altKey: true };
    expect(press(target, "p", { ...shortcut, modifierAltGraph: true }).defaultPrevented).toBe(
      false,
    );
    expect(press(target, "p", { ...shortcut, isComposing: true }).defaultPrevented).toBe(false);
    expect(press(target, "p", { ...shortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(paged);

    expect(press(target, "p", shortcut).defaultPrevented).toBe(true);
    const committed = paged.replace("行101 |", "草稿\\|上<br>下行 |");
    expect(adapter.getValue()).toBe(committed);
    expect(adapter.getSelection()).toEqual({
      from: committed.indexOf("| 名称"),
      to: committed.indexOf("\n\n# 跳转目标"),
    });
    expect(view.root.activeElement).toBe(view.contentDOM);
  });

  it("菜单删除整表只删除当前块，一次撤销找回已经提交的第二页草稿", async () => {
    const { adapter, view } = await open(paged);
    const target = await secondPageCell(view);
    input(target, "草稿|上\n下行");
    const remove = tableContextActions(target).find(({ id }) => id === "delete-table-block");
    expect(remove?.label).toBe("删除整张表格");
    expect(remove?.disabled).toBe(false);
    expect(adapter.getValue()).toBe(paged);

    // The menu steals focus and may rebuild the table before the action runs.
    document.body.appendChild(document.createElement("button")).focus();
    const committed = paged.replace("行101 |", "草稿\\|上<br>下行 |");
    expect(adapter.getValue()).toBe(committed);
    await vi.waitFor(() => expect(target.isConnected).toBe(false));
    adapter.focus();
    remove?.run();
    expect(adapter.getValue()).toBe("前文\n\n# 跳转目标\n\n后文");
    expect(view.root.activeElement).toBe(view.contentDOM);
    adapter.undo();
    expect(adapter.getValue()).toBe(committed);
  });

  it("第二页整表删除快捷键保留草稿，移除表格后长按不删除正文", async () => {
    const { adapter, view } = await open(paged);
    const target = await secondPageCell(view);
    const shortcut = { ctrlKey: true, altKey: true, shiftKey: true };
    input(target, "草稿|上\n下行");
    expect(press(target, "p", shortcut).defaultPrevented).toBe(true);
    const remainder = "前文\n\n# 跳转目标\n\n后文";
    expect(adapter.getValue()).toBe(remainder);
    expect(view.root.activeElement).toBe(view.contentDOM);
    expect(press(view.contentDOM, "p", { ...shortcut, repeat: true }).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(remainder);
    adapter.undo();
    expect(adapter.getValue()).toBe(paged.replace("行101 |", "草稿\\|上<br>下行 |"));
  });

  it("只读允许选择整张表，禁止删除与执行失效菜单", async () => {
    const { adapter, view } = await open(source, true);
    const target = cell(view, 1, 0);
    target.focus();
    const commands = tableContextActions(target);
    const select = commands.find(({ id }) => id === "select-table-block");
    const remove = commands.find(({ id }) => id === "delete-table-block");
    expect(select?.label).toBe("选择整张表格");
    expect(select?.disabled).toBe(false);
    expect(remove?.disabled).toBe(true);
    remove?.run();
    expect(adapter.getValue()).toBe(source);
    select?.run();
    expect(adapter.getSelection()).toEqual({ from: source.indexOf("| 名称"), to: source.length });
    adapter.setReadOnly(false);
    adapter.setValue(source.replace("丙", "外部变化"));
    remove?.run();
    expect(adapter.getValue()).toContain("| 外部变化 | 丁 |");
  });

  it("复制跨页矩形或整张表的 HTML 代码，允许自己的草稿提交并拒绝旧快照", async () => {
    const write = markdownClipboard();
    const { adapter, view } = await open(paged);
    const anchor = cell(view, 100, 1);
    anchor.focus();
    press(anchor, "ArrowDown", extend);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 1)));
    const active = cell(view, 101, 1);
    press(active, "ArrowRight", extend);
    tableContextActions(active)
      .find(({ id }) => id === "copy-html-code")
      ?.run();
    const html = document.createElement("template");
    html.innerHTML = write.mock.calls.at(-1)?.[0] ?? "";
    expect(html.content.querySelector("thead")).toBeNull();
    expect([...html.content.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
      "数100",
      "金100",
      "数101",
      "金101",
    ]);
    expect(clipboardAlignments(html.innerHTML)).toEqual([
      ["center", "right"],
      ["center", "right"],
    ]);

    press(active, "Escape");
    input(active, "**草稿**\n下行");
    const whole = tableContextActions(active).find(({ id }) => id === "copy-table-html-code");
    expect(whole?.label).toBe("复制整张表格为 HTML 代码");
    whole?.run();
    const captured = write.mock.calls.at(-1)?.[0] ?? "";
    html.innerHTML = captured;
    expect(html.content.querySelectorAll("thead th")).toHaveLength(4);
    expect(html.content.querySelectorAll("tbody tr")).toHaveLength(103);
    expect(html.content.querySelector("tbody tr:nth-child(1) td")?.textContent).toBe("行1");
    expect(html.content.querySelector("tbody tr:nth-child(101) td:nth-child(2)")?.innerHTML).toBe(
      "<strong>草稿</strong><br>下行",
    );
    expect(adapter.getValue()).toBe(paged);

    expect(flushActiveTableEdit(view, false)).toBe(true);
    whole?.run();
    expect(write).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenLastCalledWith(captured);
    adapter.setValue(adapter.getValue().replace("备注1 |", "外部修改 |"));
    whole?.run();
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("跨第 100/101 行扩展、返回和收缩，为同一个逻辑选区提交草稿并保留焦点", async () => {
    const write = markdownClipboard();
    const { adapter, view } = await open(paged);
    const anchor = cell(view, 100, 1);
    anchor.focus();
    input(anchor, "**草稿|上**\n第二行");
    expect(press(anchor, "ArrowDown", extend).defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      const target = cell(view, 101, 1);
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
      expect(anchor.isConnected).toBe(false);
    });
    expect(adapter.getValue()).toBe(
      paged.replace("| 行100 | 数100 |", "| 行100 | **草稿\\|上**<br>第二行 |"),
    );

    const active = cell(view, 101, 1);
    press(active, "ArrowRight", extend);
    expect(document.activeElement).toBe(active);
    const head = cell(view, 101, 2);
    const painted = head.closest("td")?.dataset.tableRegion?.split(" ");
    expect(painted).toContain("bottom");
    expect(painted).not.toContain("top");
    const expectedTsv = '"草稿|上\n第二行"\t金100\n数101\t金101';
    expect(copy(active).setData).toHaveBeenCalledWith("text/plain", expectedTsv);
    copyMarkdown(active);
    expect(write).toHaveBeenLastCalledWith(
      "| 数量 | 小计 |\n| :---: | ---: |\n| **草稿\\|上**<br>第二行 | 金100 |\n| 数101 | 金101 |",
    );

    const origin = adapter.captureNavigationPosition();
    expect(origin?.tableCell?.gridSelection?.kind).toBe("cells");
    expect(adapter.prepareHeadingNavigation()?.jump(adapter.getValue().indexOf("# 跳转目标"))).toBe(
      true,
    );
    expect(adapter.restoreNavigationPosition(origin!)).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 101, 1)));
    expect(copy(cell(view, 101, 1)).setData).toHaveBeenCalledWith("text/plain", expectedTsv);

    press(cell(view, 101, 1), "ArrowUp", extend);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 100, 2)));
    expect(copy(cell(view, 100, 2)).setData).toHaveBeenCalledWith(
      "text/plain",
      '"草稿|上\n第二行"\t金100',
    );
    const previousPage = cell(view, 100, 2);
    press(previousPage, "ArrowUp", extend);
    expect(document.activeElement).toBe(previousPage);
    expect(copy(previousPage).setData).toHaveBeenCalledWith(
      "text/plain",
      '数99\t金99\n"草稿|上\n第二行"\t金100',
    );
  });

  it("先换页再 Shift 点击保留原始锚点，剪切与清空跨页单元格可分别撤销", async () => {
    const { adapter, view } = await open(paged);
    const pager = (label: string) =>
      [...view.dom.querySelectorAll("button")].find((button) => button.textContent === label)!;
    async function selectAfterPaging() {
      if (!cell(view, 100, 1)) {
        pager("上一页").click();
        await vi.waitFor(() => expect(cell(view, 100, 1)).not.toBeNull());
      }
      const anchor = cell(view, 100, 1);
      anchor.focus();
      expect(document.activeElement).toBe(anchor);
      pager("下一页").click();
      await vi.waitFor(() => {
        const next = cell(view, 101, 1);
        expect(next).not.toBeNull();
        expect(document.activeElement).toBe(next);
      });
      const pointer = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        shiftKey: true,
      });
      cell(view, 102, 2).dispatchEvent(pointer);
      expect(pointer.defaultPrevented).toBe(true);
      const focused = tableCellAt(document.activeElement);
      expect(focused).not.toBeNull();
      return focused!;
    }

    const focused = await selectAfterPaging();
    const expectedTsv = "数100\t金100\n数101\t金101\n数102\t金102";
    const copied = copy(focused);
    expect(copied.setData).toHaveBeenCalledWith("text/plain", expectedTsv);
    const rendered = document.createElement("template");
    const html = copied.setData.mock.calls.find(([type]) => type === "text/html")?.[1];
    expect(html).toBeDefined();
    rendered.innerHTML = html!;
    expect([...rendered.content.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
      "数100",
      "金100",
      "数101",
      "金101",
      "数102",
      "金102",
    ]);
    expect(clipboardAlignments(html!)).toEqual([
      ["center", "right"],
      ["center", "right"],
      ["center", "right"],
    ]);

    const rejected = new Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(rejected, "clipboardData", {
      value: {
        setData(format: string) {
          if (format === "text/html") throw new Error("rich clipboard rejected");
        },
      },
    });
    focused.dispatchEvent(rejected);
    expect(rejected.defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(paged);

    const beforeCut = focused.value;
    expect(copy(focused, "cut").setData).toHaveBeenCalledWith("text/plain", expectedTsv);
    const cleared = paged.replace(/\| 数(10[0-2]) \| 金\1 \|/g, "|  |  |");
    expect(adapter.getValue()).toBe(cleared);
    const cutPoint = { row: Number(focused.dataset.row), column: Number(focused.dataset.col) };
    await vi.waitFor(() => {
      const afterCut = cell(view, cutPoint.row, cutPoint.column);
      expect(document.activeElement).toBe(afterCut);
      expect(afterCut.value).toBe("");
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(paged);
    await vi.waitFor(() => expect(cell(view, cutPoint.row, cutPoint.column).value).toBe(beforeCut));

    expect(press(await selectAfterPaging(), "Delete").defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe(cleared);
    adapter.undo();
    expect(adapter.getValue()).toBe(paged);
  });
});

describe("插入表格尺寸", () => {
  function dialog() {
    return document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")!;
  }

  function submit(element: HTMLDialogElement) {
    element.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  }

  it("在单元格内按 Ctrl+T 调整当前表格，并保留尚未提交的输入", async () => {
    const { adapter, view } = await open();
    const target = cell(view, 2, 1);
    target.focus();
    input(target, "待保存的输入");

    expect(press(target, "t", { ctrlKey: true }).defaultPrevented).toBe(true);
    const popup = dialog();
    expect(popup.getAttribute("aria-label")).toBe("调整表格尺寸");
    const drafted = source.replace("| 丙 | 丁 |", "| 丙 | 待保存的输入 |");
    expect(adapter.getValue()).toBe(drafted);
    const [columns, rows] = popup.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect([columns?.value, rows?.value]).toEqual(["2", "2"]);
    columns!.value = "3";
    rows!.value = "3";
    submit(popup);
    await vi.waitFor(() => expect(document.activeElement).toBe(cell(view, 2, 1)));
    expect(adapter.getValue()).toContain("| 丙 | 待保存的输入 |  |\n|  |  |  |");

    adapter.undo();
    expect(adapter.getValue()).toBe(drafted);
  });

  it.each([
    { entry: "Ctrl+T", rows: 100, cols: 2 },
    { entry: "工具栏同时裁行列", rows: 100, cols: 1 },
    { entry: "逐行删除对照", rows: 102, cols: 2 },
  ])("跨页缩表的撤销、重做与原反向选区续写（$entry）", async ({ entry, rows, cols }) => {
    function markdown(height: number, width: number) {
      const body = Array.from({ length: height }, (_, i) =>
        width === 1 ? `| 行${i + 1} |` : `| 行${i + 1} | 正文${i + 1}旧文 |`,
      );
      return [
        "前文  ",
        "",
        width === 1 ? "| 行 |" : "| 行 | 备注 |",
        width === 1 ? "| :--- |" : "| :--- | ---: |",
        ...body,
        "",
        "后文  ",
        "",
      ].join("\r\n");
    }
    const source = markdown(103, 2);
    const drafted = source.replace("正文103旧文", "正文103旧文草稿");
    const smaller = markdown(rows, cols);
    const { adapter, view } = await open(source);
    const next = [...view.dom.querySelectorAll("button")].find((b) => b.textContent === "下一页")!;
    next.click();
    const last = cell(view, 103, 1);
    last.focus();
    input(last, "正文103旧文草稿");
    last.setSelectionRange(1, 4, "backward");
    expect(last.value.slice(last.selectionStart, last.selectionEnd)).toBe("文10");

    // Wait for the rebuilt table itself to receive focus, even when the implementation
    // restores the wrong row. Continue typing into that actual cell to check the bytes.
    function focusedAfter(previous: HTMLTextAreaElement) {
      return vi.waitFor(() => {
        const active = document.activeElement;
        if (
          !(active instanceof HTMLTextAreaElement) ||
          !view.dom.contains(active) ||
          active === previous
        )
          throw new Error("表格尚未恢复到替换后的活动单元格");
        return active;
      });
    }
    function point(active: HTMLTextAreaElement) {
      return [Number(active.dataset.row), Number(active.dataset.col)];
    }
    async function restoreOrigin(previous: HTMLTextAreaElement) {
      expect(press(previous, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(adapter.getSourceValue()).toBe(drafted);
      const active = await focusedAfter(previous);
      expect
        .soft([
          ...point(active),
          active.selectionStart,
          active.selectionEnd,
          active.selectionDirection,
        ])
        .toEqual([103, 1, 1, 4, "backward"]);
      return active;
    }

    if (entry === "逐行删除对照") {
      press(last, "Backspace", { ctrlKey: true, shiftKey: true });
    } else {
      if (entry === "Ctrl+T")
        expect(press(last, "t", { ctrlKey: true }).defaultPrevented).toBe(true);
      else expect(adapter.insertTableFromToolbar()).toBe(true);
      expect(adapter.getSourceValue()).toBe(drafted);
      const popup = dialog();
      const [width, height] = popup.querySelectorAll<HTMLInputElement>('input[type="number"]');
      expect([width!.value, height!.value]).toEqual(["2", "103"]);
      width!.value = String(cols);
      height!.value = String(rows);
      height!.dispatchEvent(new Event("input"));
      const confirm = popup.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(confirm.required).toBe(true);
      confirm.checked = true;
      submit(popup);
    }
    expect(adapter.getSourceValue()).toBe(smaller);
    const boundary = await focusedAfter(last);
    expect(point(boundary)).toEqual([rows, cols - 1]);
    const firstUndo = await restoreOrigin(boundary);
    expect(press(firstUndo, "y", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getSourceValue()).toBe(smaller);
    const redo = await focusedAfter(firstUndo);
    expect(point(redo)).toEqual([rows, cols - 1]);
    const secondUndo = await restoreOrigin(redo);
    secondUndo.setRangeText("续", secondUndo.selectionStart, secondUndo.selectionEnd, "end");
    secondUndo.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: "续", inputType: "insertText" }),
    );
    expect(press(secondUndo, "Enter").defaultPrevented).toBe(true);
    expect.soft(adapter.getSourceValue()).toBe(source.replace("正文103旧文", "正续3旧文草稿"));
    const edited = await focusedAfter(secondUndo);
    expect(press(edited, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.getSourceValue()).toBe(drafted);
  });

  it("只读、组字及其他修饰键不会打开单元格尺寸对话框", async () => {
    const { adapter, view } = await open();
    const target = cell(view, 1, 0);
    target.focus();
    press(target, "t", { ctrlKey: true, isComposing: true });
    press(target, "t", { ctrlKey: true, altKey: true });
    press(target, "t", { ctrlKey: true, shiftKey: true });
    expect(document.querySelector(".qn-table-insert[open]")).toBeNull();
    adapter.setReadOnly(true);
    press(cell(view, 1, 0), "t", { ctrlKey: true });
    expect(document.querySelector(".qn-table-insert[open]")).toBeNull();
    expect(adapter.getValue()).toBe(source);
  });

  it("取消调整时回到重绘后的同一个单元格与选区", async () => {
    const { adapter, view } = await open();
    const original = cell(view, 1, 1);
    original.focus();
    input(original, "保留编辑和选区");
    original.setSelectionRange(1, 4, "backward");
    press(original, "t", { ctrlKey: true });
    dialog().close();

    await vi.waitFor(() => {
      const replacement = cell(view, 1, 1);
      expect(replacement).not.toBe(original);
      expect(document.activeElement).toBe(replacement);
    });
    const returned = cell(view, 1, 1);
    expect([returned.selectionStart, returned.selectionEnd, returned.selectionDirection]).toEqual([
      1,
      4,
      "backward",
    ]);
    expect(adapter.getValue()).toBe(source.replace("原有备注", "保留编辑和选区"));
  });

  it.each(["指针", "键盘"])(
    "%s工具栏调整当前单元格所在表格，并恢复原草稿与选区",
    async (origin) => {
      const { adapter, view } = await open();
      const original = cell(view, 2, 1);
      original.focus();
      input(original, "  保留未提交草稿");
      original.setSelectionRange(4, 7, "backward");
      if (origin === "键盘") {
        const tool = document.body.appendChild(document.createElement("button"));
        tool.addEventListener("focus", (event) =>
          adapter.rememberToolbarOrigin(event.relatedTarget),
        );
        tool.focus();
      }
      expect(adapter.insertTableFromToolbar()).toBe(true);
      const popup = dialog();
      expect(popup.getAttribute("aria-label")).toBe("调整表格尺寸");
      expect(
        [...popup.querySelectorAll<HTMLInputElement>('input[type="number"]')].map((e) => e.value),
      ).toEqual(["2", "2"]);
      popup.close();
      await vi.waitFor(() => {
        const returned = cell(view, 2, 1);
        expect(returned).not.toBe(original);
        expect(document.activeElement).toBe(returned);
        expect([
          returned.selectionStart,
          returned.selectionEnd,
          returned.selectionDirection,
        ]).toEqual([2, 5, "backward"]);
        expect(returned.value.slice(returned.selectionStart, returned.selectionEnd)).toBe("未提交");
      });
      expect(adapter.getValue()).toBe(source.replace("| 丙 | 丁 |", "| 丙 |   保留未提交草稿 |"));
    },
  );

  it("工具栏仅在当前编辑位置操作，旧表格目标失效时不会退回正文插入", async () => {
    const { adapter, view } = await open();
    const tool = document.body.appendChild(document.createElement("button"));
    tool.addEventListener("focus", (event) => adapter.rememberToolbarOrigin(event.relatedTarget));
    cell(view, 2, 1).focus();
    tool.focus();
    const updated = source.replace("正文", "外部变更");
    adapter.setValue(updated);
    expect(adapter.insertTableFromToolbar()).toBe(false);
    expect(dialog()).toBeNull();
    expect(adapter.getValue()).toBe(updated);

    adapter.setRenderMode("source");
    adapter.setSelection(0);
    expect(adapter.insertTableFromToolbar()).toBe(true);
    expect(dialog().getAttribute("aria-label")).toBe("插入表格");
    dialog().close();
    expect(adapter.getValue()).toBe(updated);
  });

  it("调整表格尺寸保留原单元格和对齐，缩小到有内容的边界需确认并可撤销", async () => {
    const { adapter, view } = await open(source.replace("| --- | --- |", "| :--- | ---: |"));
    const original = adapter.getValue();
    const resize = () => view.dom.querySelector<HTMLButtonElement>('button[data-action="resize"]')!;
    resize().click();
    const popup = dialog();
    const [columns, rows] = popup.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect([columns!.value, rows!.value]).toEqual(["2", "2"]);
    columns!.value = "3";
    rows!.value = "3";
    submit(popup);
    const grown = adapter.getValue();
    expect(grown).toContain("| :--- | ---: | --- |");
    expect(grown).toContain("| 甲\\|乙 | 原有备注 |  |");
    expect(grown).toContain("| 丙 | 丁 |  |\n|  |  |  |");
    await vi.waitFor(() => expect(cell(view, 3, 2)?.isConnected).toBe(true));

    resize().click();
    const shrink = dialog();
    const [width, height] = shrink.querySelectorAll<HTMLInputElement>('input[type="number"]');
    width!.value = "1";
    height!.value = "1";
    width!.dispatchEvent(new Event("input"));
    submit(shrink);
    expect(adapter.getValue()).toBe(grown);
    const confirmRemoval = shrink.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(confirmRemoval.closest("label")?.hidden).toBe(false);
    confirmRemoval.checked = true;
    submit(shrink);
    expect(adapter.getValue()).toContain("| 名称 |\n| :--- |\n| 甲\\|乙 |");
    expect(adapter.getValue()).not.toContain("原有备注");
    adapter.undo();
    expect(adapter.getValue()).toBe(grown);
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it("仅在用户确认有效尺寸时调用插入命令，取消会保留笔记", async () => {
    const { adapter, view } = await open();
    const insert = vi.fn(() => true);
    expect(openTableInsertDialog(view, insert)).toBe(true);
    const cancelled = dialog();
    cancelled
      .querySelector<HTMLButtonElement>('.qn-table-insert-actions button[type="button"]')!
      .click();
    expect(cancelled.open).toBe(false);
    expect(insert).not.toHaveBeenCalled();
    expect(adapter.getValue()).toBe(source);
    expect(openTableInsertDialog(view, insert)).toBe(true);
    const popup = dialog();
    const [columns, bodyRows] = popup.querySelectorAll<HTMLInputElement>('input[type="number"]');
    columns!.value = "0";
    submit(popup);
    expect(insert).not.toHaveBeenCalled();
    columns!.value = "4";
    bodyRows!.value = "3";
    submit(popup);
    expect(insert).toHaveBeenCalledExactlyOnceWith(4, 3);
    expect(dialog()).toBeNull();
  });

  it.each(["文档更新", "光标移动", "进入只读"])("%s 后拒绝在原位置插入", async (reason) => {
    const { adapter, view } = await open();
    const insert = vi.fn(() => true);
    expect(openTableInsertDialog(view, insert)).toBe(true);
    const popup = dialog();
    if (reason === "文档更新") adapter.setValue(`${source}\n\n替换进入的内容`);
    if (reason === "光标移动") adapter.setSelection(1);
    if (reason === "进入只读") adapter.setReadOnly(true);
    submit(popup);
    expect(insert).not.toHaveBeenCalled();
    expect(popup.querySelector('[role="alert"]')?.textContent).toContain("编辑位置已变化");
  });
});

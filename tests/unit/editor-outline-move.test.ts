// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { createPinia } from "pinia";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, shallowRef, type App } from "vue";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorRenderMode,
} from "@/features/editor/editor-adapter";

const original = [
  "# 项目",
  "",
  "开头说明",
  "",
  "## 甲节",
  "",
  "原先的段落",
  "",
  "## 乙节",
  "",
  "留在一起的文字",
  "",
  "### 子标题",
  "",
  "子节正文",
].join("\n");

const move = {
  source: original.indexOf("## 乙节"),
  target: original.indexOf("## 甲节"),
  placement: "before",
} as const;

let adapter: EditorAdapter | undefined;
let app: App | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!originalClientRects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(markdown: string, mode: EditorRenderMode = "inline") {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial: markdown, mode });
  adapter = editor;
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror 未挂载");
  return { editor, view };
}

it.each(["inline", "source"] as const)("移动章节在 %s 模式保留正文选区、焦点和撤销", (mode) => {
  const { editor, view } = open(original, mode);
  const selectedText = "留在一起的文字";
  const selectedFrom = original.indexOf(selectedText);
  editor.setSelection(selectedFrom + selectedText.length, selectedFrom);
  const outlineButton = document.body.appendChild(document.createElement("button"));
  outlineButton.focus();

  const result = editor.moveOutlineSection(move, original.replaceAll("\n", "\r\n"));
  expect(result).toEqual({ status: "ok", movedPosition: move.target });
  const markdown = editor.getValue();
  expect(markdown.indexOf("## 乙节")).toBeLessThan(markdown.indexOf("## 甲节"));
  expect(markdown.indexOf("子节正文")).toBeLessThan(markdown.indexOf("## 甲节"));
  const { anchor, head, from, to } = view.state.selection.main;
  expect(anchor).toBeGreaterThan(head);
  expect(view.state.sliceDoc(from, to)).toBe(selectedText);
  expect(view.root.activeElement).toBe(outlineButton);

  editor.undo();
  expect(editor.getValue()).toBe(original);
  expect(view.state.selection.main.head).toBe(selectedFrom);
  editor.redo();
  expect(editor.getValue()).toBe(markdown);
});

it("章节移动拒绝陈旧的正文及只读或组字中的编辑器", () => {
  const { editor, view } = open(original);
  editor.setSelection(0);
  editor.insertText("新内容\n\n");
  const updated = editor.getValue();
  expect(editor.moveOutlineSection(move, original)).toEqual({ status: "stale" });
  const currentMove = {
    ...move,
    source: updated.indexOf("## 乙节"),
    target: updated.indexOf("## 甲节"),
  };
  editor.setReadOnly(true);
  expect(editor.moveOutlineSection(currentMove, updated)).toEqual({ status: "stale" });
  editor.setReadOnly(false);
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect(view.compositionStarted).toBe(true);
  expect(editor.moveOutlineSection(currentMove, updated)).toEqual({ status: "stale" });
  expect(editor.getValue()).toBe(updated);
});

it("移动章节保留行末选区和覆盖重排范围的选区", () => {
  const { editor, view } = open(original, "source");
  const selectedText = "原先的段落";
  const from = original.indexOf(selectedText);
  editor.setSelection(from, from + selectedText.length + 1);
  expect(editor.moveOutlineSection(move, original).status).toBe("ok");
  const selection = view.state.selection.main;
  expect(view.state.sliceDoc(selection.from, selection.to)).toBe(selectedText);

  editor.undo();
  editor.setSelection(original.length, 0);
  expect(editor.moveOutlineSection(move, original).status).toBe("ok");
  expect(view.state.selection.main.anchor).toBe(editor.getValue().length);
  expect(view.state.selection.main.head).toBe(0);
});

it("待提交的表格草稿先保存，以旧的章节位置移动会停止", async () => {
  const markdown = original.replace("原先的段落", "| 列 |\n| --- |\n| 原稿 |");
  const { editor, view } = open(markdown);
  const cell = await vi.waitFor(() => {
    const target = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(target).not.toBeNull();
    return target!;
  });
  cell.focus();
  cell.value = "准备提交的草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  expect(editor.getValue()).toBe(markdown);

  const request = { ...move, source: markdown.indexOf("## 乙节") };
  expect(editor.moveOutlineSection(request, markdown)).toEqual({ status: "stale" });
  expect(editor.getValue()).toBe(markdown.replace("原稿", "准备提交的草稿"));
});

it("组件认为是另一篇笔记时，即使两篇正文相同也不移动章节", async () => {
  const key = ref("笔记甲");
  const instance = shallowRef<InstanceType<typeof MarkdownEditor> | null>(null);
  const host = document.body.appendChild(document.createElement("div"));
  app = createApp({
    render: () =>
      h(MarkdownEditor, { ref: instance, modelValue: original, documentKey: key.value }),
  }).use(createPinia());
  app.mount(host);
  const editor = instance.value!;

  expect(editor.moveOutlineSection(move, original, "笔记乙")).toEqual({ status: "stale" });
  key.value = "笔记乙";
  await nextTick();
  expect(instance.value).toBe(editor);
  expect(editor.moveOutlineSection(move, original, "笔记乙")).toEqual({ status: "stale" });
  expect(editor.getValue()).toBe(original);
});

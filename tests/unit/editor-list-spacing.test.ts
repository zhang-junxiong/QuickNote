// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorRenderMode,
} from "@/features/editor/editor-adapter";

let adapter: EditorAdapter | undefined;

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(source: string, mode: EditorRenderMode = "inline") {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial: source, mode });
  adapter = editor;
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  editor.setSelection(view.state.doc.length);
  return { editor, view };
}

function enter(view: EditorView) {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

it.each(["1、第一项", "2、 第二项", "12、两位数编号"])(
  "行内中文编号正文 %s 只换一行且保留原编号",
  (source) => {
    const { editor, view } = open(source);
    enter(view);
    expect(editor.getValue()).toBe(`${source}\n`);
    editor.undo();
    expect(editor.getValue()).toBe(source);
    editor.redo();
    expect(editor.getValue()).toBe(`${source}\n`);
  },
);

it("粘贴截图中的连续中文编号后，可紧接着输入下一项", () => {
  const source =
    "# Number: 1-2-7-4\n\ntitle: Launch and close apps\n1、在开始菜单输入：Calculator.exe，启动 calc。\n2、在开始菜单输入：msinfo32，启动 msinfo32.exe。";
  const { editor, view } = open(source);
  enter(view);
  view.dispatch({
    ...view.state.replaceSelection("3、查看两个应用都出现在任务栏"),
    userEvent: "input.type",
  });
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n3、查看两个应用都出现在任务栏\n`);
});

it("已有中文编号间的空行保持，继续输入不增加第二个空行", () => {
  const source = "1、第一项\n\n2、第二项";
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n`);
});

it("中文编号的行中换行只拆分当前位置", () => {
  const source = "1、前半后半\n2、后续项";
  const { editor, view } = open(source);
  editor.setSelection(source.indexOf("后半"));
  enter(view);
  expect(editor.getValue()).toBe("1、前半\n后半\n2、后续项");
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("中文编号续行保留原有 CRLF 格式", () => {
  const source = "1、第一项\r\n2、第二项";
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getSourceValue()).toBe(`${source}\r\n`);
  editor.undo();
  expect(editor.getSourceValue()).toBe(source);
});

it("源码模式中的中文编号仍按单换行继续", () => {
  const source = "1、第一项\n2、第二项";
  const { editor, view } = open(source, "source");
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n`);
});

it("普通段落包含顿号或前一行中文编号时，仍以空行分段", () => {
  const source = "1、第一项\n这里是普通段落，包含苹果、香蕉";
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n\n`);
});

it("代码块中的中文编号沿用代码换行", () => {
  const source = "```text\n1、代码示例\n```";
  const { editor, view } = open(source);
  editor.setSelection(source.indexOf("\n```"));
  enter(view);
  expect(editor.getValue()).toBe("```text\n1、代码示例\n\n```");
});

it.each([
  { name: "有序", source: "1. 第一项\n2. 第二项", marker: "3. " },
  { name: "无序", source: "- 第一项\n- 第二项", marker: "- " },
])("标准 $name 列表继续生成紧接的下一项", ({ source, marker }) => {
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n${marker}`);
});

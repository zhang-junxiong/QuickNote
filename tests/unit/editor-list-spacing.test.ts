// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { afterEach, expect, it } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorRenderMode,
} from "@/features/editor/editor-adapter";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";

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

function enter(view: EditorView, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

for (const mode of ["inline", "source"] as const) {
  it.each([
    ["1、第一项", "2、"],
    ["2、 第二项", "3、 "],
    ["9、跨位数", "10、"],
    ["12、两位数编号", "13、"],
    ["009、补零编号", "010、"],
  ])(`${mode} 的中文编号 %s 紧接生成 %s，并可撤销重做`, (source, next) => {
    const { editor, view } = open(source!, mode);
    expect(enter(view)).toBe(true);
    expect(editor.getValue()).toBe(`${source}\n${next}`);
    editor.undo();
    expect(editor.getValue()).toBe(source);
    editor.redo();
    expect(editor.getValue()).toBe(`${source}\n${next}`);
  });

  it(`${mode} 的空中文编号按 Enter 退出，Shift+Enter 只换行`, () => {
    const source = "1、第一项";
    const { editor, view } = open(source, mode);
    enter(view, { shiftKey: true });
    expect(editor.getValue()).toBe(source + "\n");
    editor.undo();
    enter(view);
    expect(editor.getValue()).toBe(source + "\n2、");
    enter(view);
    expect(editor.getValue()).toBe(source + "\n");
    editor.undo();
    expect(editor.getValue()).toBe(source + "\n2、");
  });
}

it("粘贴截图中的连续中文编号后，可紧接着输入下一项", () => {
  const source =
    "# Number: 1-2-7-4\n\ntitle: Launch and close apps\n1、在开始菜单输入：Calculator.exe，启动 calc。\n2、在开始菜单输入：msinfo32，启动 msinfo32.exe。";
  const { editor, view } = open(source);
  enter(view);
  view.dispatch({
    ...view.state.replaceSelection("查看两个应用都出现在任务栏"),
    userEvent: "input.type",
  });
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n3、查看两个应用都出现在任务栏\n4、`);
});

it("已有中文编号间的空行保持，继续输入不增加第二个空行", () => {
  const source = "1、第一项\n\n2、第二项";
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getValue()).toBe(`${source}\n3、`);
});

it("中文编号的行中换行只拆分当前位置", () => {
  const source = "1、前半后半";
  const { editor, view } = open(source);
  editor.setSelection(source.indexOf("后半"));
  enter(view);
  expect(editor.getValue()).toBe("1、前半\n2、后半");
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("中文编号续行保留原有 CRLF 格式", () => {
  const source = "1、第一项\r\n2、第二项";
  const { editor, view } = open(source);
  enter(view);
  expect(editor.getSourceValue()).toBe(`${source}\r\n3、`);
  editor.undo();
  expect(editor.getSourceValue()).toBe(source);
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

it.each([
  ["> 1、引用正文", "\n> 2、"],
  ["> > 9、深层引用", "\n> > 10、"],
  ["- 父项\n\n  1、子段落", "\n  2、"],
])("中文编号保留所在的引用或列表续段 %s", (source, next) => {
  const { editor, view } = open(source!);
  enter(view);
  expect(editor.getValue()).toBe(source! + next!);
  enter(view);
  expect(editor.getValue()).toBe(source! + next!.replace(/\d+、$/, ""));
});

it.each([
  ["    1、缩进代码", "    "],
  ["---\n1、文档头\n---", ""],
  ["# 1、标题", ""],
  ["- 1、标准列表正文", "- "],
  ["> - 1、引用中的标准列表正文", "> - "],
])("不接管代码、文档头、标题或标准列表的中文数字 %s", (source, prefix) => {
  const { editor, view } = open(source!);
  if (source!.startsWith("---")) editor.setSelection(source!.indexOf("\n---"));
  const before = view.state.selection.main.head;
  enter(view);
  expect(editor.getValue()).not.toContain("2、");
  expect(editor.getValue()).toBe(source!.slice(0, before) + "\n" + prefix! + source!.slice(before));
});

it("组字和只读时 Enter 不会自动生成中文编号", () => {
  const source = "1、第一项";
  const { editor, view } = open(source);
  enter(view, { isComposing: true });
  expect(editor.getValue()).toBe(source);
  editor.setReadOnly(true);
  enter(view);
  expect(editor.getValue()).toBe(source);
});

it("空编号退出后当前行可改为独立标题", () => {
  const { editor, view } = open("1、第一项\n2、");
  enter(view);
  view.dispatch({ ...view.state.replaceSelection("新标题"), userEvent: "input.type" });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "2", ctrlKey: true, bubbles: true, cancelable: true }),
  );
  expect(editor.getValue()).toBe("1、第一项\n## 新标题");
  expect(quicknoteMarkdownParser.parse(editor.getValue()).topNode.lastChild?.name).toBe(
    "ATXHeading2",
  );
});

it("同一行有多个光标时使用普通换行，避免重复生成同一编号", () => {
  const source = "1、前半后半";
  const { editor, view } = open(source);
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.cursor(source.indexOf("后半")),
      EditorSelection.cursor(source.length),
    ]),
  });
  enter(view);
  expect(editor.getValue()).toBe("1、前半\n后半\n");
});

it("多个不同行的光标分别从当前编号续号", () => {
  const source = "1、第一项\n\n10、另一组";
  const { editor, view } = open(source);
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.cursor(source.indexOf("\n")),
      EditorSelection.cursor(source.length),
    ]),
  });
  enter(view);
  expect(editor.getValue()).toBe("1、第一项\n2、\n\n10、另一组\n11、");
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

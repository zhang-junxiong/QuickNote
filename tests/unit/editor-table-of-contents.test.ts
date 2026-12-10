// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorNavigationPosition,
} from "@/features/editor/editor-adapter";
import { insertTableOfContents } from "@/features/editor/markdown/table-of-contents";

let adapter: EditorAdapter | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(text: string, onAnchorNavigated?: (origin: EditorNavigationPosition) => void) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = (adapter = createCodeMirrorAdapter({ parent, initial: text, onAnchorNavigated }));
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror did not mount");
  return {
    editor,
    view,
    navigation: () => parent.querySelector("nav[aria-label='文档目录']"),
    headings: () => [
      ...parent.querySelectorAll<HTMLButtonElement>(".qn-document-contents li button"),
    ],
  };
}

function copy(view: EditorView) {
  const values = new Map<string, string>();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      clearData: () => values.clear(),
      setData: (type: string, value: string) => values.set(type, value),
    },
  });
  view.contentDOM.dispatchEvent(event);
  return values;
}

it("顶部标记预览全部标题，重复标题分别跳到自己的位置，保留 Markdown 源码", () => {
  const text = "[ToC]\n\n# 中文导航\n\n## 重复标题\n\n正文\n\n## 重复标题";
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const { editor, view, headings, navigation } = open(
    text.replaceAll("\n", "\r\n"),
    onAnchorNavigated,
  );
  expect(navigation()).not.toBeNull();
  expect(headings().map(({ textContent }) => textContent)).toEqual([
    "中文导航",
    "重复标题",
    "重复标题",
  ]);
  expect(headings()[1]?.style.getPropertyValue("--qn-contents-indent")).toBe("1");
  headings()[2]?.click();
  expect(view.state.selection.main.anchor).toBe(text.lastIndexOf("重复标题"));
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  expect(editor.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  expect(view.state.selection.main.anchor).toBe(0);
  editor.setReadOnly(true);
  headings()[2]?.click();
  expect(view.state.selection.main.anchor).toBe(0);
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  editor.setReadOnly(false);
  expect(editor.getValue()).toBe(text);
  editor.setRenderMode("source");
  expect(navigation()).toBeNull();
  expect(view.contentDOM.textContent).toContain("[ToC]");
  editor.setRenderMode("inline");
  expect(navigation()).not.toBeNull();
});

it("目录实时更新，空目录说明与只读导航均可用", () => {
  const { editor, view, navigation, headings } = open("[TOC]");
  expect(navigation()?.textContent).toContain("添加标题后");
  editor.setValue("[TOC]\n\n# 变更后的标题");
  expect(headings()[0]?.textContent).toBe("变更后的标题");
  editor.setReadOnly(true);
  expect(navigation()?.textContent).not.toContain("编辑标记");
  headings()[0]?.click();
  expect(view.state.selection.main.anchor).toBe(editor.getValue().indexOf("变更后的标题"));
  expect(editor.getValue()).toBe("[TOC]\n\n# 变更后的标题");
});

it("行内复制生成可见目录，只有随选区复制的标题才生成 HTML 锚点", () => {
  const source = "# 中文导航\n\n[TOC]\n\n## 重复标题\n\n## 重复标题";
  const { editor, view } = open(source);
  editor.setSelection(0, source.length);
  const contents = copy(view);
  expect(contents.get("text/plain")).toContain("目录\n• 中文导航\n  • 重复标题\n  • 重复标题");
  expect(contents.get("text/html")).toContain('<h1 id="中文导航">中文导航</h1>');
  expect(contents.get("text/html")).toContain('<h2 id="重复标题-2">重复标题</h2>');
  expect(contents.get("text/html")).toContain('href="#' + encodeURIComponent("重复标题-2") + '"');
  const start = source.indexOf("[TOC]");
  editor.setSelection(start, start + 5);
  const isolated = copy(view);
  expect(isolated.get("text/plain")).toContain("重复标题");
  expect(isolated.get("text/html")).toContain("重复标题");
  expect(isolated.get("text/html")).not.toContain("href=");
  expect(editor.getValue()).toBe(source);
  const writeText = vi.fn(async (_value: string) => {});
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "C",
        keyCode: 67,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(writeText).toHaveBeenCalledWith("[TOC]");
  } finally {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  editor.setRenderMode("source");
  expect(copy(view).get("text/plain")).toBe("[TOC]");
});

it("目录编号随设置实时更新，保留标记编辑、锚点和剪贴板", () => {
  const source = "[TOC]\n\n## 根分支\n\n#### 跳级\n\n### 并列\n\n# 附录\n\n### 跳级";
  const { editor, view, navigation, headings } = open(source);
  const setNumbering = (headingNumbering: boolean) =>
    editor.setDisplaySettings({
      codeLineNumbers: false,
      codeWrapLongLines: true,
      headingNumbering,
    });
  editor.setSelection(0, source.length);
  const originalClipboard = copy(view);
  const labels = () =>
    headings().map((heading) => heading.querySelector(".qn-contents-number")?.textContent);
  expect(labels()).toEqual([undefined, undefined, undefined, undefined, undefined]);
  setNumbering(true);
  expect(labels()).toEqual(["1", "1.1", "1.2", "2", "2.1"]);
  expect(headings()[4]!.getAttribute("aria-label")).toBe("2.1 跳级");
  expect(copy(view)).toEqual(originalClipboard);
  expect(originalClipboard.get("text/html")).toContain('id="跳级-2"');

  navigation()?.querySelector<HTMLButtonElement>(".qn-document-contents-edit")?.click();
  expect(navigation()).toBeNull();
  expect(editor.getSelection()).toEqual({ from: 0, to: 5 });
  setNumbering(false);
  setNumbering(true);
  expect(navigation()).toBeNull();
  expect(editor.getSelection()).toEqual({ from: 0, to: 5 });
  editor.setSelection(source.length);
  expect(labels()).toEqual(["1", "1.1", "1.2", "2", "2.1"]);
  headings()[4]!.click();
  expect(view.state.selection.main.head).toBe(source.lastIndexOf("跳级"));
  expect(editor.getValue()).toBe(source);
  setNumbering(false);
  expect(labels()).toEqual([undefined, undefined, undefined, undefined, undefined]);
});

it("单独输入标记时保留光标，离开标记后预览，可再次编辑标记", () => {
  const { editor, view, navigation } = open("");
  view.dispatch({
    changes: { from: 0, insert: "[TOC]" },
    selection: { anchor: 5 },
    userEvent: "input.type",
  });
  expect(navigation()).toBeNull();
  expect(editor.getValue()).toBe("[TOC]");
  view.dispatch({ changes: { from: 5, insert: "\n\n" }, selection: { anchor: 7 } });
  expect(navigation()).not.toBeNull();
  navigation()?.querySelector<HTMLButtonElement>(".qn-document-contents-edit")?.click();
  expect(navigation()).toBeNull();
  expect(view.state.selection.main.from).toBe(0);
  expect(view.state.selection.main.to).toBe(5);
  editor.setSelection(7);
  expect(navigation()).not.toBeNull();
  expect(editor.getValue()).toBe("[TOC]\n\n");
});

it.each([
  "正文 [toc] 同行查找\n\n# 标题",
  "\\[toc]\n\n# 标题",
  "[toc]\n下行仍是同一段落\n\n# 标题",
  "> [toc]\n\n# 标题",
  "    [toc]\n\n# 标题",
  "```md\n[toc]\n```\n\n# 标题",
  "[toc]\n\n[ToC]: #标题\n\n# 标题",
])("正常正文、代码和已定义的引用链接保持字面意思", (source) => {
  const { editor, navigation } = open(source);
  expect(navigation()).toBeNull();
  expect(editor.getValue()).toBe(source);
});

it("插入目录保留选中文字、可撤销，在代码和只读文档中不插入", () => {
  const { editor, view, navigation } = open("保留正文\n换行继续");
  editor.setSelection(2, 4);
  expect(insertTableOfContents(view)).toBe(true);
  expect(editor.getValue()).toBe("保留正文\n换行继续\n\n[TOC]\n\n");
  expect(navigation()).not.toBeNull();
  editor.undo();
  expect(editor.getValue()).toBe("保留正文\n换行继续");
  editor.setValue("```md\n代码\n```");
  editor.setSelection(6);
  expect(insertTableOfContents(view)).toBe(false);
  expect(editor.getValue()).toBe("```md\n代码\n```");
  editor.setReadOnly(true);
  expect(insertTableOfContents(view)).toBe(false);
});

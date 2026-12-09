// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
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

function open(source: string, mode: EditorRenderMode, lineNumber?: number) {
  adapter?.destroy();
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createCodeMirrorAdapter({ parent, initial: source, mode });
  adapter = editor;
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  editor.setSelection(lineNumber ? view.state.doc.line(lineNumber).to : view.state.doc.length);
  return { editor, view };
}

function key(view: EditorView, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

function type(view: EditorView, text: string) {
  view.dispatch({ ...view.state.replaceSelection(text), userEvent: "input.type" });
}

it.each(["inline", "source"] as const)(
  "%s 模式连续按 Enter 退出空第二项，下一段可输入并升为独立标题",
  (mode) => {
    for (const [first, second] of [
      ["1. 第一项", "2. "],
      ["- 第一项", "- "],
    ] as const) {
      const { editor, view } = open(first, mode);
      const emptyItem = `${first}\n${second}`;
      expect(key(view, "Enter")).toBe(true);
      expect(editor.getValue()).toBe(emptyItem);
      expect(key(view, "Enter")).toBe(true);
      expect(editor.getValue()).toBe(`${first}\n\n`);
      expect(view.state.selection.main.head).toBe(view.state.doc.length);
      editor.undo();
      expect(editor.getValue()).toBe(emptyItem);
      key(view, "Enter");
      type(view, "第二节");
      expect(quicknoteMarkdownParser.parse(editor.getValue()).topNode.lastChild?.name).toBe(
        "Paragraph",
      );
      key(view, "2", { ctrlKey: true });
      expect(editor.getValue()).toBe(`${first}\n\n## 第二节`);
    }
  },
);

it("退出时在光标前后保持分隔、按原规则重编号并保留 CRLF", () => {
  const { editor, view } = open("1. 第一\r\n2. \r\n3. 下一项\r\n   - 原子项", "inline", 2);
  key(view, "Enter");
  expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  type(view, "新段落");
  expect(editor.getSourceValue()).toBe("1. 第一\r\n\r\n新段落\r\n\r\n2. 下一项\r\n   - 原子项");
  expect(quicknoteMarkdownParser.parse(editor.getValue()).topNode.lastChild?.name).toBe(
    "OrderedList",
  );
});

it("嵌套末尾的空项目退一级，后面的同层列表继续保留", () => {
  const source = "9. 父项\n   - 第一子项\n   -\n10. 下一父项";
  const { editor, view } = open(source, "source", 3);
  key(view, "Enter");
  expect(editor.getValue()).toBe("9. 父项\n   - 第一子项\n10. \n11. 下一父项");
  expect(view.state.selection.main.head).toBe(view.state.doc.line(3).to);
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("后续项目跨编号位数时保留标记宽度及所属子内容", () => {
  const source = "8. 父项\n   - 第一子项\n   - \n9. 下一父项\n   - 所属子项\n10. 最后一项";
  const { editor, view } = open(source, "source", 3);
  key(view, "Enter");
  const text = editor.getValue();
  expect(text).toBe(source.replace("\n   - \n", "\n9. \n"));
  const items = quicknoteMarkdownParser.parse(text).topNode.firstChild?.getChildren("ListItem");
  expect(items).toHaveLength(4);
  expect(items?.[2]?.getChild("BulletList")).toBeTruthy();
});

it("嵌套中间的空项目退出至父项正文，原子列表仍归属同一父项", () => {
  const { editor, view } = open(
    "- 父项\n  - 第一子项\n  - \n  - 第二子项\n- 下一父项",
    "inline",
    3,
  );
  key(view, "Enter");
  type(view, "父项中的正文");
  const text = editor.getValue();
  expect(text).toBe("- 父项\n  - 第一子项\n\n  父项中的正文\n\n  - 第二子项\n- 下一父项");
  const parent = quicknoteMarkdownParser.parse(text).topNode.firstChild?.firstChild;
  expect(parent?.getChildren("BulletList")).toHaveLength(2);
  expect(parent?.getChildren("Paragraph")).toHaveLength(2);
});

it("引用容器的分隔保持引用层级", () => {
  const { editor, view } = open("> - 前项\n> -\n> - 后项", "inline", 2);
  key(view, "Enter");
  type(view, "引用中的正文");
  expect(editor.getValue()).toBe("> - 前项\n>\n> 引用中的正文\n>\n> - 后项");
  expect(quicknoteMarkdownParser.parse(editor.getValue()).topNode.firstChild?.name).toBe(
    "Blockquote",
  );
});

it("代码中的破折号按普通 Enter 换行，有子内容的列表项保留所属结构", () => {
  let mounted = open("```md\n-\n```", "inline", 2);
  key(mounted.view, "Enter");
  expect(mounted.editor.getValue()).toBe("```md\n-\n\n```");
  const owned = "- \n  - 子项\n- 下一项";
  mounted = open(owned, "source", 1);
  key(mounted.view, "Enter");
  expect(mounted.editor.getValue()).toBe(owned);
});

it("输入法组字、只读时均不因 Enter 退出列表", () => {
  const source = "1. 第一项\n2. ";
  const { editor, view } = open(source, "source");
  key(view, "Enter", { isComposing: true });
  expect(editor.getValue()).toBe(source);
  editor.setReadOnly(true);
  key(view, "Enter");
  expect(editor.getValue()).toBe(source);
});

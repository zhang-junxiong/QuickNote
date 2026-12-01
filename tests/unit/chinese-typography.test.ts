// @vitest-environment jsdom

import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { formatChineseTypography } from "@/features/editor/markdown/chinese-typography";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
  vi.restoreAllMocks();
});

function open(doc: string, anchor: number, head = anchor, readOnly = false) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [
        history(),
        EditorState.allowMultipleSelections.of(true),
        EditorState.readOnly.of(readOnly),
      ],
    }),
  });
  return view;
}

it("formats exact backward selection and maps it through an isolated undo and redo", () => {
  const doc = "不选A。版本v2.1将上线。B不选";
  const start = doc.indexOf("版本");
  const end = doc.indexOf("。B");
  const editor = open(doc, end, start);
  editor.dispatch({ changes: { from: doc.length, insert: "！" }, userEvent: "input.type" });
  expect(formatChineseTypography(editor, "spacing")).toBe(true);
  expect(editor.state.doc.toString()).toBe("不选A。版本 v2.1 将上线。B不选！");
  expect(editor.state.selection.main.anchor).toBe(end + 2);
  expect(editor.state.selection.main.head).toBe(start);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(`${doc}！`);
  expect(editor.state.selection.main).toMatchObject({ anchor: end, head: start });
  expect(redo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("不选A。版本 v2.1 将上线。B不选！");
});

it("uses only the current paragraph in a nested list or quote and preserves style delimiters", () => {
  const list = "- 父项A\n  - 子项**指标API上线**与*方案B完成*。";
  const quote = "> 文段C与~~历史X~~。\n> 延续D";
  const doc = [list, quote, "段落E"].join("\n\n");
  const editor = open(doc, doc.indexOf("指标"));
  expect(formatChineseTypography(editor, "spacing")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    ["- 父项A\n  - 子项**指标 API 上线**与*方案 B 完成*。", quote, "段落E"].join("\n\n"),
  );
  editor.dispatch({ selection: { anchor: editor.state.doc.toString().indexOf("延续") } });
  expect(formatChineseTypography(editor, "spacing")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    [
      "- 父项A\n  - 子项**指标 API 上线**与*方案 B 完成*。",
      "> 文段 C 与~~历史 X~~。\n> 延续 D",
      "段落E",
    ].join("\n\n"),
  );
});

it("keeps headings, links, code, literal HTML and file tokens byte-for-byte in a whole-note selection", () => {
  const title = "# 稳定锚点API";
  const path = "C:\\测试目录\\试验A.md";
  const url = "https://example.com/入口A?q=项B";
  const link = "[标签A指向](folder/中文B.md)";
  const reference = "[引用标签A][名称A]";
  const raw = '<span title="属性A">原样HTML字</span>';
  const code = "`打印A行`";
  const image = "![替代A文字](图片/img.png)";
  const htmlAlias = "<u>完整A标签</u>";
  const prose = `新增A文，${path}，${url}，${link}，${reference}，${raw}，${code}，${image}，${htmlAlias}，目录/相对B.txt，单文件C.md，版本v2.1请看D。`;
  const fenced = "~~~js\n代码A\n~~~";
  const table = "| 列A | 列B |\n| --- | --- |\n| 张三C | 张四D |";
  const doc = [title, prose, fenced, table, "[名称A]: folder/中文B.md"].join("\n\n");
  const editor = open(doc, 0, doc.length);
  expect(formatChineseTypography(editor, "spacing")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    doc.replace("新增A文", "新增 A 文").replace("版本v2.1请看D", "版本 v2.1 请看 D"),
  );
  editor.dispatch({ selection: { anchor: doc.indexOf("稳定") } });
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
});

it("changes only paired smart quotes in approved prose, including inside native emphasis", () => {
  const doc = "他说“开始‘内层’结束”。 **“强调ABC”** “保留`代码‘A’`引文” O’Brien “孤立";
  const editor = open(doc, doc.indexOf("开始"));
  expect(formatChineseTypography(editor, "quotes")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    "他说「开始『内层』结束」。 **「强调ABC」** “保留`代码‘A’`引文” O’Brien “孤立",
  );
});

it("guards complete YAML, footnotes and math while formatting adjacent prose", () => {
  const yaml = "---\ntitle: 样例A\n---";
  const body = "新A文[^标签A]，数学 $x=变量X$，文字B";
  const math = "$$\n# 注释A\n计算ABC\n$$";
  const footnote = "[^标签A]: 内容B\n    折行C";
  const doc = [yaml, body, math, footnote, "收尾Z"].join("\n\n");
  const editor = open(doc, 0, doc.length);
  expect(formatChineseTypography(editor, "spacing")).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    [yaml, "新 A 文[^标签A]，数学 $x=变量X$，文字 B", math, footnote, "收尾 Z"].join("\n\n"),
  );
});

it("leaves incomplete metadata and display math alone, including subsequent draft lines", () => {
  const yaml = "---\n# 待选属性\ntitle: 样例A\n\n正文B";
  const editor = open(yaml, 0, yaml.length);
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
  expect(editor.state.doc.toString()).toBe(yaml);
  editor.destroy();

  const document = "正文A\n\n$$\n计算x\n\n仍是TeX文字";
  const math = open(document, 0, document.length);
  expect(formatChineseTypography(math, "spacing")).toBe(true);
  expect(math.state.doc.toString()).toBe(document.replace("正文A", "正文 A"));
});

it("does not join the scopes around protected tokens or selections split within a quoted pair", () => {
  const doc = "“孤立中文”，中`A`B，版本2";
  const editor = open(doc, doc.indexOf("孤立"), doc.indexOf("”") + 1);
  expect(formatChineseTypography(editor, "quotes")).toBe(false);
  editor.dispatch({ selection: EditorSelection.single(doc.indexOf("中`"), doc.indexOf("，版本")) });
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("honors multiple selection, read-only, composition and refused transactions", () => {
  const doc = "标题A\n\n正文B";
  const editor = open(doc, 0);
  editor.dispatch({
    selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(5)]),
  });
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
  editor.dispatch({ selection: { anchor: 0 } });
  const composing = vi.spyOn(editor, "compositionStarted", "get").mockReturnValue(true);
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
  composing.mockRestore();
  editor.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.changeFilter.of(() => false)),
  });
  expect(formatChineseTypography(editor, "spacing")).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
  editor.destroy();

  const locked = open(doc, 0, 0, true);
  expect(formatChineseTypography(locked, "spacing")).toBe(false);
  expect(locked.state.doc.toString()).toBe(doc);
});

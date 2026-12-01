import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { CodeHeaderWidget, EmptyFenceWidget } from "@/features/editor/markdown/code-block-widget";
import { buildInlineDecorations, scanFences } from "@/features/editor/markdown/inline-render";

function editorState(doc: string, anchor = doc.length, head = anchor) {
  const state = EditorState.create({ doc, selection: { anchor, head }, extensions: markdown() });
  // Match the renderer after CodeMirror has finished its background parse.
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
  return state.update({}).state;
}

function fenceWidgets(state: EditorState, from = 0, to = state.doc.length) {
  const widgets: Array<{ kind: "open" | "close"; text: string; from: number }> = [];
  const decorations = buildInlineDecorations(state, from, to, { notePath: "代码.md" });
  decorations.between(0, state.doc.length, (start, end, { spec }) => {
    const kind =
      spec.widget instanceof CodeHeaderWidget
        ? "open"
        : spec.widget instanceof EmptyFenceWidget
          ? "close"
          : null;
    if (kind) widgets.push({ kind, text: state.sliceDoc(start, end), from: start });
  });
  return widgets;
}

function codeLineNumbers(state: EditorState, from = 0, to = state.doc.length) {
  const numbers: Array<[line: number, numberInBlock: string]> = [];
  buildInlineDecorations(state, from, to, { notePath: "代码.md" }).between(
    from,
    to,
    (position, _end, { spec }) => {
      if (spec.class === "qn-code-body-line") {
        numbers.push([state.doc.lineAt(position).number, spec.attributes["data-code-line-number"]]);
      }
    },
  );
  return numbers;
}

describe("按 Markdown 语法渲染代码围栏", () => {
  it("视口从闭合围栏开始时，后续标题不被误判为代码", () => {
    const doc = "~~~~sh\necho 1\n~~~\n~~~~~\n\n# 后续标题";
    const state = editorState(doc);
    const close = doc.indexOf("~~~~~");
    expect(
      scanFences(state, close).map(({ start, closeMarkerFrom }) => [start, closeMarkerFrom]),
    ).toEqual([[0, close]]);
    expect(fenceWidgets(state, close)).toEqual([{ kind: "close", text: "~~~~~", from: close }]);
    const positions: number[] = [];
    buildInlineDecorations(state, close, state.doc.length, { notePath: "代码.md" }).between(
      0,
      state.doc.length,
      (from, _to, { spec }) => {
        if (spec.class === "cm-md-codeblock") positions.push(from);
      },
    );
    expect(positions).toEqual([close]);
  });

  it("引用内列表中的代码围栏保留父级标记和缩进", () => {
    const doc = "> - ~~~sh\n>   echo 1\n>     echo 2\n>   ~~~~\n> - 其他内容";
    const state = editorState(doc);
    expect(fenceWidgets(state)).toEqual([
      { kind: "open", text: "~~~sh", from: doc.indexOf("~~~sh") },
      { kind: "close", text: "~~~~", from: doc.indexOf("~~~~") },
    ]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("只为实际围栏正文编号，空行占一行，每个块重新开始", () => {
    const doc =
      "前文\n\n~~~js options=1\n第一行\n\n  第三行\n~~~\n\n~~~\n\n~~~\n\n~~~\n~~~\n\n后文";
    const state = editorState(doc);
    expect(codeLineNumbers(state)).toEqual([
      [4, "1"],
      [5, "2"],
      [6, "3"],
      [10, "1"],
    ]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("引用内空白和未闭合围栏的末行可编辑，不占前后段落编号", () => {
    const doc = "> - ~~~sh\n>   echo 1\n>\n>   ~~~~\n> - 其他内容\n\n~~~\n正文\n\n";
    const state = editorState(doc);
    expect(codeLineNumbers(state)).toEqual([
      [2, "1"],
      [3, "2"],
      [8, "1"],
      [9, "2"],
      [10, "3"],
    ]);
    expect(state.doc.toString()).toBe(doc);
    expect(codeLineNumbers(editorState("~~~\n"))).toEqual([[2, "1"]]);
    expect(codeLineNumbers(editorState("~~~"))).toEqual([]);
  });

  it("识别真正的缩进代码，包含中间空行且排除段落后的空白", () => {
    const doc = "主题\n\n    第一\n\n    最后\n    \n\n普通正文\n保留";
    expect(codeLineNumbers(editorState(doc))).toEqual([
      [3, "1"],
      [4, "2"],
      [5, "3"],
    ]);
  });

  it("四空格缩进的代码内不把伪围栏当成可操作块", () => {
    const state = editorState("    ```python\n    literal\n    ```\n\n# 真实标题");
    expect(scanFences(state)).toEqual([]);
    expect(fenceWidgets(state)).toEqual([]);
  });

  it("未闭合的根围栏与引用围栏使用实际代码节点边界", () => {
    const doc = "> ~~~sh\n> echo quoted\n\n外部段落\n\n~~~js\nfirst line\nlast line";
    const state = editorState(doc);
    const fences = scanFences(state);
    expect(fences.map(({ complete, closeMarkerFrom }) => [complete, closeMarkerFrom])).toEqual([
      [true, null],
      [true, null],
    ]);
    expect(fenceWidgets(editorState(doc, doc.indexOf("外部段落")))).toHaveLength(2);
  });

  it("选中语言标记时展开原文，跨行选择仍保留围栏显示", () => {
    const doc = "~~~ python linenos\nprint(1)\n~~~\n\n备注";
    const first = doc.indexOf("python");
    expect(
      fenceWidgets(editorState(doc, first, first + "python".length)).map(({ kind }) => kind),
    ).toEqual(["close"]);
    expect(fenceWidgets(editorState(doc, 0, doc.length)).map(({ kind }) => kind)).toEqual([
      "open",
      "close",
    ]);
  });

  it("从长围栏中间构建装饰时只处理视区行", () => {
    const state = editorState("~~~\n" + "echo\n".repeat(160) + "~~~\n\n段落");
    const from = state.doc.line(78).from;
    const to = state.doc.line(82).to;
    const decoratedLines: number[] = [];
    buildInlineDecorations(state, from, to, { notePath: "代码.md" }).between(
      0,
      state.doc.length,
      (line, _end, { spec }) => {
        if (spec.class === "cm-md-codeblock") decoratedLines.push(state.doc.lineAt(line).number);
      },
    );
    expect(decoratedLines).toEqual([78, 79, 80, 81, 82]);
    expect(codeLineNumbers(state, from, to)).toEqual([
      [78, "77"],
      [79, "78"],
      [80, "79"],
      [81, "80"],
      [82, "81"],
    ]);
    expect(fenceWidgets(state, from, to)).toHaveLength(0);
  });

  it("Mermaid 预览继续使用专属块，普通代码围栏仍带控制按钮", () => {
    const doc = "~~~mermaid\nflowchart TD\n  A --> B\n~~~\n\n~~~js\nlet x = 1\n~~~\n\n尾注";
    expect(fenceWidgets(editorState(doc))).toEqual([
      { kind: "open", text: "~~~js", from: doc.indexOf("~~~js") },
      { kind: "close", text: "~~~", from: doc.lastIndexOf("~~~") },
    ]);
    expect(codeLineNumbers(editorState(doc))).toEqual([[7, "1"]]);
  });
});

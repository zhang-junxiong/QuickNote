// @vitest-environment jsdom

import { syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import { PRINT_PAGE_BREAK } from "@/features/editor/markdown/page-break-syntax";

const render = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true,
    svg: "<svg/>",
    dataUrl: "data:image/svg+xml,%3Csvg%2F%3E",
  })),
);
vi.mock("@/features/editor/markdown/diagram-render", () => ({ renderMermaidDiagram: render }));

const adapters: EditorAdapter[] = [];
const clientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const boundingRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

beforeAll(() => {
  if (!clientRects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  if (!boundingRect)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
});

afterAll(() => {
  if (!clientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!boundingRect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  adapters.splice(0).forEach((adapter) => adapter.destroy());
  document.body.replaceChildren();
  render.mockClear();
});

function open(source: string, readOnly = false) {
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = createCodeMirrorAdapter({ parent, initial: source, readOnly });
  adapters.push(adapter);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  return { adapter, view };
}

it("行内公式可按 Enter 定位到原公式，离开后恢复渲染；源码模式保留所有字节", async () => {
  const source = "正文 $x^2$ 后半段";
  const { adapter, view } = open(source);
  const formula = view.dom.querySelector<HTMLElement>(".qn-inline-formula")!;
  await vi.waitFor(() => expect(formula.querySelector("math")).not.toBeNull());
  formula.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  expect(view.state.selection.main.head).toBe(source.indexOf("x"));
  expect(view.contentDOM.textContent).toContain("$x^2$");
  adapter.setSelection(source.length);
  expect(view.dom.querySelector(".qn-inline-formula math")).not.toBeNull();

  adapter.setRenderMode("source");
  await vi.waitFor(() => expect(view.dom.querySelector(".qn-inline-formula")).toBeNull());
  expect(adapter.getValue()).toBe(source);
});

it("块公式和 Mermaid 使用可编辑预览，切换预览不改变 Markdown 或撤销历史", async () => {
  const source = [
    "开头",
    "",
    "$$",
    "\\frac{a}{b}",
    "$$",
    "",
    "```Mermaid",
    "graph TD",
    "A-->B",
    "```",
  ].join("\n");
  const { adapter, view } = open(source);
  const math = () => view.dom.querySelector<HTMLElement>('[data-preview-kind="math"]');
  const mermaid = () => view.dom.querySelector<HTMLElement>('[data-preview-kind="mermaid"]');
  await vi.waitFor(() => expect(math()?.querySelector("math")).not.toBeNull());
  await vi.waitFor(() => expect(mermaid()?.querySelector("img")?.src).toMatch(/^data:image/));
  expect(render).toHaveBeenCalledWith("graph TD\nA-->B");

  mermaid()?.querySelector("button")?.click();
  await vi.waitFor(() => expect(mermaid()).toBeNull());
  expect(view.contentDOM.textContent).toContain("```Mermaid");
  expect(view.state.selection.main.head).toBe(source.indexOf("graph TD"));
  adapter.setSelection(0);
  await vi.waitFor(() => expect(mermaid()).not.toBeNull());
  adapter.undo();
  expect(adapter.getValue()).toBe(source);
});

it("不渲染代码里的公式或 Mermaid 片段，非法公式以源码提示，且只读时只能查看", async () => {
  const source = [
    "示例 `$x$`。",
    "",
    "````markdown",
    "```mermaid",
    "graph TD",
    "A --> B",
    "```",
    "````",
    "",
    "$\\noSuchCommandExample$",
  ].join("\n");
  const { adapter, view } = open(source, true);
  await vi.waitFor(() => {
    expect(view.dom.querySelectorAll(".qn-inline-formula")).toHaveLength(1);
    expect(view.dom.querySelector(".qn-preview-error code")?.textContent).toBe(
      "\\noSuchCommandExample",
    );
  });
  expect(view.dom.querySelector(".qn-inline-formula[role=button]")).toBeNull();
  expect(view.dom.querySelector('[data-preview-kind="mermaid"]')).toBeNull();
  expect(render).not.toHaveBeenCalled();
  expect(adapter.runCommand("inlineFormula")).toBe(false);
  expect(adapter.getValue()).toBe(source);
});

it("公式块包含表格、目录或代码围栏样式的文字时，装饰只交给公式块", async () => {
  const source = [
    "$$",
    "| a | b |",
    "| --- | --- |",
    "| c | d |",
    "[TOC]",
    "```mermaid",
    "graph TD",
    "A-->B",
    "```",
    "$$",
  ].join("\n");
  const { adapter, view } = open(source);
  await vi.waitFor(() =>
    expect(view.dom.querySelector('[data-preview-kind="math"]')).not.toBeNull(),
  );
  expect(
    view.dom.querySelector(".cm-table-widget, .qn-document-contents, .cm-code-header"),
  ).toBeNull();
  expect(render).not.toHaveBeenCalled();
  expect(adapter.getValue()).toBe(source);
});

it("插入命令保留原有文本、选中模板正文，并可分别撤销", () => {
  const original = "段落";
  const { adapter, view } = open(original);
  adapter.setSelection(original.length);
  expect(
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "M",
        keyCode: 77,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  ).toBe(false);
  expect(adapter.getValue()).toBe("段落\n\n$$\n\\frac{a}{b}\n$$\n\n");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    "\\frac{a}{b}",
  );
  adapter.undo();
  expect(adapter.getValue()).toBe(original);
  expect(adapter.runCommand("mermaidBlock")).toBe(true);
  expect(adapter.getValue()).toContain("\n\n```mermaid\nflowchart TD\n");
  adapter.undo();
  expect(adapter.getValue()).toBe(original);
  expect(adapter.runCommand("callout")).toBe(true);
  expect(adapter.getValue()).toContain("> [!NOTE]\n> 提示内容");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    "提示内容",
  );
  adapter.undo();
  expect(adapter.getValue()).toBe(original);
  adapter.setSelection(0, original.length);
  expect(adapter.runCommand("inlineFormula")).toBe(true);
  expect(adapter.getValue()).toBe("$段落$");
});

it.each(["inline", "source"] as const)("%s 在整段后插入分页符并复用空行，撤销保留正文", (mode) => {
  const original = "段落首行\n同段尾行\n\n后续段落";
  const { adapter, view } = open(original);
  adapter.setRenderMode(mode);
  adapter.setSelection(2);
  expect(adapter.runCommand("pageBreak")).toBe(true);
  const updated = `段落首行\n同段尾行\n\n${PRINT_PAGE_BREAK}\n\n后续段落`;
  expect(adapter.getValue()).toBe(updated);
  expect(view.state.selection.main.head).toBe(updated.indexOf("后续段落"));
  expect(view.dom.querySelectorAll(".cm-md-page-break")).toHaveLength(mode === "inline" ? 1 : 0);
  adapter.undo();
  expect(adapter.getValue()).toBe(original);
  expect(view.state.selection.main.head).toBe(2);
});

it.each([
  ["", 0, `${PRINT_PAGE_BREAK}\n\n`],
  ["尾段", 2, `尾段\n\n${PRINT_PAGE_BREAK}\n\n`],
  ["尾段\n", 2, `尾段\n\n${PRINT_PAGE_BREAK}\n\n`],
  ["前段\n   \n后段", 4, `前段\n\n${PRINT_PAGE_BREAK}\n   \n后段`],
  ["```md\n代码\n```\n", 13, "```md\n代码\n```\n\n" + PRINT_PAGE_BREAK + "\n\n"],
  ["\uFEFF", 1, `\uFEFF\n\n${PRINT_PAGE_BREAK}\n\n`],
] as const)("分页符保留空文档、空行、末尾和 BOM 的边界 %j", (source, cursor, expected) => {
  const { adapter, view } = open(source);
  adapter.setSelection(cursor);
  expect(adapter.runCommand("pageBreak")).toBe(true);
  expect(adapter.getValue()).toBe(expected);
  expect(view.dom.querySelectorAll(".cm-md-page-break")).toHaveLength(1);
  adapter.undo();
  expect(adapter.getValue()).toBe(source);
});

it("手写的独占行分页标记安全显示，光标进入后可编辑原文", () => {
  const otherMarker = "<DIV style='page-break-after:always'></DIV>";
  const source = `前文\n${otherMarker}\n后文`;
  const { adapter, view } = open(source);
  const label = () => view.dom.querySelector(".cm-md-page-break");
  expect(label()?.textContent).toBe("分页符");
  expect(view.contentDOM.querySelector("[style*='page-break-after']")).toBeNull();
  adapter.setSelection(source.indexOf("always"));
  expect(label()).toBeNull();
  expect(view.contentDOM.textContent).toContain(otherMarker);
  adapter.setSelection(source.length);
  expect(label()?.textContent).toBe("分页符");
  adapter.setRenderMode("source");
  expect(label()).toBeNull();
  expect(adapter.getValue()).toBe(source);
});

it("代码、公式、YAML 和嵌套 Markdown 的相同文字不渲染成分页符", async () => {
  const source = [
    `---\n字段: |\n  ${PRINT_PAGE_BREAK}\n---`,
    ["```markdown", PRINT_PAGE_BREAK, "```"].join("\n"),
    `$$\n${PRINT_PAGE_BREAK}\n$$`,
    `> ${PRINT_PAGE_BREAK}`,
    `- ${PRINT_PAGE_BREAK}`,
    `    ${PRINT_PAGE_BREAK}`,
    '<div style="page-break-after: always" onclick="throw 1"></div>',
    PRINT_PAGE_BREAK,
    "正文",
  ].join("\n\n");
  const { adapter, view } = open(source);
  await vi.waitFor(() => {
    expect(syntaxTree(view.state).length).toBe(source.length);
    expect(view.viewport).toMatchObject({ from: 0, to: source.length });
    const badges = view.dom.querySelectorAll(".cm-md-page-break");
    expect(badges).toHaveLength(1);
    expect(view.posAtDOM(badges[0]!)).toBe(source.lastIndexOf(PRINT_PAGE_BREAK));
  });
  expect(view.contentDOM.querySelector("[onclick]")).toBeNull();
  expect(adapter.getValue()).toBe(source);
});

it.each([
  ["```md\n代码\n```", "代码"],
  ["```md\n代码\n```", ""],
  ["```md\n代码", ""],
  ["    缩进代码", ""],
  ["| 表头 |\n| --- |\n| 单元格 |", "表头"],
  ["- 列表", ""],
  ["> 引用", ""],
  ["---\n字: 甲\n---\n\n正文", "甲"],
  ["$$\nx^2\n$$", "x^2"],
  [PRINT_PAGE_BREAK, "always"],
] as const)("分页命令拒绝保护块中的插入 %j", (source, needle) => {
  const { adapter } = open(source);
  adapter.setRenderMode("source");
  adapter.setSelection(needle ? source.indexOf(needle) : source.length);
  expect(adapter.runCommand("pageBreak")).toBe(false);
  expect(adapter.getValue()).toBe(source);
});

it("表格草稿、正文选区、只读和组字期间保留编辑内容", async () => {
  const source = "前置正文\n\n| 表头 |\n| --- |\n| 原稿 |";
  const { adapter, view } = open(source);
  adapter.setSelection(1, 2);
  expect(adapter.runCommand("pageBreak")).toBe(false);
  adapter.setSelection(1);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "未保存";
  cell.dispatchEvent(new InputEvent("input", { bubbles: true }));
  expect(adapter.runCommand("pageBreak")).toBe(false);
  expect(view.root.activeElement).toBe(cell);
  expect(cell.value).toBe("未保存");
  expect(adapter.getValue()).toBe(source);
  cell.value = "原稿";
  adapter.focus();
  adapter.setReadOnly(true);
  expect(adapter.runCommand("pageBreak")).toBe(false);
  adapter.setReadOnly(false);
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect(view.compositionStarted).toBe(true);
  expect(adapter.runCommand("pageBreak")).toBe(false);
  expect(adapter.getValue()).toBe(source);
});

it("YAML 字面内容和反引号不影响后续正文的语法树、目录或公式", async () => {
  const source = [
    "---",
    "摘要: |",
    "  ```markdown",
    "  # 不进入目录",
    "  [TOC]",
    "  > [!NOTE]",
    "  $隐藏$",
    "---",
    "",
    "# 正文标题",
    "",
    "[TOC]",
    "",
    "真实 $x$。",
  ].join("\n");
  const { adapter, view } = open(source);
  await vi.waitFor(() => {
    expect(view.dom.querySelector(".qn-document-contents")?.textContent).toContain("正文标题");
    expect(view.dom.querySelector(".qn-document-contents")?.textContent).not.toContain(
      "不进入目录",
    );
    expect(view.dom.querySelectorAll(".qn-inline-formula math")).toHaveLength(1);
  });
  expect(view.dom.querySelector(".cm-code-header")).toBeNull();
  adapter.setRenderMode("source");
  expect(adapter.getValue()).toBe(source);
});

import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { calloutDecorations, readEditorCallouts } from "@/features/editor/markdown/callout-editor";
import { calloutLabels, installMarkdownItCallouts } from "@/features/editor/markdown/callouts";

const parser = new MarkdownIt({ html: false });
installMarkdownItCallouts(parser);

const invalidMarkers = [
  "> [!OTHER]\n> 保留普通引用",
  "> [!NOTE] 不属于标记行\n> 保留普通引用",
  ">\n> [!NOTE]\n> 首行是空引用",
  "> 普通引用\n> [!NOTE]\n> 标记不在开头",
  "> > [!NOTE]\n> > 嵌套引用",
  ">     [!NOTE]\n>     缩进代码",
  "> \\[!NOTE]\n> 已转义",
  "- 项目\n  > [!NOTE]\n  > 列表内部引用",
  "```md\n> [!NOTE]\n> 围栏代码\n```",
];

describe("Markdown 提示块", () => {
  it.each(Object.entries(calloutLabels))("识别 %s 并保留正文 Markdown", (kind, label) => {
    const source = `> [!${kind.toUpperCase()}]\n> **正文**与[链接](https://example.test)\n> > 子引用\n\n末行`;
    const html = parser.render(source);
    expect(html).toContain(`class="qn-callout qn-callout-${kind}"`);
    expect(html).toContain(`aria-hidden="true">${label.icon}</span>${label.title}</p>`);
    expect(html).toContain('<strong>正文</strong>与<a href="https://example.test">链接</a>');
    expect(html.match(/<blockquote/g)).toHaveLength(2);
    expect(html).not.toContain("[!");

    const state = createEditorState(source);
    expect(readEditorCallouts(state, 0, state.doc.length)).toMatchObject([{ kind }]);
    expect(state.doc.toString()).toBe(source);
  });

  it.each(invalidMarkers)("普通引用、嵌套或代码中保留原样", (source) => {
    const state = createEditorState(source);
    expect(readEditorCallouts(state, 0, state.doc.length)).toEqual([]);
    expect(parser.render(source)).not.toContain("data-qn-callout=");
  });

  it("只替换首行标记，保留正文选区、空行和嵌套块，正文仍逐行可编辑", () => {
    const text = "开头\n\n> [!TIP]\n> 正文第一行\n>\n> > 正文引用\n\n末行";
    const original = createEditorState(text);
    const markerFrom = text.indexOf("[!TIP]");
    const markerTo = markerFrom + "[!TIP]".length;
    const render = (state: typeof original) => calloutDecorations(state, 0, text.length);
    const rendered = render(original);
    expect(rendered.filter(({ value }) => Boolean(value.spec.class))).toHaveLength(4);
    expect(rendered.map(({ from, to }) => [from, to])).toContainEqual([markerFrom, markerTo]);

    const editing = original.update({ selection: { anchor: markerTo } }).state;
    expect(render(editing).map(({ from, to }) => [from, to])).not.toContainEqual([
      markerFrom,
      markerTo,
    ]);
    expect(editing.doc.toString()).toBe(text);

    const selected = original.update({
      selection: { anchor: markerFrom, head: text.length },
    }).state;
    expect(render(selected).map(({ from, to }) => [from, to])).toContainEqual([
      markerFrom,
      markerTo,
    ]);

    const readOnly = createEditorState(text, { readOnly: true }).update({
      selection: { anchor: markerTo },
    }).state;
    expect(render(readOnly).map(({ from, to }) => [from, to])).toContainEqual([
      markerFrom,
      markerTo,
    ]);
  });

  it("提示块正文里的内联链接引用保持原解析结果，预览不会留下空标记段落", () => {
    const source = "> [!NOTE]\n>\n> [正文][id]\n\n[id]: https://example.test";
    const html = parser.render(source);
    expect(html).toContain('<p><a href="https://example.test">正文</a></p>');
    expect(html).not.toContain("<p></p>");
  });

  it("窄视区只给可见的引用行添加提示块样式", () => {
    const source = "> [!NOTE]\n> 开头\n> 第二行\n> 第三行\n\n外部";
    const state = createEditorState(source);
    const visible = state.doc.line(4);
    const ranges = calloutDecorations(state, visible.from, visible.to);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.from).toBe(visible.from);
    expect(ranges[0]?.value.spec.class).toBe("qn-callout qn-callout-note");
  });

  it("YAML 字面量内部的标记保持源码，正文提示块仍按类型渲染", () => {
    const source = [
      "---",
      "example: |",
      "  > [!CAUTION]",
      "  > YAML 里面的说明",
      "---",
      "",
      "> [!NOTE]",
      "> 正文示例",
    ].join("\n");
    const state = createEditorState(source);
    expect(readEditorCallouts(state, 0, state.doc.length)).toMatchObject([{ kind: "note" }]);
    expect(state.doc.toString()).toBe(source);
  });
});

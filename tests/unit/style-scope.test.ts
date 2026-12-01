import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import {
  styleDeletionChanges,
  styleDeletionScopeAt,
  styleScopeAt,
} from "@/features/editor/markdown/style-scope";

function caret(source: string, word: string) {
  const position = source.indexOf(word);
  expect(position).toBeGreaterThanOrEqual(0);
  return { from: position, to: position };
}

function chosen(source: string, selection: { from: number; to: number }) {
  const result = styleScopeAt(source, quicknoteMarkdownParser.parse(source), selection);
  return result ? source.slice(result.from, result.to) : null;
}

describe("选择所在样式文字", () => {
  it.each([
    ["前 **粗🙂体** 后", "🙂", "粗🙂体"],
    ["前 _斜体_ 后", "斜", "斜体"],
    ["前 ~~删去~~ 后", "删", "删去"],
    ["前 ==重点== 后", "重", "重点"],
    ["前 <mark>重点</mark> 后", "重", "重点"],
    ["前 H~下标~O 后", "下", "下标"],
    ["前 x^上标^ 后", "上", "上标"],
    ["前 <u>下划线</u> 后", "下", "下划线"],
    ["前 <ins>插入文字</ins> 后", "插", "插入文字"],
  ])("%s 只选择样式自身的正文", (source, focus, expected) => {
    expect(chosen(source, caret(source, focus))).toBe(expected);
  });

  it("从最小样式逐步扩大，已经选完时不产生无效操作", () => {
    const source = "前 **主要 _内部_ 文本** 后";
    const tree = quicknoteMarkdownParser.parse(source);
    const inner = styleScopeAt(source, tree, caret(source, "内"))!;
    expect(source.slice(inner.from, inner.to)).toBe("内部");
    const outer = styleScopeAt(source, tree, inner)!;
    expect(source.slice(outer.from, outer.to)).toBe("主要 _内部_ 文本");
    expect(styleScopeAt(source, tree, outer)).toBeNull();
  });

  it("包含的文字选区可扩展，横跨样式边界的选区保持原样", () => {
    const source = "前 **甲乙丙** 后 _另一处_";
    const mark = source.indexOf("**");
    const body = source.indexOf("甲");
    expect(chosen(source, { from: mark, to: mark })).toBe("甲乙丙");
    expect(chosen(source, { from: body, to: body + 2 })).toBe("甲乙丙");
    expect(chosen(source, { from: body, to: source.indexOf("后") })).toBeNull();
    expect(chosen(source, { from: body, to: source.indexOf("另一处") + 2 })).toBeNull();
    expect(chosen(source, { from: mark, to: source.indexOf(" 后") })).toBeNull();
    expect(chosen(source, { from: source.indexOf(" 后"), to: source.indexOf(" 后") })).toBeNull();
  });

  it.each([
    ["前 ``  foo ` bar  `` 后", "foo", " foo ` bar "],
    ["前 ` left` 后", "left", " left"],
    ["前 `  ` 后", "  ", "  "],
    ["前 `\u00a0字\u00a0` 后", "字", "\u00a0字\u00a0"],
    ["前 ` a\nb ` 后", "a", "a\nb"],
    ["前 `\r\na\nb ` 后", "a", "a\nb"],
  ])("%s 按 GFM 单个空格规则处理行内代码填充", (source, focus, expected) => {
    expect(chosen(source, caret(source, focus))).toBe(expected);
  });

  it("链接只选择标签，内层格式已经完整选择时再扩大到标签", () => {
    const source = '[**加粗**标签](../target.md "标题")';
    const tree = quicknoteMarkdownParser.parse(source);
    const inner = styleScopeAt(source, tree, caret(source, "加粗"))!;
    expect(source.slice(inner.from, inner.to)).toBe("加粗");
    const outer = styleScopeAt(source, tree, inner)!;
    expect(source.slice(outer.from, outer.to)).toBe("**加粗**标签");
    expect(styleScopeAt(source, tree, outer)).toBeNull();
    expect(styleScopeAt(source, tree, caret(source, "target"))).toBeNull();
    expect(styleScopeAt(source, tree, caret(source, "标题"))).toBeNull();
    expect(styleScopeAt(source, tree, caret(source, "("))).toBeNull();
  });

  it.each([
    ["[条目][PAGE]\n\n[page]: /read.md", "条目", "条目"],
    ["[文档][]\n\n[文档]: /read.md", "文档", "文档"],
    ["[文档]\n\n[文档]: /read.md", "文档", "文档"],
    ["前 <https://example.test> 后", "example", "https://example.test"],
    ["前 <dev@example.test> 后", "dev", "dev@example.test"],
  ])("%s 可选择已定义引用或尖括号内自动链接的可见文字", (source, focus, expected) => {
    expect(chosen(source, caret(source, focus))).toBe(expected);
  });

  it.each([
    ["**纯粹粗体**", "纯粹", true],
    ["前 [原始括号] 后", "原始", false],
    ["前 [未知引用][not-defined] 后", "未知", false],
    ["前 https://example.test 后", "example", false],
    ["```txt\n**代码**\n```", "代码", false],
    ["    **缩进代码**", "缩进", false],
    ["<div>\n**HTML 内容**\n</div>", "HTML 内容", false],
    ['前 **<span data="**含星号**">文字</span>** 后', "含星号", false],
    ["前 ![**图片替代文字**](example.png) 后", "图片", false],
    ["[显示][key]\n\n[key]: /reference.md", "reference", false],
    ["[脚注][^note]\n\n[^note]: definition", "脚注", false],
  ])("%s 跳过文字、缺少定义的表达式和不透明语法", (source, focus, hasStyle) => {
    expect(chosen(source, caret(source, focus)) !== null).toBe(hasStyle);
  });

  it("同时接受 CodeMirror Text 和只解析了文档前缀的树", () => {
    const first = "前 **粗体** 后";
    const final = Text.of([first, "后续仍在解析的内容"]);
    const tree = quicknoteMarkdownParser.parse(first);
    const from = first.indexOf("粗体");
    expect(styleScopeAt(final, tree, { from, to: from + 1 })).toEqual({ from, to: from + 2 });
    expect(styleScopeAt(final, tree, { from: from + 1, to: final.length })).toBeNull();
    expect(styleScopeAt(final, tree, { from: -1, to: from })).toBeNull();
  });

  it("与单元格使用的内联前缀及 UTF-16 位置一致", () => {
    const tableCell = "x 前 ==甲🙂乙== 后";
    const found = styleScopeAt(
      tableCell,
      quicknoteMarkdownParser.parse(tableCell),
      caret(tableCell, "🙂"),
    );
    expect(found).toEqual({ from: tableCell.indexOf("甲"), to: tableCell.indexOf("乙") + 1 });
  });

  it("单元格可以通过当前文档的引用定义选择链接文字", () => {
    const source = "x [引用文字][Guide Page] [不存在][unknown] [脚注][^note]";
    const tree = quicknoteMarkdownParser.parse(source);
    const references = new Set(["guide page", "^note"]);
    const hasReference = (key: string) => references.has(key);
    expect(styleScopeAt(source, tree, caret(source, "引用文字"))).toBeNull();
    const found = styleScopeAt(source, tree, caret(source, "引用文字"), hasReference)!;
    expect(source.slice(found.from, found.to)).toBe("引用文字");
    expect(styleScopeAt(source, tree, caret(source, "Guide Page"), hasReference)).toBeNull();
    expect(styleScopeAt(source, tree, caret(source, "不存在"), hasReference)).toBeNull();
    expect(styleScopeAt(source, tree, caret(source, "脚注"), hasReference)).toBeNull();
  });
});

describe("删除完整样式范围", () => {
  it.each([
    ["前 **主要 _内部_ 文本** 后", "内部", "前 **主要  文本** 后"],
    ["前 **_内部_ 文字** 后", "内部", "前 **文字** 后"],
    ["前 **文字 _内部_** 后", "内部", "前 **文字** 后"],
    ["前 **_内部_** 后", "内部", "前  后"],
    ["前 [旧名称](#目标) 后", "旧名称", "前  后"],
    [
      "前 [旧**内部**名][key] 后\n\n[key]: /read.md",
      "内部",
      "前 [旧名][key] 后\n\n[key]: /read.md",
    ],
  ])("保留未修改的外层标记与相邻内容 (%s)", (source, focus, expected) => {
    const tree = quicknoteMarkdownParser.parse(source);
    const scope = styleDeletionScopeAt(source, tree, caret(source, focus));
    expect(scope).not.toBeNull();
    const doc = Text.of(source.split("\n"));
    expect(styleDeletionChanges(doc, tree, scope!)?.apply(doc).toString()).toBe(expected);
  });

  it("拒绝改变隐式引用的目标", () => {
    const source = "前 [旧**内部**名][] 后\n\n[旧**内部**名]: /read.md";
    const tree = quicknoteMarkdownParser.parse(source);
    expect(styleDeletionScopeAt(source, tree, caret(source, "内部"))).toBeNull();
  });

  it("拒绝把相邻原文变成新的标题", () => {
    const source = "**删除**# 保留正文";
    const tree = quicknoteMarkdownParser.parse(source);
    const scope = styleDeletionScopeAt(source, tree, caret(source, "删除"));
    expect(scope).not.toBeNull();
    expect(styleDeletionChanges(Text.of([source]), tree, scope!)).toBeNull();
  });
});

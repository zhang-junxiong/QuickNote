// @vitest-environment jsdom

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import {
  withClipboardOrigin,
  type ClipboardDocument,
} from "@/features/editor/markdown/clipboard-origin";
import { copyAsHtmlCode, inlineClipboardMode } from "@/features/editor/markdown/inline-clipboard";
import { PRINT_PAGE_BREAK } from "@/features/editor/markdown/page-break-syntax";
import {
  clipboardHtmlToMarkdown,
  markdownToClipboardHtml,
  MAX_HTML_LENGTH,
} from "@/features/editor/markdown/rich-clipboard";
import { tableClipboardPayload } from "@/features/editor/markdown/table-clipboard";

let editor: EditorAdapter | undefined;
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
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function open(source: string, onInsertClipboardImage?: () => void, origin?: ClipboardDocument) {
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = (editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    onInsertClipboardImage,
    notePath: origin?.notePath,
    workspaceId: origin?.workspaceId,
  }));
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror was not mounted");
  adapter.focus();
  return { adapter, view };
}

it("round-trips rich clipboard MathML as editable TeX, including table formulas", async () => {
  const { loadMathRenderer } = await import("@/features/editor/markdown/math-render");
  expect(await loadMathRenderer()).toBe(true);
  const inline = String.raw`$\sqrt[3]{x}$`;
  const display = [
    "$$",
    String.raw`\begin{aligned}`,
    String.raw`x &= 2\\`,
    "y &= 3",
    String.raw`\end{aligned}`,
    "$$",
  ].join("\n");
  const source = `行内 ${inline}。\n\n${display}`;
  const html = markdownToClipboardHtml(source);
  expect(html).toContain("<math");
  expect(clipboardHtmlToMarkdown(html, document)).toBe(source);

  const table = tableClipboardPayload([["名称", inline]], true, {});
  expect(table.html).toContain("<mroot>");
  expect(table.text).toBe("名称\t" + inline);
  expect(clipboardHtmlToMarkdown(table.html, document)).toBe(`| 名称 | ${inline} |\n| --- | --- |`);
});

it("round-trips a pasted callout and its footnote using Markdown source", () => {
  const source = ["> [!TIP]", "> **按流程执行**[^来源]", "", "[^来源]: 文档 **具体说明**。"].join(
    "\n",
  );
  const html = markdownToClipboardHtml(source);
  expect(html).toContain('data-qn-callout="tip"');
  expect(html).toContain('role="doc-noteref"');
  expect(clipboardHtmlToMarkdown(html, document)).toBe(source);
});

it("copies visible typography, round-trips semantic HTML and keeps formatting in table pastes", () => {
  const source = String.raw`==高亮==、H~2~O、x^2^、<u>下划线</u>、X~文字\ 两项~`;
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const { content: copied } = dispatchCopy(view.contentDOM);
  expect(copied.get("text/plain")).toBe("高亮、H2O、x2、下划线、X文字 两项");
  const html = copied.get("text/html")!;
  expect(html).toContain("<mark>高亮</mark>");
  expect(html).toContain("<sub>文字 两项</sub>");
  expect(html).toContain("<sup>2</sup>");
  expect(html).toContain("<u>下划线</u>");
  expect(clipboardHtmlToMarkdown(html, document)).toBe(source);

  const table =
    "<table><tr><th>名称</th><th>说明</th></tr><tr><td>H<sub>2</sub>O</td>" +
    '<td><mark>重点</mark> | <u onclick="notRun()">文字</u></td></tr></table>';
  expect(clipboardHtmlToMarkdown(table, document)).toBe(
    "| 名称 | 说明 |\n| --- | --- |\n| H~2~O | ==重点== \\| <u>文字</u> |",
  );
});

function dispatchCopy(target: HTMLElement, type: "copy" | "cut" = "copy") {
  const content = new Map<string, string>();
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      clearData: () => content.clear(),
      setData: (type: string, value: string) => content.set(type, value),
    },
  });
  target.dispatchEvent(event);
  return { event, content };
}

function selectAll(view: EditorView, repeat = false) {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "a",
      ctrlKey: true,
      repeat,
      bubbles: true,
      cancelable: true,
    }),
  );
}

it.each([
  {
    block: "~~~ts info=1\n  const x = '😀';\n\n  x();\n~~~",
    first: "  const",
    last: "x();",
    code: "  const x = '😀';\n\n  x();",
  },
  {
    block: "> - ~~~sh\n>   echo 甲\n>\n>     echo 乙\n>   ~~~",
    first: "echo 甲",
    last: "echo 乙",
    code: "echo 甲\n\n  echo 乙",
  },
])("selects and copies only code inside a fence before expanding to the whole note", (example) => {
  const source = `文档开头\n\n${example.block}\n\n文档结尾`;
  const { adapter, view } = open(source);
  const from = source.indexOf(example.first);
  const to = source.indexOf(example.last) + example.last.length;
  adapter.setSelection(from + 1, from + 2);
  selectAll(view);
  expect(adapter.getSelection()).toEqual({ from, to });
  expect(copy(view)).toBe(example.code);
  selectAll(view, true);
  expect(adapter.getSelection()).toEqual({ from, to });
  selectAll(view);
  expect(adapter.getSelection()).toEqual({ from: 0, to: source.length });
  expect(adapter.getValue()).toBe(source);

  adapter.setSelection(1, 1);
  selectAll(view);
  expect(adapter.getSelection()).toEqual({ from: 0, to: source.length });
  adapter.setRenderMode("source");
  adapter.setSelection(from, from);
  selectAll(view);
  expect(adapter.getSelection()).toEqual({ from: 0, to: source.length });
  expect(dispatchCopy(view.contentDOM).content.get("text/plain")).toBe(source);
});

it("preserves the quote and list when replacing or cutting the selected fence contents", () => {
  const source = "> - ~~~js\n>   old();\n>     second();\n>   ~~~\n> - 下一项";
  const expected = "> - ~~~js\n>   newFirst();\n>     newSecond();\n>   \n>   ~~~\n> - 下一项";
  const { adapter, view } = open(source);
  adapter.setSelection(source.indexOf("old"));
  selectAll(view);
  const pasted = paste(view, "newFirst();\n  newSecond();\n");
  expect(pasted.defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(expected);
  const caret = expected.indexOf("\n>   ~~~");
  expect(adapter.getSelection()).toEqual({ from: caret, to: caret });
  expect(undo(view)).toBe(true);
  expect(adapter.getValue()).toBe(source);

  adapter.setSelection(source.indexOf("old"));
  selectAll(view);
  const { event, content } = dispatchCopy(view.contentDOM, "cut");
  expect(event.defaultPrevented).toBe(true);
  expect(content.get("text/plain")).toBe("old();\n  second();");
  expect(adapter.getValue()).toBe("> - ~~~js\n>   \n>   ~~~\n> - 下一项");
  expect(undo(view)).toBe(true);
  expect(adapter.getValue()).toBe(source);
});

it("copies the description of a resized image in inline mode and its tag in source mode", () => {
  const source =
    '正文\n\n<img src="assets/a%23b.png" width="240" alt="示意 &amp; 对照"><!---->\n后续';
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const inline = dispatchCopy(view.contentDOM).content;
  expect(inline.get("text/plain")).toBe("正文\n\n示意 & 对照\n后续");
  expect(inline.get("text/html")).toContain("示意 &amp; 对照");
  expect(inline.get("text/html")).not.toContain("a%23b.png");
  adapter.setRenderMode("source");
  expect(dispatchCopy(view.contentDOM).content.get("text/plain")).toBe(source);
});

it("copies page breaks as displayed and restores the portable marker on rich paste", () => {
  const source = `甲\n\n${PRINT_PAGE_BREAK}\n\n乙`;
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const inline = dispatchCopy(view.contentDOM).content;
  expect(inline.get("text/plain")).toBe("甲\n\n分页符\n\n乙");
  const rich = inline.get("text/html")!;
  expect(rich).not.toContain("page-break-after");
  expect(clipboardHtmlToMarkdown(rich, document)).toBe(source);
  expect(
    clipboardHtmlToMarkdown(
      '<blockquote><div data-qn-clipboard-page-break="true">分页符</div></blockquote>',
      document,
    ),
  ).toBe("> 分页符");
  adapter.setRenderMode("source");
  expect(dispatchCopy(view.contentDOM).content.get("text/plain")).toBe(source);
});

function copy(view: EditorView) {
  const { event, content } = dispatchCopy(view.contentDOM);
  expect(event.defaultPrevented).toBe(true);
  return content.get("text/plain");
}

function paste(view: EditorView, plain: string, html = "", tsv = "", image = false) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const formats: Record<string, string> = {
    "text/plain": plain,
    "text/html": html,
    "text/tab-separated-values": tsv,
  };
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => formats[type] ?? "",
      items: image ? [{ kind: "file", type: "image/png" }] : [],
      files: [],
    },
  });
  view.contentDOM.dispatchEvent(event);
  return event;
}

function clipboardShortcut(view: EditorView, key: string) {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      keyCode: key.charCodeAt(0),
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

it("重定位跨目录正文链接和图片，解析选区外的引用，保留标题和图片宽度", () => {
  const sourceLocation = { workspaceId: "fixture", notePath: "项目/原文/综述.md" };
  const targetLocation = { workspaceId: "fixture", notePath: "收集/深/新文.md" };
  const selected = [
    "[清单][参考] 与 [站点](https://example.test/a%20b?q=1#stay) 与 [本篇](#stay)",
    "",
    "![图 & 说明][图片]",
    "",
    '<img src="../附件/宽%20%23.png" alt="宽图" title="宽图标题" width="320">',
  ].join("\n");
  const source =
    selected +
    '\n\n> [参考]: ../附件/表%20%23.md#内容 "引用标题"' +
    '\n> [图片]: ../附件/图%20%23.png "图题"' +
    "\n> [无关]: https://example.invalid/do-not-copy\n\n勿复制此段";
  const origin = open(source, undefined, sourceLocation);
  origin.adapter.setSelection(0, selected.length);
  const { content } = dispatchCopy(origin.view.contentDOM);
  const html = content.get("text/html")!;
  const plain = content.get("text/plain")!;
  expect(html).toContain("data-quicknote-clipboard-document");
  expect(html).toContain('title="引用标题"');
  expect(html).toContain("data-qn-clipboard-image");
  expect(html).not.toMatch(/<img[\s>]|勿复制此段|do-not-copy/);
  expect(plain).not.toMatch(/data-quicknote|勿复制此段|do-not-copy/);
  origin.adapter.setRenderMode("source");
  const raw = dispatchCopy(origin.view.contentDOM).content;
  expect(raw.get("text/plain")).toBe(selected);
  expect(raw.has("text/html")).toBe(false);
  origin.adapter.destroy();

  const target = open("", undefined, targetLocation);
  expect(paste(target.view, plain, html).defaultPrevented).toBe(true);
  const prefix = `../../${encodeURIComponent("项目")}/${encodeURIComponent("附件")}/`;
  const fragment = encodeURIComponent("内容");
  const notePath = prefix + encodeURIComponent("表") + "%20%23.md";
  const imagePath = prefix + encodeURIComponent("图") + "%20%23.png";
  const widePath = prefix + encodeURIComponent("宽") + "%20%23.png";
  expect(target.adapter.getValue()).toContain(`[清单](${notePath}#${fragment} "引用标题")`);
  expect(target.adapter.getValue()).toContain("[站点](https://example.test/a%20b?q=1#stay)");
  expect(target.adapter.getValue()).toContain("[本篇](#stay)");
  expect(target.adapter.getValue()).toContain(`![图 &amp; 说明](${imagePath} "图题")`);
  expect(target.adapter.getValue()).toContain(
    `<img src="${widePath}" alt="宽图" title="宽图标题" width="320"><!---->`,
  );
  expect(undo(target.view)).toBe(true);
  expect(target.adapter.getValue()).toBe("");
});

it("菜单富粘贴与键盘一致，纯文本及不同工作区不读取可移植图片", async () => {
  const origin = { workspaceId: "fixture", notePath: "source/from.md" };
  const target = { workspaceId: "fixture", notePath: "target/nested/to.md" };
  const note = "[资料](data.md) ![](view%23.png)";
  const writer = open(note, undefined, origin);
  writer.adapter.setSelection(0, note.length);
  const { content } = dispatchCopy(writer.view.contentDOM);
  const html = content.get("text/html")!;
  expect(html).toContain("data-qn-clipboard-image");
  expect(html).not.toContain("<img");
  writer.adapter.destroy();

  const { adapter, view } = open("", undefined, target);
  const read = vi.fn(async () => [
    {
      types: ["text/html", "text/plain"],
      getType: async (type: string) => ({ text: async () => content.get(type) ?? "" }),
    },
  ]);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { read, readText: async () => note },
  });
  try {
    expect(await adapter.pasteFromClipboard(false)).toBe(true);
    expect(adapter.getValue()).toBe("[资料](../../source/data.md) ![](../../source/view%23.png)");
    expect(undo(view)).toBe(true);
    expect(await adapter.pasteFromClipboard(true)).toBe(true);
    adapter.setSelection(0, adapter.getValue().length);
    expect(copy(view)).toBe(note);
    expect(view.contentDOM.querySelector(".cm-md-link, .qn-image-widget")).toBeNull();
    adapter.setValue("");
    clipboardShortcut(view, "V");
    expect(paste(view, "纯文本内容", html).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe("纯文本内容");
    expect(read).toHaveBeenCalledOnce();
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
    adapter.destroy();
  }

  const other = open("", undefined, { ...target, workspaceId: "other-fixture" });
  expect(paste(other.view, note, html).defaultPrevented).toBe(true);
  expect(other.adapter.getValue()).toBe("[资料](data.md)");
});

it("继续丢弃剪贴板里的活动图片和伪造的越界图片标记", () => {
  const source = { workspaceId: "fixture", notePath: "in/from.md" };
  const target = { workspaceId: "fixture", notePath: "out/to.md" };
  const html = withClipboardOrigin(
    '<p><img src="https://example.invalid/remote.png" alt="远端图片"> ' +
      '<span data-qn-clipboard-image="![越界](../../outside.png)">越界</span> ' +
      '<span data-qn-clipboard-image="![其他内容](relative.png)"><strong>普通文字</strong></span></p>',
    source,
  );
  const { adapter, view } = open("", undefined, target);
  expect(paste(view, "", html).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe("远端图片 越界 **普通文字**");
  expect(markdownToClipboardHtml("![正常描述](./img.png)")).toBe("<p>正常描述</p>\n");
});

it("外部文档只有正常图片粘贴才交给附件插入，保留文本、建表、组字与只读行为", () => {
  const insertImage = vi.fn();
  const { adapter, view } = open("", insertImage);
  expect(paste(view, "", "", "", true).defaultPrevented).toBe(true);
  clipboardShortcut(view, "V");
  expect(paste(view, "", "", "", true).defaultPrevented).toBe(true);
  paste(view, "普通文本", "", "", true);
  expect(adapter.getValue()).toBe("普通文本");
  adapter.setValue("");
  adapter.setSelection(0);
  paste(view, "", "", "甲\t乙\n一\t二", true);
  expect(adapter.getValue()).toContain("| 甲 | 乙 |");
  adapter.setValue("");
  adapter.setSelection(0);
  adapter.setRenderMode("source");
  paste(view, "", "", "", true);
  adapter.setReadOnly(true);
  paste(view, "", "", "", true);
  adapter.setReadOnly(false);
  view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  paste(view, "", "", "", true);
  expect(insertImage).toHaveBeenCalledTimes(2);
});

it("外部文档的普通右键粘贴区分纯图片、混有文字和纯文本操作", async () => {
  const insertImage = vi.fn();
  const { adapter } = open("", insertImage);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let text = "";
  const read = vi.fn(async () => [
    {
      types: text ? ["text/plain", "image/png"] : ["image/png"],
      getType: async () => ({ text: async () => text }),
    },
  ]);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { read, readText: async () => text },
  });
  try {
    expect(await adapter.pasteFromClipboard(false)).toBe(true);
    expect(insertImage).toHaveBeenCalledOnce();
    expect(await adapter.pasteFromClipboard(true)).toBe(false);
    text = "粘贴文字";
    adapter.setRenderMode("source");
    expect(await adapter.pasteFromClipboard(false)).toBe(true);
    expect(adapter.getValue()).toBe(text);
    expect(insertImage).toHaveBeenCalledOnce();
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("在正文粘贴已有 Markdown 表格时保留原始格式和任务位置", () => {
  const prefix = "前文\n\n";
  const suffix = "\n\n后文";
  const raw = "名称|说明\n:---|---:\n左\\|右|甲<BR />乙";
  const { adapter, view } = open(prefix + suffix);
  adapter.setSelection(prefix.length);
  expect(paste(view, raw).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(prefix + raw + suffix);
  expect(view.state.selection.main.head).toBe(prefix.length + raw.length);
});

it("在正文空行粘贴矩形 TSV 可直接建表，同时保留前后段落", async () => {
  const source = "前段\n\n后段";
  const { adapter, view } = open(source);
  adapter.setSelection("前段\n".length);
  expect(paste(view, "名称\t说明\r\n条目\t甲|乙").defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(
    "前段\n\n| 名称 | 说明 |\n| --- | --- |\n| 条目 | 甲\\|乙 |\n\n后段",
  );
  await vi.waitFor(() => {
    const firstBody = view.dom.querySelector('.cm-table-cell[data-row="1"][data-col="0"]');
    expect(firstBody).not.toBeNull();
    expect(document.activeElement).toBe(firstBody);
  });
  const pressHistoryKey = (target: Element, key: "z" | "y", keyCode: number) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        keyCode,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  const inserted = adapter.getValue();
  pressHistoryKey(document.activeElement!, "z", 90);
  expect(adapter.getValue()).toBe(source);
  expect(document.activeElement).toBe(view.contentDOM);
  pressHistoryKey(view.contentDOM, "y", 89);
  expect(adapter.getValue()).toBe(inserted);
});

it.each(["单行文本", "源码", "纯文本"])("%s 粘贴保留制表符与原文", (mode) => {
  const { adapter, view } = open("");
  if (mode === "源码") adapter.setRenderMode("source");
  if (mode === "纯文本") clipboardShortcut(view, "V");
  const text = mode === "单行文本" ? "甲\t乙" : "甲\t乙\n丙\t丁";
  paste(view, text);
  expect(adapter.getValue()).toBe(text);
});

it("行内纯文本粘贴保留 Markdown 字面符号与行分隔，且可一次撤销", () => {
  const original = "替换我\n\n保留尾段";
  const { adapter, view } = open(original);
  const lines = [
    "# 日志 **字面**",
    "[手册](https://example.test) <u>原样</u> &copy;",
    "| 甲 | 乙 |",
    "| --- | --- |",
    "| 丙 | 丁 |",
    "1. 条目\t同一行",
  ];
  adapter.setSelection(0, 3);
  clipboardShortcut(view, "V");
  expect(paste(view, lines.join("\r\n"), "<h1>富文本</h1>").defaultPrevented).toBe(true);
  const end = view.state.selection.main.head;
  expect(adapter.getValue().slice(end)).toBe("\n\n保留尾段");
  expect(view.contentDOM.querySelector(".cm-md-h1, .cm-md-link, .cm-md-strong, table")).toBeNull();
  expect(
    [...view.contentDOM.querySelectorAll(".cm-line")]
      .slice(0, lines.length)
      .map((line) => line.textContent),
  ).toEqual(lines);
  adapter.setSelection(0, end);
  expect(copy(view)).toBe(lines.join("\n"));
  expect(undo(view)).toBe(true);
  expect(adapter.getValue()).toBe(original);
});

it.each([
  { document: "正文位置", range: [0, 4] as const, mode: "source" as const },
  { document: "```js\n正文位置\n```", range: [6, 10] as const, mode: "inline" as const },
  { document: "前缀 `正文位置` 后缀", range: [4, 8] as const, mode: "inline" as const },
])("源码或代码编辑从纯文本粘贴原字符 $document", ({ document, range, mode }) => {
  const { adapter, view } = open(document);
  adapter.setRenderMode(mode);
  adapter.setSelection(range[0], range[1]);
  clipboardShortcut(view, "V");
  const input = String.raw`**原样** [x] \log`;
  expect(paste(view, input, "<strong>不要加粗</strong>").defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(document.slice(0, range[0]) + input + document.slice(range[1]));
});

it("剪贴板同时提供表格和位图版本时，优先粘贴可编辑的表格", () => {
  const { adapter, view } = open("");
  const html = "<table><tr><th>名称</th></tr><tr><td><strong>项目</strong></td></tr></table>";
  expect(paste(view, "名称\n项目", html, "", true).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe("| 名称 |\n| --- |\n| **项目** |\n");
});

it("行内复制标题与正文的可见文字，源码模式复制同一选区的原始 Markdown", () => {
  const source = '## 音频\n\n**重点**与[链接](https://example.com "说明")\n\n## 蓝牙';
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  expect(copy(view)).toBe("音频\n\n重点与链接\n\n蓝牙");
  expect(adapter.getValue()).toBe(source);
  adapter.setRenderMode("source");
  expect(copy(view)).toBe(source);
  adapter.setRenderMode("inline");
  expect(copy(view)).toBe("音频\n\n重点与链接\n\n蓝牙");
});

it("整篇复制富文本表格时，纯文本保留可见单元格，HTML 保留表格语义", () => {
  const source = "# 标题\n\n| **名称** | 备注 |\n| --- | --- |\n| `甲\\|乙` | [文档](./guide.md) |";
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const { content } = dispatchCopy(view.contentDOM);
  expect(content.get("text/plain")).toBe("标题\n\n名称\t备注\n甲|乙\t文档");
  expect(content.get("text/html")).toContain("<code>甲|乙</code>");
  expect(content.get("text/html")).toContain('<a href="./guide.md">文档</a>');
  expect(adapter.getValue()).toBe(source);
});

it("多选区保留选中的字符和分隔，不复制链接路径", () => {
  const source = "# 播放\n\n[音频设置](./private.md)\n\n**可用**";
  const { view } = open(source);
  const audio = source.indexOf("音频");
  const available = source.indexOf("可用");
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.range(2, 4),
      EditorSelection.range(audio, audio + 2),
      EditorSelection.range(available - 2, available + 4),
    ]),
  });
  expect(copy(view)).toBe("播放\n音频\n可用");
});

it("行内复制选区带上选区外的脚注及间接引用，纯文本仍只含选区", () => {
  const body = "结论 **可用**[^来源]。";
  const source =
    body +
    "\n\n无关正文。\n\n[^来源]: 第一条 **证据**，见[^补充]。\n\n" +
    "[^补充]: 第二条含 `[^无关]`。\n\n[^无关]: 私有内容。";
  const { adapter, view } = open(source);
  adapter.setSelection(0, body.length);
  const formats = dispatchCopy(view.contentDOM).content;
  expect(formats.get("text/plain")).toBe("结论 可用^来源。");
  const rich = formats.get("text/html")!;
  expect(rich).toContain('role="doc-noteref"');
  expect(rich).not.toContain("私有内容");
  expect(rich).not.toContain("无关正文");
  expect(clipboardHtmlToMarkdown(rich, document)).toBe(
    body + "\n\n[^来源]: 第一条 **证据**，见[^补充]。\n\n[^补充]: 第二条含 `[^无关]`。",
  );

  adapter.setRenderMode("source");
  const sourceFormats = dispatchCopy(view.contentDOM).content;
  expect(sourceFormats.get("text/plain")).toBe(body);
  expect(sourceFormats.get("text/html")).toBeUndefined();
});

it("脚注富复制只携带选中的真实引用，多选区共用一个定义", () => {
  const source =
    "甲[^同名]。\n\n代码 `[^同名]`、转义 \\[^同名]、公式 $[^同名]$。\n\n" +
    "乙[^同名]。\n\n[^同名]: 同一份定义。";
  const { view } = open(source);
  const body = source.indexOf("乙");
  const marker = "[^同名]";
  const start = (before: string) => source.indexOf(before + marker) + before.length;
  const first = start("`");
  const second = start("\\");
  const third = start("$");
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.range(0, "甲[^同名]。".length),
      EditorSelection.range(first, first + marker.length),
      EditorSelection.range(second, second + marker.length),
      EditorSelection.range(third, third + marker.length),
      EditorSelection.range(body, body + "乙[^同名]。".length),
    ]),
  });
  const rich = dispatchCopy(view.contentDOM).content.get("text/html")!;
  expect(rich.match(/role="doc-noteref"/g)).toHaveLength(2);
  expect(rich.match(/<section class="qn-export-footnotes"/g)).toHaveLength(1);
  expect(rich.match(/<li [^>]*data-quicknote-footnote="同名"/g)).toHaveLength(1);
  expect(rich.match(/<p>\[\^同名\]<\/p>/g)).toHaveLength(2);
  expect(rich).toContain("<code>[^同名]</code>");
  expect(rich).not.toContain("qn-copy-footnote");
});

it.each([false, true])("脚注定义在选区内时去重并保留完整定义，完整选中=%s", (complete) => {
  const source = "说明[^甲]。\n\n[^甲]: 定义前半及后半。\n    缩进的下一行。";
  const { adapter, view } = open(source);
  const end = complete ? source.length : source.indexOf("及后半");
  adapter.setSelection(0, end);
  const rich = dispatchCopy(view.contentDOM).content.get("text/html")!;
  expect(rich.match(/<li [^>]*data-quicknote-footnote="甲"/g)).toHaveLength(1);
  expect(rich).not.toContain("qn-footnote-source");
  expect(clipboardHtmlToMarkdown(rich, document)).toBe(source.replace("。\n    ", "。  \n    "));
});

it("脚注引用与冒号从段落中截取时仍能携带定义", () => {
  const source = "顶部一句[^甲]: 继续。\n\n[^甲]: 完整脚注。";
  const { adapter, view } = open(source);
  adapter.setSelection(source.indexOf("[^"), source.indexOf("\n"));
  const rich = dispatchCopy(view.contentDOM).content.get("text/html")!;
  expect(rich).toContain('role="doc-noteref"');
  expect(rich).not.toContain("qn-copy-footnote");
  expect(rich).toContain(": 继续。");
  expect(clipboardHtmlToMarkdown(rich, document)).toBe("[^甲]\\: 继续。\n\n[^甲]: 完整脚注。");
  expect(clipboardHtmlToMarkdown(markdownToClipboardHtml(source), document)).toBe(source);
  const withNbsp = rich.replace(": 继续。", "\u00a0: 继续。");
  expect(clipboardHtmlToMarkdown(withNbsp, document)).toBe(
    "[^甲]\u00a0: 继续。\n\n[^甲]: 完整脚注。",
  );
});

it("脚注复制占位符避开原文和解码实体，未选完整引用时不带出定义", () => {
  const body = "`qn-copy-footnote-0:` 与 qn-copy-footnote-1&#58;，引用[^甲]。";
  const source = body + "\n\n[^甲]: 完整脚注。";
  const { adapter, view } = open(source);
  adapter.setSelection(0, body.length);
  const full = dispatchCopy(view.contentDOM).content.get("text/html")!;
  expect(full).toContain("<code>qn-copy-footnote-0:</code>");
  expect(full).toContain("qn-copy-footnote-1:");
  expect(full).toContain("完整脚注");
  expect(full).not.toContain("qn-copy-footnote-2");
  adapter.setSelection(0, body.indexOf("]"));
  const partial = dispatchCopy(view.contentDOM).content.get("text/html")!;
  expect(partial).not.toContain('role="doc-noteref"');
  expect(partial).not.toContain("完整脚注");
});

it("行内复制表格、代码和图片说明时去掉渲染标记", () => {
  const source = [
    "| 名称 | 数量 |",
    "| --- | --- |",
    "| 耳机 | 1 |",
    "",
    "```js",
    "const value = '# literal';",
    "```",
    "",
    "![示意图](../assets/private.png)",
  ].join("\n");
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  expect(copy(view)).toBe("名称\t数量\n耳机\t1\n\nconst value = '# literal';\n\n示意图");
});

it("中文标点和数字相邻时，已有星号仍渲染为加粗，剪贴板保持正文", () => {
  const source = "1. **先配置软件： **77 条\n\n`**示例：**77`";
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  expect(
    [...view.dom.querySelectorAll(".cm-md-strong")].map((span) => span.textContent).join(""),
  ).toBe("先配置软件： ");
  expect(copy(view)).toBe("1. 先配置软件： 77 条\n\n**示例：**77");
  expect(adapter.getValue()).toBe(source);
});

it("行内没有选中文本时复制当前可见行", () => {
  const { adapter, view } = open("## 标题\n\n说明");
  adapter.setSelection(4);
  expect(copy(view)).toBe("标题");
});

it("行内部分选区同时复制可见文字与 HTML，显式复制 Markdown 使用原始选区", () => {
  const { adapter, view } = open("普通 **选中加粗**");
  adapter.setSelection(5, 9);
  const { content } = dispatchCopy(view.contentDOM);
  expect(content.get("text/plain")).toBe("选中加粗");
  expect(content.get("text/html")).toContain("<strong>选中加粗</strong>");
  const writeText = vi.fn(async (_text: string) => {});
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    adapter.setSelection(3, 11);
    clipboardShortcut(view, "C");
    expect(writeText).toHaveBeenCalledWith("**选中加粗**");
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("显式复制 HTML 代码以纯文本写入相同富文本片段并保持反向选区", () => {
  const source = "前 **选中粗体** 后";
  const { adapter, view } = open(source);
  const from = source.indexOf("选中");
  view.dispatch({ selection: EditorSelection.single(from + 4, from) });
  const selection = view.state.selection;
  const original = dispatchCopy(view.contentDOM).content;
  expect(original.get("text/plain")).toBe("选中粗体");
  expect(original.get("text/html")).toContain("<strong>选中粗体</strong>");

  const descriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
  let result: ReturnType<typeof dispatchCopy> | undefined;
  const nativeCopy = vi.fn(() => {
    result = dispatchCopy(view.contentDOM);
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: nativeCopy });
  try {
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(nativeCopy).toHaveBeenCalledExactlyOnceWith("copy");
    expect(result?.event.defaultPrevented).toBe(true);
    expect([...result!.content]).toEqual([["text/plain", original.get("text/html")]]);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(adapter.getValue()).toBe(source);
  } finally {
    if (descriptor) Object.defineProperty(document, "execCommand", descriptor);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

it("复制 HTML 代码复用当前行、目录和安全渲染，源码模式保持原有复制", () => {
  const source = "---\nprivate: sample\n---\n\n[TOC]\n\n# 标题\n\n<script>bad()</script>";
  const { adapter, view } = open(source);
  const writeText = vi.fn(async (_text: string) => {});
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    adapter.setSelection(source.indexOf("标题"));
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("<h1>标题</h1>\n");

    adapter.setSelection(0, source.length);
    const html = dispatchCopy(view.contentDOM).content.get("text/html")!;
    expect(html).toContain("<strong>目录</strong>");
    expect(html).not.toContain("private: sample");
    expect(html).not.toContain("<script>");
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith(html);
    adapter.setRenderMode("source");
    expect(copyAsHtmlCode(view)).toBe(false);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(copy(view)).toBe(source);
  } finally {
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("复制 HTML 代码解析正文及表格选区外的引用链接定义", () => {
  const selection = [
    "[打开指南][guide] 和 [不安全链接][unsafe]",
    "",
    "| 引用 |",
    "| --- |",
    "| [表格内链接][guide] |",
  ].join("\n");
  const source = [
    selection,
    '> [guide]: ../guide.md#topic "参考标题"',
    "[unsafe]: javascript:alert(1)",
    "[unused]: https://example.test/unused",
  ].join("\n\n");
  const { adapter, view } = open(source);
  const writeText = vi.fn(async (_text: string) => {});
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    adapter.setSelection(0, selection.length);
    const expected = dispatchCopy(view.contentDOM).content.get("text/html");
    expect(expected).toContain('<a href="../guide.md#topic" title="参考标题">打开指南</a>');
    expect(expected).toContain(
      '<td><a href="../guide.md#topic" title="参考标题">表格内链接</a></td>',
    );
    expect(expected).not.toContain('href="javascript:');
    expect(expected).not.toContain("example.test/unused");
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
  } finally {
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("复制链接中选中的可见文字时保留链接和嵌套格式", () => {
  const source = [
    "前 [本周会议纪要][共同] 后",
    "前 [**快捷入口**][] 后",
    "前 [值班表] 后",
    '前 [官网入口](https://example.test/direct "官网") 后',
    "前 [空地址]() 后",
    "前 [危险链接](javascript:alert(1)) 和 [普通文字] 后",
    '[共同]: https://example.test/shared "共同链接"',
    "[**快捷入口**]: https://example.test/collapsed",
    "[值班表]: https://example.test/shortcut",
    "[空地址]: https://example.test/unrelated",
  ].join("\n\n");
  const { adapter, view } = open(source);
  const writeText = vi.fn(async (_text: string) => {});
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const cases = [
      ["会议", '<a href="https://example.test/shared" title="共同链接">会议</a>'],
      ["捷入", '<a href="https://example.test/collapsed"><strong>捷入</strong></a>'],
      ["值班", '<a href="https://example.test/shortcut">值班</a>'],
      ["官网", '<a href="https://example.test/direct" title="官网">官网</a>'],
      ["空地", "空地"],
      ["危险", "危险"],
      ["普通", "普通"],
    ] as const;
    for (const [text, html] of cases) {
      const from = source.indexOf(text);
      adapter.setSelection(from, from + text.length);
      expect(copyAsHtmlCode(view)).toBe(true);
      expect(writeText).toHaveBeenLastCalledWith(`<p>${html}</p>\n`);
      const normal = dispatchCopy(view.contentDOM).content;
      expect(normal.get("text/plain")).toBe(text);
      expect(normal.get("text/html")).toBe(`<p>${html}</p>\n`);
    }
    expect(adapter.getValue()).toBe(source);
  } finally {
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("复制 HTML 代码提示空白、限制和剪贴板拒绝，保留输入及选区", async () => {
  const { adapter, view } = open("");
  const writeText = vi.fn(async (_text: string) => {
    throw new Error("denied");
  });
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const oversized = new EditorView({
    doc: "字".repeat(MAX_HTML_LENGTH + 1),
    extensions: [inlineClipboardMode.of(true)],
    parent: document.body,
  });
  try {
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(view.dom.textContent).toContain("没有可复制的 HTML 内容");
    expect(copyAsHtmlCode(oversized)).toBe(true);
    expect(oversized.dom.textContent?.includes("内容过大，无法复制 HTML 代码")).toBe(true);
    expect(writeText).not.toHaveBeenCalled();

    adapter.setValue("待复制内容");
    adapter.setSelection(1, 3);
    const selection = view.state.selection;
    expect(copyAsHtmlCode(view)).toBe(true);
    expect(writeText).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(view.dom.textContent).toContain("请检查剪贴板权限"));
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(adapter.getValue()).toBe("待复制内容");
  } finally {
    oversized.destroy();
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("行内富文本粘贴保留常用格式和表格，并移除脚本与危险链接", () => {
  const { adapter, view } = open("");
  const html = [
    "<h2>标题</h2><p><span style='font-weight:700'>重点</span>",
    "<em>斜体</em><a href='javascript:alert(1)'>站点</a></p>",
    "<script>bad()</script><img src='https://example.test/image.png' alt='图注'>",
    "<table><tr><th>左</th><th>右</th></tr><tr><td>a|b</td><td>第二列</td></tr></table>",
  ].join("");
  expect(paste(view, "不会写入的纯文本", html).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toContain("## 标题\n\n**重点***斜体*站点");
  expect(adapter.getValue()).toContain("| a\\|b | 第二列 |");
  expect(adapter.getValue()).toContain("图注");
  expect(adapter.getValue()).not.toMatch(/javascript:|bad\(|example\.test|不会写入/);
});

it("正文和表格一起富文本复制粘贴时保留列对齐及前后段落", () => {
  const source =
    "前文\n\n| 名称 | 状态 | 数值 |\n| :--- | :---: | ---: |\n| 甲 | **有效** | 7 |\n\n后文";
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const { content } = dispatchCopy(view.contentDOM);
  const html = content.get("text/html")!;
  expect(html).toContain('style="text-align:right"');

  adapter.setValue("");
  adapter.setSelection(0);
  expect(paste(view, content.get("text/plain")!, html).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(source);
});

it("行内复制粘贴保留任务状态、嵌套和格式，纯文本仍复制所见的复选符号", () => {
  const tasks = ["- [X] **已完成**", "- [ ] 待办", "  1. [x] 子任务", "- ☑ 普通文字"].join("\n");
  const { adapter, view } = open(tasks);
  adapter.setSelection(0, tasks.length);
  const { content } = dispatchCopy(view.contentDOM);
  const plain = content.get("text/plain")!;
  const html = content.get("text/html")!;
  expect(plain).toContain("• ☑ 已完成\n• ☐ 待办\n  a. ☑ 子任务\n• ☑ 普通文字");

  adapter.setValue("");
  adapter.setSelection(0);
  expect(paste(view, plain, html).defaultPrevented).toBe(true);
  expect(adapter.getValue()).toBe(
    "-   [x] **已完成**\n-   [ ] 待办\n    1.  [x] 子任务\n-   ☑ 普通文字",
  );
  adapter.undo();
  expect(adapter.getValue()).toBe("");

  clipboardShortcut(view, "V");
  paste(view, plain, html);
  adapter.setSelection(0, adapter.getValue().length);
  expect(copy(view)).toBe(plain);
  expect(view.contentDOM.querySelector(".cm-md-task")).toBeNull();
});

it("粘贴仅还原列表首段开头的 HTML 复选框，普通符号、表单和可疑标记不会变成任务", () => {
  const { adapter, view } = open("");
  const html = [
    '<ul><li><input type="checkbox" checked disabled onclick="neverRun()"><strong>完成</strong>',
    '<ul><li><p><!-- clipboard --><input type="checkbox" disabled> 复核</p></li></ul></li>',
    '<li>正文<input type="checkbox" checked>尾部</li>',
    '<li>☑ 字符</li><li><span data-qn-task="checked">说明</span></li></ul>',
    '<p><input type="checkbox" checked> 红色标签</p>',
  ].join("");
  expect(paste(view, "", html).defaultPrevented).toBe(true);
  const markdown = adapter.getValue();
  expect(markdown).toMatch(/^- +\[x\] \*\*完成\*\*\n/);
  expect(markdown).toMatch(/\n +- +\[ \] 复核/);
  expect(markdown).toContain("正文尾部");
  expect(markdown).toContain("☑ 字符");
  expect(markdown).toContain("说明");
  expect(markdown).toContain("红色标签");
  expect(markdown.match(/\[[x ]\]/g)).toEqual(["[x]", "[ ]"]);
  expect(markdown).not.toMatch(/<input|neverRun/);
});

it("列表里转义或实体编码的方括号不会被复制成任务", () => {
  const source = String.raw`- \[x] 转义
- &#91;x] 实体
- [x] 任务`;
  const html = markdownToClipboardHtml(source);
  expect(html.match(/data-qn-task/g)).toHaveLength(1);
  const pasted = clipboardHtmlToMarkdown(html, document);
  expect(pasted).toContain(String.raw`\[x\] 转义`);
  expect(pasted).toContain(String.raw`\[x\] 实体`);
  expect(pasted).toContain("[x] 任务");
});

it("任务标记与同名引用链接并存时，复制保留复选框和任务内链接", () => {
  const source = "- [x] [打开手册][x]\n\n[x]: https://example.test/guide";
  const html = markdownToClipboardHtml(source);
  expect(clipboardHtmlToMarkdown(html, document)).toBe(
    "-   [x] [打开手册](https://example.test/guide)",
  );
});

it("显式纯文本粘贴不会转成选区链接，行内和源码的只读状态均拦截 URL 粘贴", () => {
  const url = "https://example.test";
  const { adapter, view } = open("选中");
  adapter.setSelection(0, 2);
  clipboardShortcut(view, "V");
  expect(paste(view, url, "<strong>不要加粗</strong>").defaultPrevented).toBe(true);
  expect(view.contentDOM.textContent).toBe(url);
  expect(view.contentDOM.querySelector(".cm-md-link")).toBeNull();
  for (const mode of ["inline", "source"] as const) {
    adapter.setRenderMode(mode);
    adapter.setValue("选中");
    adapter.setSelection(0, 2);
    adapter.setReadOnly(true);
    expect(paste(view, url).defaultPrevented).toBe(true);
    expect(adapter.getValue()).toBe("选中");
    adapter.setReadOnly(false);
  }
});

it("行内按层级显示并复制有序、无序和混合列表，源码模式保留原始标记", () => {
  const source = [
    "3) 父项",
    "   1. 子项一",
    "      1. 孙项一",
    "      1. 孙项二",
    "   1. 子项二",
    "1) 下一项",
    "",
    "- 第一层",
    "  + 第二层",
    "    * 第三层",
    "- 混合列表",
    "  1. 内层有序",
    "- [x] 任务项",
    "",
    "```text",
    "1. 代码示例",
    "```",
  ].join("\n");
  const { adapter, view } = open(source);
  adapter.setSelection(0, source.length);
  const markers = [...view.dom.querySelectorAll(".cm-md-list-marker")];
  expect(markers.map((marker) => marker.textContent)).toEqual([
    "3)",
    "a.",
    "i.",
    "ii.",
    "b.",
    "4)",
    "•",
    "◦",
    "▪",
    "•",
    "a.",
    "•",
  ]);
  expect(copy(view)).toContain(
    "3) 父项\n   a. 子项一\n      i. 孙项一\n      ii. 孙项二\n   b. 子项二\n4) 下一项",
  );
  expect(copy(view)).toContain(
    "• 第一层\n  ◦ 第二层\n    ▪ 第三层\n• 混合列表\n  a. 内层有序\n• ☑ 任务项",
  );
  expect(copy(view)).toContain("1. 代码示例");
  expect(adapter.getValue()).toBe(source);
  adapter.setRenderMode("source");
  expect(view.dom.querySelector(".cm-md-list-marker")).toBeNull();
  expect(copy(view)).toBe(source);
});

it("列表标记在光标编辑时可见原始数字，部分选择不会扩成整枚符号", () => {
  const source = "1. 父项\n   1. 子项一\n   1. 子项二";
  const { adapter, view } = open(source);
  const markerStart = source.lastIndexOf("1.");
  adapter.setSelection(markerStart + 1);
  const line = [...view.dom.querySelectorAll(".cm-line")].at(-1)!;
  expect(line.querySelector(".cm-md-list-marker")).toBeNull();
  expect(copy(view)).toBe("   1. 子项二");
  adapter.setSelection(markerStart + 1, source.length);
  expect(copy(view)).toBe(". 子项二");
  adapter.setSelection(markerStart, source.length);
  expect(copy(view)).toBe("b. 子项二");
});

it("表格单元格的 Ctrl+A 和原生剪贴板事件不被外层编辑器截获", async () => {
  const source = "# 标题\n\n| 名称 | 数量 |\n| --- | --- |\n| 无线耳机 | 1 |";
  const { view, adapter } = open(source);
  adapter.setSelection(0, 4);
  await vi.waitFor(() => expect(view.dom.querySelector(".cm-table-cell")).not.toBeNull());
  const cell = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]')!;
  cell.focus();
  cell.setSelectionRange(2, 4);

  const selectAll = new KeyboardEvent("keydown", {
    key: "a",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  cell.dispatchEvent(selectAll);
  expect(selectAll.defaultPrevented).toBe(false);
  expect(dispatchCopy(cell).event.defaultPrevented).toBe(false);
  expect(cell.value.slice(cell.selectionStart, cell.selectionEnd)).toBe("耳机");
  expect(adapter.getValue()).toBe(source);

  cell.value = "新无线耳机";
  cell.setSelectionRange(3, 5, "backward");
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => {
    const updated = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]')!;
    expect(updated).not.toBe(cell);
    expect(document.activeElement).toBe(updated);
    expect(updated.value.slice(updated.selectionStart, updated.selectionEnd)).toBe("耳机");
    expect(updated.selectionDirection).toBe("backward");
  });
});

it("表格复制按钮覆盖完整表格、当前行和当前列，包含可见的待提交内容", async () => {
  const rows = Array.from({ length: 102 }, (_, index) => `| 行${index} | ${index} |`);
  const source = ["| 名称 | 数量 |", "| --- | --- |", ...rows].join("\n");
  const { view, adapter } = open(source);
  await vi.waitFor(() => expect(view.dom.querySelector(".cm-table-cell")).not.toBeNull());
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const cell = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="2"]')!;
  cell.focus();
  cell.value = "当前编辑";

  const clickCopy = (label: string) =>
    view.dom.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
  clickCopy("复制当前行");
  clickCopy("复制当前列");
  clickCopy("复制表格");
  expect(writeText).toHaveBeenNthCalledWith(1, "当前编辑\t1");
  expect(writeText).toHaveBeenNthCalledWith(
    2,
    ["名称", "行0", "当前编辑", ...rows.slice(2).map((_, index) => `行${index + 2}`)].join("\n"),
  );
  const wholeTable = writeText.mock.calls[2]?.[0] as string;
  expect(wholeTable.split("\n")).toHaveLength(103);
  expect(wholeTable).toContain("名称\t数量\n行0\t0\n当前编辑\t1");
  expect(wholeTable).toMatch(/\n行101\t101$/);
  expect(adapter.getValue()).toBe(source);
  await Promise.resolve();
});

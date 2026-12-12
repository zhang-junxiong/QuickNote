// @vitest-environment jsdom

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  createEditorExtensions,
  type EditorAdapter,
  type EditorNavigationPosition,
} from "@/features/editor/editor-adapter";
import {
  findLinkAt,
  isExternalAttachmentLink,
  isExternalLocalLink,
  isExternalMarkdownLink,
  isOutboundWorkspaceMarkdownLink,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  resolveWorkspaceMarkdownLink,
} from "@/features/editor/markdown/link-utils";
import type { EditorLinkRequest } from "@/features/editor/markdown/link-picker-edit";
import { renderTableInline } from "@/features/editor/markdown/table-inline";
import { renderDocumentBody } from "@/features/export/document-export";
import {
  decodeDocumentFragment,
  describeDocumentHeadings,
  documentAnchorPosition,
  documentHeadingAnchors,
  documentHeadings,
} from "@/features/notes/document-outline";

let editor: EditorAdapter | undefined;
const nativeRangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!nativeRangeRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!nativeRangeRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

it("labels same-name headings by section and supports headings without a valid link slug", () => {
  const source = "# 甲\n\n## 同名\n\n# 乙\n\n## 同名\n\n## 🛠\n\n```md\n## 同名\n```";
  const rows = describeDocumentHeadings(documentHeadings(source));
  expect(
    rows.filter((row) => row.label === "同名").map((row) => [row.position, row.context]),
  ).toEqual([
    [source.indexOf("## 同名"), "甲 › 第 1 处"],
    [source.indexOf("## 同名", source.indexOf("# 乙")), "乙 › 第 2 处"],
  ]);
  expect(rows.at(-1)).toEqual({
    label: "🛠",
    position: source.indexOf("## 🛠"),
    level: 2,
    context: "乙",
  });
  expect(documentHeadingAnchors(source).has(source.indexOf("## 🛠"))).toBe(false);
});

it("quick heading jump records the draft and native table selection before the modal takes focus", async () => {
  const source = "# 起点\n\n| 草稿 |\n| --- |\n| 原值 |\n\n# 目标";
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = (editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    onAnchorNavigated,
  }));
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = parent.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "  甲|乙草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(2, 5, "backward");
  const navigation = adapter.prepareHeadingNavigation()!;
  expect(navigation.markdown).toBe(source.replace("原值", "  甲\\|乙草稿"));
  const dialogInput = document.body.appendChild(document.createElement("input"));
  dialogInput.focus();
  const heading = navigation.markdown.indexOf("# 目标");
  expect(navigation.jump(heading)).toBe(true);
  expect(view.state.selection.main.head).toBe(heading + "# ".length);
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
  expect(adapter.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  await vi.waitFor(() => {
    const restored = parent.querySelector<HTMLTextAreaElement>(selector)!;
    expect(view.root.activeElement).toBe(restored);
    expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection]).toEqual([
      0,
      3,
      "backward",
    ]);
  });
  const stale = adapter.prepareHeadingNavigation()!;
  adapter.setValue("# 外部版本");
  expect(stale.jump(0)).toBe(false);
  expect(stale.restoreFocus()).toBe(false);
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
});

it("快速定位从隐藏的窄窗口面板开始时，在显示编辑器后才记录阅读位置", () => {
  const source = "# 起点\n\n保留的阅读位置\n\n## 目标\n\n目标正文";
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = (editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    onAnchorNavigated,
  }));
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const hiddenScroll = view.scrollSnapshot();
  const visibleScroll = view.scrollSnapshot();
  let editorVisible = false;
  const scrollSnapshot = vi
    .spyOn(view, "scrollSnapshot")
    .mockImplementation(() => (editorVisible ? visibleScroll : hiddenScroll));

  const navigation = adapter.prepareHeadingNavigation(true)!;
  expect(navigation.markdown).toBe(source);
  expect(scrollSnapshot).not.toHaveBeenCalled();

  editorVisible = true;
  const target = source.indexOf("## 目标");
  expect(navigation.jump(target)).toBe(true);
  expect(view.state.selection.main.head).toBe(target + "## ".length);
  expect(scrollSnapshot).toHaveBeenCalledOnce();
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
  expect(onAnchorNavigated.mock.calls[0]?.[0].scroll).toBe(visibleScroll);
});

it.each([
  ["# **样机首跑前** 故障排查", "样"],
  ["  ### **样机首跑前** ###", "样"],
  ["**样机首跑前**\n====", "样"],
  ["## [**设备**](https://example.org)", "设"],
  ["# [设备][手册]\n\n[手册]: handbook.md", "设"],
  ["# \\#样机", "\\#"],
])("筛选标题后直接输入会写入标题文字，源码模式仍定位到原文开头：%s", (source, first) => {
  editor = createCodeMirrorAdapter({ parent: document.body, initial: source });
  const heading = documentHeadings(source)[0]!;
  expect(editor.prepareHeadingNavigation()!.jump(heading.position)).toBe(true);
  expect(editor.getSelection()?.from).toBe(source.indexOf(first));
  editor.insertText("新");
  expect(editor.getValue()).toBe(source.replace(first, "新" + first));
  editor.setRenderMode("source");
  expect(editor.prepareHeadingNavigation()!.jump(heading.position)).toBe(true);
  expect(editor.getSelection()?.from).toBe(heading.position);
});

it("按源码行列预览时不改变选区，确认后按字形定位并记录原位置", () => {
  const graph = "👨‍👩‍👧‍👦";
  const source = `起点\n\n甲${graph}e\u0301乙\n结尾`;
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = (editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    mode: "source",
    onAnchorNavigated,
  }));
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  view.dispatch({ selection: { anchor: 2, head: 0 } });
  view.focus();
  const context = adapter.prepareCommandContext()!;
  expect(context.lineCount).toBe(4);
  context.previewLine({ line: 3, column: 4 });
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([2, 0]);
  expect(onAnchorNavigated).not.toHaveBeenCalled();
  expect(context.jumpToLine({ line: 5 })).toBe(false);
  expect(context.jumpToLine({ line: 3, column: 4 })).toBe(true);
  expect(view.state.selection.main.head).toBe(source.indexOf("乙"));
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
  expect(adapter.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([2, 0]);
  expect(adapter.prepareCommandContext()!.jumpToLine({ line: 3, column: 99 })).toBe(true);
  expect(view.state.selection.main.head).toBe(view.state.doc.line(3).to);
  expect(adapter.getValue()).toBe(source);
});

it("命令面板预览与取消后重绘前的标签快照仍保存原滚动位置", async () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = (editor = createCodeMirrorAdapter({ parent, initial: "原文\n\n# 目标" }));
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const original = view.scrollSnapshot();
  const preview = view.scrollSnapshot();
  const snapshot = vi.spyOn(view, "scrollSnapshot").mockReturnValue(original);
  view.focus();
  const context = adapter.prepareCommandContext()!;
  snapshot.mockReturnValue(preview);
  context.previewLine({ line: 3 });
  expect(adapter.capturePosition().scroll).toBe(original);
  context.cancelPreview();
  expect(adapter.capturePosition().scroll).toBe(original);
  await vi.waitFor(() => expect(adapter.capturePosition().scroll).toBe(preview));
  expect(adapter.getValue()).toBe("原文\n\n# 目标");
});

it("resolves Unicode, formatted, repeated and Setext headings with normalized offsets", () => {
  const content = [
    "# 总览",
    "",
    "## **故障** 排查：`Audio` &amp; [蓝牙](details.md)",
    "正文",
    "",
    "### **故障** 排查：`Audio` &amp; [蓝牙](another.md)",
    "",
    "Setext 标题",
    "----",
    "",
    "```md",
    "# 不参与链接",
    "```",
  ].join("\r\n");
  const normalized = content.replace(/\r\n/g, "\n");
  const headingName = decodeDocumentFragment(
    "%E6%95%85%E9%9A%9C-%E6%8E%92%E6%9F%A5audio-%E8%93%9D%E7%89%99",
  )!;
  expect(documentHeadings(content)[1]?.text).toBe("故障 排查：Audio & 蓝牙");
  expect(documentAnchorPosition(content, headingName)).toBe(normalized.indexOf("## **故障**"));
  expect(documentAnchorPosition(content, headingName + "-1")).toBe(
    normalized.indexOf("## **故障**"),
  );
  expect(documentAnchorPosition(content, headingName + "-2")).toBe(
    normalized.indexOf("### **故障**"),
  );
  expect(documentAnchorPosition(content, "setext-标题")).toBe(normalized.indexOf("Setext"));
  expect(documentAnchorPosition(content, "不参与链接")).toBeNull();
});

it("reads named anchors as text only and skips tags inside code or comments", () => {
  const source = [
    "`<a id='inline'></a>`",
    "",
    "<!-- <a id='comment'></a> -->",
    "",
    "<a title=\"fake id='bad'\" id='自定义 位置'></a>",
    "<a name=other></a>",
  ].join("\n");
  expect(documentAnchorPosition(source, decodeDocumentFragment("自定义%20位置")!)).toBe(
    source.indexOf("<a title="),
  );
  expect(documentAnchorPosition(source, "other")).toBe(source.indexOf("<a name="));
  expect(documentAnchorPosition(source, "inline")).toBeNull();
  expect(documentAnchorPosition(source, "comment")).toBeNull();
  expect(documentAnchorPosition(source, "bad")).toBeNull();
  expect(decodeDocumentFragment("%FF")).toBeNull();
});

it("recognizes README fragments with repeated spaces and displays literal code in headings", () => {
  const source = [
    "# 使用  **Markdown**  [API](guide.md)",
    "",
    "# 配置 `a&amp;b` 和 &amp; 路径",
    "",
    "# 符号 `\\_原文\\_`",
  ].join("\r\n");
  const normalized = source.replace(/\r\n/g, "\n");
  const copied = [...documentHeadingAnchors(source).values()].map(decodeURIComponent);
  expect(copied).toEqual(["#使用-markdown-api", "#配置-ab-和-路径", "#符号-_原文_"]);
  expect(documentHeadings(source).map(({ text }) => text)).toEqual([
    "使用 Markdown API",
    "配置 a&amp;b 和 & 路径",
    "符号 \\_原文\\_",
  ]);
  expect(documentAnchorPosition(source, "使用--markdown--api")).toBe(0);
  expect(documentAnchorPosition(source, "配置-aampb-和--路径")).toBe(normalized.indexOf("# 配置"));
  expect(documentAnchorPosition(source, "配置-ab-和-路径")).toBe(normalized.indexOf("# 配置"));

  const fragment = encodeURIComponent("使用--markdown--api");
  const target = resolveWorkspaceMarkdownLink(
    "手册/README.md",
    `../资料/参考%20说明.md#${fragment}`,
  )!;
  expect(target.relativePath).toBe("资料/参考 说明.md");
  editor = createCodeMirrorAdapter({ parent: document.body, initial: source });
  editor.setSelection(normalized.length);
  expect(editor.jumpToAnchor(target.fragment!)).toBe(true);
  expect(editor.getSelection()).toEqual({ from: 2, to: 2 });
  expect(editor.getSourceValue()).toBe(source);
});

it("keeps named anchors and existing duplicate heading addresses ahead of README aliases", () => {
  const source = [
    "<a id='a--b'></a>",
    "",
    "# A  B",
    "",
    "# 示例",
    "",
    "# 示例",
    "",
    "# A--C",
    "",
    "# A  C",
    "",
    "# D  E",
    "",
    "# D  E",
  ].join("\n");
  expect(documentAnchorPosition(source, "a--b")).toBe(0);
  expect(documentAnchorPosition(source, "a-b")).toBe(source.indexOf("# A  B"));
  expect(documentAnchorPosition(source, "示例-1")).toBe(source.indexOf("# 示例"));
  expect(documentAnchorPosition(source, "示例-2")).toBe(source.lastIndexOf("# 示例"));
  expect(documentAnchorPosition(source, "a--c")).toBe(source.indexOf("# A--C"));
  expect(documentAnchorPosition(source, "d--e")).toBeNull();
});

it.each(["html", "reference"] as const)(
  "%s maps README fragments to the existing heading IDs without modifying the Markdown",
  async (format) => {
    const markdown = [
      "# 使用  **Markdown**  API",
      "",
      "# 配置 `a&amp;b`",
      "",
      "[空格](#使用--markdown--api) [代码](./README.md#配置-aampb) [旧地址](#配置-ab)",
    ].join("\n");
    const body = await renderDocumentBody({ markdown, format, notePath: "手册/README.md" });
    const doc = new DOMParser().parseFromString(body, "text/html");
    const ids = [...doc.querySelectorAll("h1")].map((node) => node.id);
    expect(ids).toEqual(["使用-markdown-api", "配置-ab"]);
    expect(doc.querySelector("code")?.textContent).toBe("a&amp;b");
    const targets = [...doc.querySelectorAll("a")].map((a) => decodeURIComponent(a.hash.slice(1)));
    expect(targets).toEqual([ids[0], ids[1], ids[1]]);
  },
);

it("every copied heading fragment round-trips despite duplicate and explicit anchor collisions", () => {
  const content = [
    "<a id='标题'></a>",
    "",
    "# 标题",
    "",
    "## 标题",
    "",
    "## 标题-1",
    "",
    "## 只出现一次",
  ].join("\n");
  const headings = documentHeadings(content);
  const aliases = documentHeadingAnchors(content);
  expect([...aliases.values()].map((alias) => decodeURIComponent(alias))).toEqual([
    "#标题-2",
    "#标题-3",
    "#标题-1",
    "#只出现一次",
  ]);
  for (const heading of headings) {
    const address = aliases.get(heading.position)!;
    expect(documentAnchorPosition(content, decodeDocumentFragment(address.slice(1))!)).toBe(
      heading.position,
    );
  }
});

it("normalizes relative Markdown destinations and separates escaped filename # from the fragment", () => {
  expect(
    resolveWorkspaceMarkdownLink(
      "Inbox/当前.md",
      "../%E8%B5%84%E6%96%99/A%23B%20清单.markdown#章节",
    ),
  ).toEqual({ relativePath: "资料/A#B 清单.markdown", fragment: "章节" });
  expect(resolveWorkspaceMarkdownLink("当前.md", "./资料.md")).toEqual({
    relativePath: "资料.md",
    fragment: null,
  });
  for (const url of [
    "../../outside.md",
    "%2e%2e/%2e%2e/confidential.md",
    "https://example.test",
    "file:///C:/Windows/local.md",
    "C:/outside.md",
    "//server/share/note.md",
    "n%2Fbad.md",
    "n%5Cbad.md",
    "n.md%3Aother.md",
    "../.git/secret.md",
    "../.quicknote /private.md",
    "../.quicknote-wiki/metadata/secret.md",
    "run.exe",
    "bad%ZZ.md",
  ]) {
    expect(resolveWorkspaceMarkdownLink("Inbox/当前.md", url), url).toBeNull();
  }
});

it("extracts reference, naked URL and autolink destinations without confusing code", () => {
  const source = [
    "[点击这里][手册] [手册][] [手册] `[代码][手册]`",
    "",
    '[手册]: <资料/A%23B%20清单.markdown#章节> "可选标题"',
    "",
    "<dev@example.test> https://example.test/roadmap",
  ].join("\n");
  const state = EditorState.create({ doc: source, extensions: createEditorExtensions() });
  expect(findLinkAt(state, source.indexOf("点击这里"))?.url).toBe(
    "资料/A%23B%20清单.markdown#章节",
  );
  expect(findLinkAt(state, source.indexOf("[手册][]") + 1)?.url).toBe(
    "资料/A%23B%20清单.markdown#章节",
  );
  expect(findLinkAt(state, source.indexOf("代码"))).toBeNull();
  expect(findLinkAt(state, source.indexOf("dev@"))?.url).toBe("mailto:dev@example.test");
  expect(findLinkAt(state, source.indexOf("roadmap"))?.url).toBe("https://example.test/roadmap");
});

it("accepts an omitted note suffix only for an ordinary workspace-relative path", () => {
  const note = "Inbox/当前.md";
  const href = "../资料/手册%20%231#检查";
  expect(resolveWorkspaceDocumentLink(note, href)).toEqual({
    relativePath: "资料/手册 #1",
    fragment: "检查",
    inferMarkdownExtension: true,
  });
  expect(resolveWorkspaceDocumentLink(note, "../资料/手册.markdown#检查")).toEqual({
    relativePath: "资料/手册.markdown",
    fragment: "检查",
    inferMarkdownExtension: false,
  });
  expect(resolveWorkspaceMarkdownLink(note, href)).toBeNull();
  for (const invalid of [
    "../../outside",
    "../%2egit/secret",
    "../.quicknote-wiki/hidden",
    "../目录/%2e",
    "目录/%2E%2e",
    "目录/",
    "file:///D:/外部",
    "//server/share/file",
    "a%5cb",
    "a%2fb",
    "a%00b",
    "a%zz",
    "report.%65xe",
    "手册?query",
  ]) {
    expect(resolveWorkspaceDocumentLink(note, invalid), invalid).toBeNull();
  }
});

it("classifies supported attachments without confusing filename escapes and fragments", () => {
  const note = "Inbox/当前.md";
  expect(resolveWorkspaceAttachmentLink(note, "../%E8%B5%84%E6%96%99/A%23B%20清单.PDF")).toEqual({
    relativePath: "资料/A#B 清单.PDF",
  });
  for (const extension of [
    "pdf",
    "txt",
    "csv",
    "docx",
    "xlsx",
    "pptx",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "mp3",
    "wav",
    "flac",
    "mp4",
    "webm",
  ]) {
    expect(resolveWorkspaceAttachmentLink(note, "./附件." + extension)).toEqual({
      relativePath: "Inbox/附件." + extension,
    });
  }
  for (const href of [
    "report.pdf#page=2",
    "report.pdf#",
    "report.pdf?query",
    "report.pdf/%2e",
    "report.pdf/folder/..",
    "folder/",
    "report.md",
    "report",
    "report.pdf.exe",
    "report.lnk",
    "report.docm",
    "report.svg",
    "report.html",
    "report.url",
    "report.pdf%3Aalternate.pdf",
    "bad%7F.pdf",
    "bad%ZZ.txt",
    "n%2Fbad.pdf",
    "n%5Cbad.pdf",
    "report.pdf\n",
    "../../outside.pdf",
    "%2E%2E/%2E%2E/outside.pdf",
    "../.quicknote/secret.txt",
    "../.hidden/secret.txt",
    "../LoGs/secret.txt",
    "../COM¹/report.pdf",
    "../NUL.pdf",
    "file:///C:/outside.pdf",
    "C:/outside.pdf",
    "/outside.pdf",
    "//server/share/note.pdf",
    "https://example.test/remote.pdf",
  ]) {
    expect(resolveWorkspaceAttachmentLink(note, href), href).toBeNull();
  }
  expect(resolveWorkspaceAttachmentLink("C:/Inbox/外部.md", "./附件.pdf")).toBeNull();
  expect(resolveWorkspaceAttachmentLink("/Inbox/外部.md", "./附件.pdf")).toBeNull();
  expect(resolveWorkspaceAttachmentLink("//server/Inbox/外部.md", "./附件.pdf")).toBeNull();
  expect(resolveWorkspaceAttachmentLink("Cache/隐藏.md", "../附件.pdf")).toBeNull();
});

it("passes workspace attachment links from prose and table previews to the existing open route", async () => {
  const pdf = "../Files/A%23B%20Guide.PDF";
  const image = "../Files/picture.png";
  const source = [
    `前文 [PDF](${pdf}) [程序](../Files/run.exe)`,
    "",
    "| 文件 |",
    "| --- |",
    "| [图片][capture] [网页文件](../Files/local.html) |",
    "",
    `[capture]: ${image}`,
  ].join("\n");
  const onOpenLink = vi.fn();
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "Inbox/Main.md",
    onOpenLink,
  });
  const prose = parent.querySelector<HTMLElement>(`.cm-line [data-href="${pdf}"]`)!;
  expect(prose.classList.contains("cm-md-link-danger")).toBe(false);
  expect(parent.querySelector('.cm-md-link-danger[data-href="../Files/run.exe"]')).not.toBeNull();
  prose.dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true }));
  const cell = await vi.waitFor(() => {
    const link = parent.querySelector<HTMLElement>(`.cm-table-cell-preview [data-href="${image}"]`);
    expect(link).not.toBeNull();
    return link!;
  });
  cell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(onOpenLink.mock.calls).toEqual([[pdf], [image]]);
  expect(
    parent.querySelector('.cm-table-cell-preview [data-href="../Files/local.html"]'),
  ).toBeNull();
  expect(editor.getValue()).toBe(source);
});

it("exposes valid extensionless links in prose and table previews to click and keyboard navigation", async () => {
  const source = [
    "前文 [正文跳转](../Docs/Guide#Install)",
    "",
    "| 说明 |",
    "| --- |",
    "| [表格跳转][guide] [可执行文件](../../Outside.exe) |",
    "",
    "[guide]: ../Docs/Guide#Install",
  ].join("\n");
  const onOpenLink = vi.fn();
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "Inbox/Main.md",
    onOpenLink,
  });
  const prose = parent.querySelector<HTMLElement>('.cm-line [data-href="../Docs/Guide#Install"]');
  expect(prose).not.toBeNull();
  expect(prose?.classList.contains("cm-md-link-danger")).toBe(false);
  prose?.dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true }));

  const cell = await vi.waitFor(() => {
    const link = parent.querySelector<HTMLElement>(
      '.cm-table-cell-preview [data-href="../Docs/Guide#Install"]',
    );
    expect(link).not.toBeNull();
    return link!;
  });
  cell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(onOpenLink.mock.calls).toEqual([["../Docs/Guide#Install"], ["../Docs/Guide#Install"]]);
  expect(parent.querySelector('.cm-table-cell-preview [data-href="../../Outside.exe"]')).toBeNull();
  expect(editor.getValue()).toBe(source);
});

it("recognizes external relative Markdown paths and rejects ambiguous or nonlocal path syntax", () => {
  const from = "D:\\资料\\章节\\当前.markdown";
  expect(isExternalMarkdownLink(from, "../目标%20%23.md#安装")).toBe(true);
  expect(isExternalMarkdownLink(from, "./下一步#")).toBe(true);
  expect(isExternalMarkdownLink("Inbox/当前.md", "../目标.md")).toBe(false);
  for (const href of [
    "/目标.md",
    "//server/share/目标.md",
    "C:/目标.md",
    "file:///目标.md",
    "a%2F目标.md",
    "%2e%2e/目标.md",
    ".git/目标.md",
    "CON.md",
    "坏%FF.md",
    "目标.md%20",
    "说明.pdf",
  ]) {
    expect(isExternalMarkdownLink(from, href), href).toBe(false);
  }
});

it("activates external links in prose and table previews without changing the editing buffer", async () => {
  const href = "../Docs/Guide%20%23.md#Install";
  const short = "../Docs/Guide#Install";
  const source = [
    `跳转 [正文](${href})`,
    "",
    "| 操作 |",
    "| --- |",
    `| [表格](${short}) [非法](%2e%2e/local.md) |`,
  ].join("\n");
  const parent = document.body.appendChild(document.createElement("div"));
  const onOpenLink = vi.fn();
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "D:/Docs/Examples/Main.md",
    onOpenLink,
  });
  const prose = parent.querySelector<HTMLElement>(`.cm-line [data-href="${href}"]`)!;
  expect(prose.classList.contains("cm-md-link-danger")).toBe(false);
  prose.dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true }));
  const table = await vi.waitFor(() => {
    const link = parent.querySelector<HTMLElement>(`.cm-table-cell-preview [data-href="${short}"]`);
    expect(link).not.toBeNull();
    return link!;
  });
  table.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(onOpenLink.mock.calls).toEqual([[href], [short]]);
  expect(parent.querySelector('.cm-table-cell-preview [data-href="%2e%2e/local.md"]')).toBeNull();
  expect(editor.getValue()).toBe(source);
});

it("recognizes only ordinary Markdown paths that climb above the workspace", () => {
  const from = "Inbox/当前.md";
  for (const href of ["../../清单%20%23.markdown#准备", "../../手册#", ".././../清单.md"]) {
    expect(isOutboundWorkspaceMarkdownLink(from, href), href).toBe(true);
    expect(resolveWorkspaceDocumentLink(from, href), href).toBeNull();
  }
  for (const href of [
    "#/section",
    "../库内.md",
    "../../outside.pdf",
    "../%2e%2e/清单.md",
    "../../.git/config.md",
    "../../CON.md",
    "../../dir%2Ftext.md",
    "../../坏%FF.md",
    "../../清单.md#%00",
    "../../清单.md#%ZZ",
    "C:/outside.md",
    "file:///outside.md",
  ]) {
    expect(isOutboundWorkspaceMarkdownLink(from, href), href).toBe(false);
  }
  expect(isOutboundWorkspaceMarkdownLink("D:/Docs/当前.md", "../目标.md")).toBe(false);
});

it("routes a workspace outbound link from rendered prose and keeps table clipboard links scoped", () => {
  const notePath = "Inbox/当前.md";
  const href = "../../Docs/Guide%20%23.md#Install";
  const source = `开头\n\n跳到 [指南](${href})\n`;
  const parent = document.body.appendChild(document.createElement("div"));
  const onOpenLink = vi.fn();
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath,
    onOpenLink,
    onAnchorNavigated: vi.fn(),
  });
  const prose = parent.querySelector<HTMLElement>(".cm-md-link[data-href]")!;
  expect(prose.dataset.href).toBe(href);
  expect(prose.classList.contains("cm-md-link-danger")).toBe(false);
  prose.dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true }));
  expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(href, expect.any(Object));
  const cell = `[指南](${href})`;
  expect(
    renderTableInline(document, cell, {}, false, notePath).fragment.querySelector("a")?.dataset
      .href,
  ).toBe(href);
  const tableCopy = renderTableInline(document, cell, {}, true, notePath);
  expect(tableCopy.fragment.querySelector("a")).toBeNull();
  expect(tableCopy.text).toBe("指南");
  expect(editor.getValue()).toBe(source);
});

it.each([
  { notePath: "D:/测试/当前.md", href: "Next.md#section" },
  { notePath: "Inbox/当前.md", href: "../../Docs/Next.md#section" },
])(
  "captures the table draft and reverse selection when $notePath opens another document",
  async ({ notePath, href }) => {
    const source = `| 说明 |\n| --- |\n| [目标](${href}) |\n`;
    const parent = document.body.appendChild(document.createElement("div"));
    const onOpenLink = vi.fn<(url: string, origin?: EditorNavigationPosition) => void>();
    const onAnchorNavigated = vi.fn();
    const adapter = (editor = createCodeMirrorAdapter({
      parent,
      initial: source,
      notePath,
      ...(notePath.startsWith("D:/") ? { externalDocumentId: "external-reading-fixture" } : {}),
      onOpenLink,
      onAnchorNavigated,
    }));
    const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
    const cell = await vi.waitFor(() => {
      const input = parent.querySelector<HTMLTextAreaElement>(selector);
      expect(input).not.toBeNull();
      return input!;
    });
    cell.focus();
    cell.value += " 草稿";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
    cell.setSelectionRange(1, 3, "backward");
    cell.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onOpenLink).toHaveBeenCalledOnce();
    const [address, origin] = onOpenLink.mock.calls[0]!;
    expect(address).toBe(href);
    expect(origin?.tableCell?.focus).toEqual({
      kind: "cell",
      from: 1,
      to: 3,
      direction: "backward",
    });
    expect(adapter.getValue()).toContain(`(${href}) 草稿`);
    expect(onAnchorNavigated).not.toHaveBeenCalled();
    expect(adapter.restoreNavigationPosition(origin!)).toBe(true);
    await vi.waitFor(() => {
      const restored = parent.querySelector<HTMLTextAreaElement>(selector)!;
      expect(document.activeElement).toBe(restored);
      expect(restored.value.slice(restored.selectionStart, restored.selectionEnd)).toBe("目标");
      expect(restored.selectionDirection).toBe("backward");
    });
  },
);

it("classifies external attachments without interpreting fragments, queries or encoded separators", () => {
  const note = "D:\\资料\\当前.markdown";
  const encoded = "./资料/" + encodeURIComponent("复核 #100%.PDF");
  for (const href of [encoded, "report.pdf", "assets/media/video.webm"]) {
    expect(isExternalAttachmentLink(note, href), href).toBe(true);
    expect(isExternalLocalLink(note, href), href).toBe(true);
  }
  expect(isExternalLocalLink(note, "../另一个.md#验收")).toBe(true);
  expect(isExternalAttachmentLink(note, "../另一个.md#验收")).toBe(false);
  expect(isExternalAttachmentLink("Inbox/当前.md", encoded)).toBe(false);
  for (const href of [
    "../资料/复核.pdf",
    "资料/../复核.pdf",
    "资料/%2e%2e/复核.pdf",
    "././复核.pdf",
    "资料/./复核.pdf",
    "资料/%2e/复核.pdf",
    "资料%2f复核.pdf",
    "资料%5c复核.pdf",
    "资料//复核.pdf",
    "复核%xx.pdf",
    "复核%FF.pdf",
    "复核%00.pdf",
    "复核%3f.pdf",
    "复核.pdf#",
    "复核.pdf#page=2",
    "复核.pdf?q=1",
    "复核.pdf%3aother.pdf",
    "/复核.pdf",
    "//server/share/复核.pdf",
    "D:/复核.pdf",
    "file:///D:/复核.pdf",
    "https://example.invalid/复核.pdf",
    "cache/复核.pdf",
    ".private/复核.pdf",
    "COM¹/复核.pdf",
    "复核.pdf.exe",
    "复核.lnk",
  ]) {
    expect(isExternalAttachmentLink(note, href), href).toBe(false);
    expect(isExternalLocalLink(note, href), href).toBe(false);
  }
});

it("activates an encoded external PDF from prose and a referenced local audio file from a table", async () => {
  const pdf = "./assets/" + encodeURIComponent("报告 #100%.PDF");
  const audio = "assets/" + encodeURIComponent("录音 #10%.wav");
  const source = [
    "前文 [报告](" + pdf + ") [越界](../outside.pdf)",
    "",
    "| 附件 |",
    "| --- |",
    "| [录音][audio] [非法](assets%2fprivate.pdf) |",
    "",
    "[audio]: " + audio,
  ].join("\n");
  const parent = document.body.appendChild(document.createElement("div"));
  const onOpenLink = vi.fn();
  const onAnchorNavigated = vi.fn();
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "D:/测试/当前.md",
    externalDocumentId: "external-attachment-fixture",
    onOpenLink,
    onAnchorNavigated,
  });

  const prose = [...parent.querySelectorAll<HTMLElement>(".cm-line [data-href]")].find(
    ({ dataset }) => dataset.href === pdf,
  );
  expect(prose).toBeDefined();
  expect(prose?.classList.contains("cm-md-link-danger")).toBe(false);
  expect(parent.querySelector('.cm-md-link-danger[data-href="../outside.pdf"]')).not.toBeNull();
  prose?.dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true }));
  const table = await vi.waitFor(() => {
    const link = [
      ...parent.querySelectorAll<HTMLElement>(".cm-table-cell-preview [data-href]"),
    ].find(({ dataset }) => dataset.href === audio);
    expect(link).toBeDefined();
    return link!;
  });
  table.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(onOpenLink.mock.calls).toEqual([[pdf], [audio]]);
  expect(onAnchorNavigated).not.toHaveBeenCalled();
  expect(
    parent.querySelector('.cm-table-cell-preview [data-href="assets%2fprivate.pdf"]'),
  ).toBeNull();
  expect(editor.getValue()).toBe(source);
});

it("applies external picker targets through the same body and table Ctrl+K paths", async () => {
  const source = "# 验收\n\n使用正文\n\n| 项目 |\n| --- |\n| 表格备注 |";
  const parent = document.body.appendChild(document.createElement("div"));
  const onLinkPicker = vi.fn<(request: EditorLinkRequest) => void>();
  const adapter = (editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "D:/测试/原稿.md",
    onLinkPicker,
  }));
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const requestLink = (target: HTMLElement) => {
    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    return onLinkPicker.mock.lastCall![0];
  };
  const text = source.indexOf("正文");
  adapter.setSelection(text, text + 2);
  const body = requestLink(view.contentDOM);
  expect(body.markdown).toBe(source);
  expect(body.apply(body.text, "../cache/私有.md")).toBe(false);
  expect(adapter.getValue()).toBe(source);
  const fragment = "#" + encodeURIComponent("验收");
  expect(body.apply(body.text, fragment)).toBe(true);
  const withBody = source.replace("正文", `[正文](${fragment})`);
  expect(adapter.getValue()).toBe(withBody);

  const cell = await vi.waitFor(() => {
    const input = parent.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.setSelectionRange(0, 2, "backward");
  const table = requestLink(cell);
  expect(table.markdown).toBe(withBody);
  expect(table.apply(table.text, "../资料/原稿.pdf")).toBe(false);
  expect(adapter.getValue()).toBe(withBody);
  const relative = "../资料/验收%20%23.markdown#检查";
  expect(table.apply(table.text, relative)).toBe(true);
  expect(adapter.getValue()).toBe(withBody.replace("表格", `[表格](${relative})`));
  expect(onLinkPicker).toHaveBeenCalledTimes(2);
});

it("Ctrl+click jumps without changing Markdown, handles an invalid anchor, and forwards web links", () => {
  const source = "前文 [去目标](#目标)\n\n## 目标\n\n正文";
  const onOpenLink = vi.fn();
  const onLinkError = vi.fn();
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    onOpenLink,
    onLinkError,
    onAnchorNavigated,
  });
  editor.setSelection(2, 0);
  const link = parent.querySelector<HTMLElement>('[data-href="#目标"]')!;
  expect(link.classList.contains("cm-md-link-danger")).toBe(false);
  const event = new MouseEvent("mousedown", { ctrlKey: true, bubbles: true, cancelable: true });
  link.dispatchEvent(event);
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  expect(event.defaultPrevented).toBe(true);
  expect(view.state.selection.main.head).toBe(source.indexOf("## 目标") + "## ".length);
  expect(editor.getValue()).toBe(source);
  expect(onOpenLink).not.toHaveBeenCalled();
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  expect(editor.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([2, 0]);
  expect(editor.jumpToAnchor("目标")).toBe(true);
  editor.activateLink("#目标");
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  editor.setReadOnly(true);
  editor.setSelection(0);
  editor.activateLink("#目标");
  expect(editor.navigateToPosition(source.indexOf("## 目标"))).toBe(false);
  expect(view.state.selection.main.head).toBe(0);
  expect(editor.jumpToAnchor("目标")).toBe(true);
  expect(editor.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([2, 0]);
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  expect(editor.jumpToAnchor("%FF")).toBe(false);
  expect(onLinkError).toHaveBeenLastCalledWith("链接中的锚点编码无效");
  expect(editor.jumpToAnchor("不存在")).toBe(false);
  expect(onLinkError).toHaveBeenLastCalledWith("未找到标题或锚点：不存在");
  editor.activateLink("https://example.test");
  expect(onOpenLink).toHaveBeenCalledWith("https://example.test");
  expect(onAnchorNavigated).toHaveBeenCalledTimes(1);
  editor.setReadOnly(true, true);
  editor.activateLink("#目标");
  expect(onAnchorNavigated).toHaveBeenCalledTimes(2);
  expect(editor.getValue()).toBe(source);
  editor.setReadOnly(true);
  expect(editor.navigateToPosition(0)).toBe(false);
});

it("从表格跳到章节并返回时，聚焦点过的重复链接，保留另一格的草稿", async () => {
  const source =
    "## target\n\n| 备注 | 链接 |\n| --- | --- |\n| 原文 | [第一处](#target) [第二处](#target) |\n";
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({ parent, initial: source, onAnchorNavigated });
  editor.setSelection(0);
  const selector = '.cm-table-cell-preview [data-href="#target"]';
  await vi.waitFor(() => expect(parent.querySelectorAll(selector)).toHaveLength(2));
  const otherCell = parent.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]')!;
  otherCell.focus();
  otherCell.value = "另一格草稿";
  otherCell.dispatchEvent(new Event("input", { bubbles: true }));
  parent
    .querySelectorAll<HTMLElement>(selector)[1]!
    .dispatchEvent(new MouseEvent("mousedown", { ctrlKey: true, bubbles: true, cancelable: true }));
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
  expect(editor.getValue()).toContain("另一格草稿");
  const origin = onAnchorNavigated.mock.calls[0]![0];
  expect(origin.tableCell).toBeDefined();
  expect(editor.restoreNavigationPosition(origin)).toBe(true);
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(parent.querySelectorAll(selector)[1]);
    expect(document.activeElement?.textContent).toBe("第二处");
  });

  // A changed note restores a nearby source position without focusing a now unrelated cell.
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  editor.setValue(editor.getValue().replace("第二处", "更新后的链接"));
  expect(editor.restoreNavigationPosition(origin)).toBe(true);
  expect(document.activeElement).toBe(view.contentDOM);
});

it("键盘打开另一篇笔记的表格链接时，返回可在新编辑器恢复原来的渲染链接", async () => {
  const source = "| 链接 |\n| --- |\n| [打开手册](Manual.md#section) |\n";
  const onOpenLink = vi.fn<(url: string, origin?: EditorNavigationPosition) => void>();
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({
    parent,
    initial: source,
    notePath: "Inbox/当前.md",
    onOpenLink,
    onAnchorNavigated: vi.fn(),
  });
  const selector = '.cm-table-cell-preview [data-href="Manual.md#section"]';
  const link = await vi.waitFor(() => {
    const rendered = parent.querySelector<HTMLElement>(selector);
    expect(rendered).not.toBeNull();
    return rendered!;
  });
  link.focus();
  link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(onOpenLink).toHaveBeenCalledOnce();
  const [url, origin] = onOpenLink.mock.calls[0]!;
  expect(url).toBe("Manual.md#section");
  expect(origin?.tableCell).toBeDefined();
  editor.destroy();
  editor = createCodeMirrorAdapter({ parent, initial: source, notePath: "Inbox/当前.md" });
  const noteListButton = document.body.appendChild(document.createElement("button"));
  noteListButton.focus();
  editor.setReadOnly(true);
  expect(editor.restoreNavigationPosition(origin!)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(parent.querySelector(selector)));
  expect(editor.getValue()).toBe(source);
});

it("从原生表格编辑区离开阅读位置后，恢复草稿和反向选区", async () => {
  const source = "| 备注 |\n| --- |\n| 原文 |\n";
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({ parent, initial: source });
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const current = parent.querySelector<HTMLTextAreaElement>(selector);
    expect(current).not.toBeNull();
    return current!;
  });
  cell.focus();
  cell.value = "  保留这段草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(4, 6, "backward");
  const origin = editor.captureNavigationPosition();
  expect(origin?.tableCell).toBeDefined();
  expect(editor.getValue()).toContain("|   保留这段草稿 |");
  editor.focus();
  expect(editor.restoreNavigationPosition(origin!)).toBe(true);
  await vi.waitFor(() => {
    const restored = parent.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement).toBe(restored);
    expect(restored.value.slice(restored.selectionStart, restored.selectionEnd)).toBe("这段");
    expect(restored.selectionDirection).toBe("backward");
  });
});

it("在编辑中的表格引用链接按 Alt+Enter，返回时恢复带草稿的原生选区", async () => {
  const source = "| 说明 |\n| --- |\n| [章节][guide] |\n\n## target\n\n[guide]: #target\n";
  const parent = document.body.appendChild(document.createElement("div"));
  const onAnchorNavigated = vi.fn<(origin: EditorNavigationPosition) => void>();
  editor = createCodeMirrorAdapter({ parent, initial: source, onAnchorNavigated });
  const selector = '.cm-table-cell[data-row="1"]';
  const cell = await vi.waitFor(() => {
    const input = parent.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value += " 草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(1, 3, "backward");
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  cell.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(editor.getValue()).toBe(source.replace("[章节][guide]", "[章节][guide] 草稿"));
  expect(onAnchorNavigated).toHaveBeenCalledOnce();
  expect(editor.restoreNavigationPosition(onAnchorNavigated.mock.calls[0]![0])).toBe(true);
  await vi.waitFor(() => {
    const restored = parent.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement).toBe(restored);
    expect(restored.value.slice(restored.selectionStart, restored.selectionEnd)).toBe("章节");
    expect(restored.selectionDirection).toBe("backward");
  });
});

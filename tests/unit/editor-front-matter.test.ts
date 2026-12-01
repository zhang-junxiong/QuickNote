import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import MarkdownIt from "markdown-it";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  frontMatterDecorations,
  frontMatterSources,
  insertFrontMatter,
} from "@/features/editor/markdown/front-matter";
import {
  maskFrontMatter,
  maxFrontMatterLength,
  scanFrontMatter,
} from "@/features/editor/markdown/front-matter-syntax";
import { useMarkdownFrontMatter } from "@/features/editor/markdown/markdown-it-front-matter";

vi.mock("@/features/editor/markdown/table-widget", () => ({ flushActiveTableEdit: () => true }));

describe("top-of-file YAML range", () => {
  it("preserves raw mapping and UTF-16 offsets across BOM, CRLF, Chinese and emoji", () => {
    const yaml =
      '标题: "测试😀"\r\n"关键 字": [第一个, 第二个]\r\n描述: |\r\n  ---\r\n  # 保留原样';
    const note = `\uFEFF---\r\n${yaml}\r\n---\r\n# 正文\r\n正文段落`;
    const range = scanFrontMatter(note)!;
    expect(range).toEqual({
      from: 0,
      to: note.indexOf("\r\n# 正文"),
      bodyFrom: 6,
      bodyTo: 6 + yaml.length,
      nextLineFrom: note.indexOf("# 正文"),
      yaml,
    });
    const masked = maskFrontMatter(note);
    expect(masked.length).toBe(note.length);
    expect(masked.slice(0, range.to)).toBe(note.slice(0, range.to).replace(/[^\r\n]/g, " "));
    expect(masked.slice(range.to)).toBe(note.slice(range.to));
  });

  it("accepts a nonempty flow mapping and a closer at end of file", () => {
    expect(scanFrontMatter("---\n{title: 标题, status: ready}\n---")?.yaml).toContain(
      "status: ready",
    );
  });

  it("recognizes anchors literally without evaluating aliases", () => {
    const yaml = "meta: &base {title: 示例}\ncopy: *base\nunknown: *never-resolved";
    expect(scanFrontMatter(`---\n${yaml}\n---`)?.yaml).toBe(yaml);
  });

  it.each([
    "# 前言\n\n---\ntitle: 标题\n---",
    "\n---\ntitle: 标题\n---",
    " ---\ntitle: 标题\n---",
    "---\n普通正文\n---",
    "---\n- 列表正文\n---",
    "---\n# 只是注释\n---",
    "---\ntitle: 标题\n",
    "---\ntitle: 标题\n--- 后缀",
    "---\ntitle: [未关闭\n---",
    "---\ntitle: 重复\ntitle: 键\n---",
    "---\ntitle: !remote https://example.invalid/metadata\n---",
    "---\ntitle: {value: !!str demo}\n---",
    "---\n%YAML 1.1\ntitle: 标题\n---",
    `---\ntitle: ${"字".repeat(maxFrontMatterLength)}\n---`,
  ])("leaves ambiguous, malformed or unsupported content as Markdown", (note) => {
    expect(scanFrontMatter(note)).toBeNull();
    expect(maskFrontMatter(note)).toBe(note);
  });
});

describe("rendered Markdown export", () => {
  const render = new MarkdownIt({ html: true, linkify: true }).use(useMarkdownFrontMatter);

  it("consumes metadata before Markdown scanning and renders the first Markdown block exactly once", () => {
    const header = [
      "\uFEFF---",
      "title: 独立标题",
      "payload: |",
      '  <script src="https://example.invalid/script"></script>',
      "  ```",
      "  # 不是标题",
      "---",
    ].join("\r\n");
    const note = `${header}\r\n# 正文\r\n\r\n链接 [示例](#正文)`;
    expect(render.render(note)).toBe(
      '<h1>正文</h1>\n<p>链接 <a href="#%E6%AD%A3%E6%96%87">示例</a></p>\n',
    );
    expect(render.render(header)).toBe("");
  });

  it("preserves ordinary rules and headings when the header is invalid", () => {
    expect(render.render("---\n\n# 正文")).toBe("<hr>\n<h1>正文</h1>\n");
    expect(render.render("---\n普通正文\n---")).toContain("普通正文");
  });
});

describe("same-buffer front matter widget", () => {
  let view: EditorView | undefined;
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
    view?.destroy();
    view = undefined;
    document.body.replaceChildren();
  });

  function open(doc: string, readOnly = false) {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        extensions: [
          history(),
          frontMatterSources,
          EditorState.readOnly.of(readOnly),
          EditorView.decorations.compute(["doc", "selection", frontMatterSources], (state) =>
            Decoration.set(frontMatterDecorations(state)),
          ),
        ],
      }),
    });
    return view;
  }

  it("opens metadata as text, edits the original buffer and collapses when returning to Markdown", () => {
    const note = '---\ntitle: "<b>测试</b>"\n---\n# 正文';
    const editor = open(note);
    const widget = () => editor.dom.querySelector(".qn-front-matter");
    const details = widget()?.querySelector("details");
    expect(details?.open).toBe(false);
    details?.querySelector("summary")?.click();
    expect(details?.open).toBe(true);
    expect(details?.querySelector("pre")?.textContent).toBe('title: "<b>测试</b>"');
    expect(details?.querySelector("b")).toBeNull();
    widget()?.querySelector("button")?.click();
    expect(widget()).toBeNull();
    expect(editor.state.selection.main.head).toBe(4);
    editor.dispatch({
      changes: { from: note.indexOf("测试"), to: note.indexOf("测试") + 2, insert: "元数据" },
    });
    editor.dispatch({ selection: { anchor: editor.state.doc.length } });
    expect(widget()?.querySelector("pre")?.textContent).toContain("元数据");
    expect(editor.state.doc.toString()).toBe(note.replace("测试", "元数据"));
  });

  it("inserts a single undoable header and focuses existing metadata without changing it", () => {
    const note = "# 原正文";
    const editor = open(note);
    expect(insertFrontMatter(editor)).toBe(true);
    const withHeader = "---\ntitle: 文档标题\n---\n\n# 原正文";
    expect(editor.state.doc.toString()).toBe(withHeader);
    expect(
      editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to),
    ).toBe("文档标题");
    expect(insertFrontMatter(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(withHeader);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(note);
  });

  it("keeps metadata readable without adding edit controls in a read-only document", () => {
    const editor = open("---\ntitle: 只读\n---", true);
    expect(editor.dom.querySelector(".qn-front-matter summary")?.textContent).toBe("文档元数据");
    expect(editor.dom.querySelector(".qn-front-matter button")).toBeNull();
    expect(insertFrontMatter(editor)).toBe(false);
  });
});

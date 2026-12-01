// @vitest-environment jsdom

import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import MarkdownIt from "markdown-it";
import { afterEach, expect, it } from "vitest";
import {
  footnoteDecorations,
  footnoteEditorSupport,
  footnoteMarkerAt,
  insertFootnote,
  jumpFootnoteAt,
} from "@/features/editor/markdown/footnote-editor";
import { scanFootnotes } from "@/features/editor/markdown/footnote-syntax";
import { useMarkdownFootnotes } from "@/features/editor/markdown/markdown-it-footnotes";
import { useMarkdownMath } from "@/features/editor/markdown/markdown-it-math";

let view: EditorView | undefined;
const decorations = StateField.define<ReturnType<typeof Decoration.set>>({
  create: (state) => Decoration.set(footnoteDecorations(state, 0, state.doc.length), true),
  update: (_value, { state }) =>
    Decoration.set(footnoteDecorations(state, 0, state.doc.length), true),
  provide: (field) => EditorView.decorations.from(field),
});

function editor(source: string, rendered = true) {
  const parent = document.body.appendChild(document.createElement("div"));
  view = new EditorView({
    state: EditorState.create({
      doc: source,
      extensions: [
        markdown(),
        history(),
        footnoteEditorSupport,
        ...(rendered ? [decorations] : []),
      ],
    }),
    parent,
  });
  return view;
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
});

it("indexes Unicode IDs, multiline definitions and duplicate authors without modifying source", () => {
  const source = [
    "第一处[^说明] 第二处[^说明] 未定义[^缺失]",
    "",
    "[^说明]: 先说明",
    "    第二行",
    "",
    "    - 同一个脚注",
    "",
    "[^说明]: 重复的原始内容",
    "[^未用]: 尚未引用",
  ].join("\r\n");
  const index = scanFootnotes(source);
  expect(index.definitions.get("说明")?.body).toBe("先说明\n第二行\n\n- 同一个脚注");
  expect(index.definitionList).toHaveLength(3);
  expect(index.references.get("说明")?.map(({ from, to }) => source.slice(from, to))).toEqual([
    "[^说明]",
    "[^说明]",
  ]);
  expect(index.numbers.get("说明")).toBe(1);
  expect(index.numbers.get("缺失")).toBeUndefined();
  expect(index.numbers.get("未用")).toBeUndefined();
});

it("ignores YAML, escaped markers, code, math and link metadata", () => {
  const source = [
    "---",
    "meta: |",
    "  [^yaml]: 不参与",
    "---",
    "",
    "\\[^escaped] and `[^inline]`",
    "",
    "```md",
    "[^fenced]: 不参与",
    "```",
    "",
    "$$",
    "[^math]: 不参与",
    "$$",
    "",
    "[链接](<a.md#[^url]>) $\\text{[^formula]}$ and [^正文]",
    "",
    "[^正文]: 真实定义",
  ].join("\n");
  const index = scanFootnotes(source);
  expect([...index.definitions.keys()]).toEqual(["正文"]);
  expect([...index.references.keys()]).toEqual(["正文"]);
});

it("keeps explicit Markdown links with footnote-shaped labels as links", () => {
  const source = [
    "普通链接 [^x](https://example.test) 和 [^x][reference]。脚注[^x][^y]。",
    "",
    "[reference]: https://example.test",
    "[^x]: 第一条",
    "[^y]: 第二条",
  ].join("\n");
  const index = scanFootnotes(source);
  expect(index.references.get("x")).toHaveLength(1);
  expect(index.references.get("y")).toHaveLength(1);
  const parser = new MarkdownIt();
  useMarkdownFootnotes(parser);
  const output = new DOMParser().parseFromString(parser.render(source), "text/html");
  expect(output.querySelectorAll('a[href="https://example.test"]')).toHaveLength(2);
  expect(output.querySelectorAll('[role="doc-noteref"]')).toHaveLength(2);
});

it("preview click jumps and returns to the exact repeated reference, without changing Markdown", () => {
  const source = "第一处[^注] 第二处[^注]\n\n[^注]: 第一行\n    第二行";
  const current = editor(source);
  const references = current.dom.querySelectorAll<HTMLButtonElement>(".qn-footnote-ref button");
  expect(references).toHaveLength(2);
  expect(references[1]?.title).toBe("第一行 第二行");
  references[1]!.click();
  expect(current.state.selection.main.head).toBe(source.lastIndexOf("[^注]:"));
  current.dom.querySelector<HTMLButtonElement>(".qn-footnote-definition button")!.click();
  expect(current.state.selection.main.head).toBe(source.indexOf("[^注]", source.indexOf("第二处")));
  expect(current.state.doc.toString()).toBe(source);
});

it("source mode keyboard jump returns and an unresolved marker remains visible", () => {
  const source = "说明[^缺失] 参见[^note]\n\n[^note]: 内容";
  const current = editor(source, false);
  expect(current.dom.textContent).toContain("[^缺失]");
  const from = source.indexOf("[^note]");
  current.dispatch({ selection: { anchor: from + 2 } });
  const key = new KeyboardEvent("keydown", {
    key: "Enter",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  current.contentDOM.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  expect(current.state.selection.main.head).toBe(source.lastIndexOf("[^note]:"));
  expect(jumpFootnoteAt(current, current.state.selection.main.head)).toBe(true);
  expect(current.state.selection.main.head).toBe(from);
  const missing = source.indexOf("[^缺失]");
  expect(footnoteMarkerAt(current.state, missing)?.key).toBe("缺失");
  expect(jumpFootnoteAt(current, missing)).toBe(true);
  expect(current.state.selection.main.head).toBe(from);
  expect(current.state.doc.toString()).toBe(source);
});

it("insertion does not steal missing numeric IDs and one undo restores both changes", () => {
  const source = "内容[^1]\n\n另外一些正文。";
  const current = editor(source);
  current.dispatch({ selection: { anchor: 2 } });
  expect(insertFootnote(current)).toBe(true);
  expect(current.state.doc.toString()).toBe("内容[^2][^1]\n\n另外一些正文。\n\n[^2]: ");
  expect(current.state.selection.main.head).toBe(current.state.doc.length);
  expect(undo(current)).toBe(true);
  expect(current.state.doc.toString()).toBe(source);
});

it("insertion cannot create a dangling reference when an unclosed fence owns EOF", () => {
  const source = "正文\n\n```md\n程序文本\n";
  const current = editor(source);
  current.dispatch({ selection: { anchor: 2 } });
  expect(insertFootnote(current)).toBe(false);
  expect(current.state.doc.toString()).toBe(source);
  current.dispatch({ changes: { from: source.length, insert: "```\n" } });
  expect(insertFootnote(current)).toBe(true);
  expect(scanFootnotes(current.state.doc.toString()).definitions.has("1")).toBe(true);
});

it("exports numbered accessible references, rich definitions and per-occurrence return links", () => {
  const source = [
    "开头[^汉字] 继续[^汉字] 最后[^n] [^missing]",
    "",
    "[^n]: 页面第二脚注",
    "[^汉字]: **加粗** [安全网址](https://example.test/doc)",
    "    说明第二行",
    "",
    "    - 子项",
    "",
    "[^汉字]: 重复内容不丢失",
  ].join("\n");
  const parser = new MarkdownIt({ html: false });
  useMarkdownFootnotes(parser);
  const output = new DOMParser().parseFromString(parser.render(source), "text/html");
  const links = Array.from(output.querySelectorAll<HTMLAnchorElement>('[role="doc-noteref"]'));
  const endnotes = Array.from(
    output.querySelectorAll<HTMLElement>(".qn-export-footnotes > ol > li"),
  );
  expect(links.map((link) => link.textContent)).toEqual(["1", "1", "2"]);
  expect(endnotes.map((item) => item.dataset.quicknoteFootnote)).toEqual(["汉字", "n"]);
  expect(endnotes[0]?.querySelector("strong")?.textContent).toBe("加粗");
  expect(endnotes[0]?.querySelector('a[href^="https://"]')?.textContent).toBe("安全网址");
  expect(endnotes[0]?.querySelector("ul > li")?.textContent).toBe("子项");
  expect(endnotes[0]?.textContent).toContain("说明第二行");
  expect(links[0]?.getAttribute("href")).toBe("#" + endnotes[0]?.id);
  expect(
    Array.from(endnotes[0]!.querySelectorAll('[role="doc-backlink"]'), (link) =>
      link.getAttribute("href"),
    ),
  ).toEqual(links.slice(0, 2).map((link) => "#" + link.parentElement?.id));
  expect(output.body.textContent).toContain("[^missing]");
  expect(output.querySelector(".qn-footnote-source")?.textContent).toContain("重复内容不丢失");
});

it("export footnotes do not activate code or math markers and avoid authored ID collisions", () => {
  const source = [
    "使用[^a]",
    "",
    "[^a]: 可用注释",
    "",
    "`[^a]` $\\verb|[^a]|$",
    "",
    "<a id='qn&#58;footnote&#58;note&#58;1'></a>",
  ].join("\n");
  const parser = new MarkdownIt({ html: true });
  useMarkdownMath(parser);
  useMarkdownFootnotes(parser);
  const output = new DOMParser().parseFromString(parser.render(source), "text/html");
  expect(output.querySelectorAll('[role="doc-noteref"]')).toHaveLength(1);
  expect(output.querySelector("code")?.textContent).toBe("[^a]");
  expect(output.querySelector("math")).not.toBeNull();
  expect(output.querySelectorAll('[id="qn:footnote:note:1"]')).toHaveLength(1);
});

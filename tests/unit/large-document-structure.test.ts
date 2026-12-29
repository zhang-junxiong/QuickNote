import { EditorState } from "@codemirror/state";
import { describe, it, expect, vi } from "vitest";
import { markdown } from "@codemirror/lang-markdown";
import {
  quicknoteMarkdownParser,
  quicknoteMarkdownExtensions,
} from "@/features/editor/markdown/markdown-extensions";
import {
  parsedDocument,
  trackDocumentStructure,
} from "@/features/editor/markdown/document-structure";
import { documentText } from "@/features/editor/markdown/document-text";
import { parseTableAt } from "@/features/editor/markdown/table-model";
import { sourceMarkdown, preserveLineEndings } from "@/features/editor/markdown/line-endings";
import type { Tree } from "@lezer/common";

const chapter =
  "### 标题\n\n" +
  "普通段落。本地编辑。".repeat(45) +
  "\n\n- 甲\n- 乙\n\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nlet n = 1;\n```\n\n";
const large = chapter.repeat(170);
function structure(tree: Tree) {
  const rows: string[] = [];
  tree.iterate({
    enter(node) {
      rows.push(node.name + "@" + node.from + "," + node.to);
    },
  });
  return rows;
}
function compare(s: EditorState) {
  const tree = parsedDocument(s.doc);
  expect(parsedDocument(s.doc)).toBe(tree);
  const fresh = quicknoteMarkdownParser.parse(s.doc.toString());
  expect(structure(tree)).toEqual(structure(fresh));
}
describe("large document structural consumers", () => {
  it("keeps exact syntax through multiple unmapped edits including tables, fences, lists and front matter", () => {
    let state = EditorState.create({ doc: large, extensions: trackDocumentStructure });
    compare(state);
    for (const [find, insert] of [
      ["普通段落", "中文输入"],
      ["| --- |", "| ---: |"],
      ["- 乙", "  - 新条目"],
      ["```ts", "~~~md"],
      ["~~~md", "```ts"],
      ["### 标题", "---\ntitle: 作者\n---\n# 标题"],
      ["title: 作者\n---", "title: 作者\n"],
      ["title: 作者", "title: 作者\n---"],
    ] as const) {
      const from = state.doc.toString().indexOf(find);
      expect(from).toBeGreaterThanOrEqual(0);
      state = state.update({ changes: { from, to: from + find.length, insert } }).state;
      compare(state);
    }
    for (let i = 0; i < 6; i++)
      state = state.update({ changes: { from: state.doc.length - 70, insert: "🙂" } }).state;
    compare(state);
  });
  it("keeps visible table boundaries complete and ignores literals in fences", () => {
    const fenced = "```md\n| 假 | 表 |\n| --- | --- |\n```\n\n";
    const content = fenced + large;
    const state = EditorState.create({
      doc: content,
      extensions: [trackDocumentStructure, markdown({ extensions: quicknoteMarkdownExtensions })],
    });
    expect(parseTableAt(state, content.indexOf("| 假"))).toBeNull();
    for (const position of [content.indexOf("| 甲"), content.lastIndexOf("| 甲")]) {
      const table = parseTableAt(state, position);
      expect(table?.rows.at(-1)).toEqual(["1", "2"]);
      expect(table?.start).toBe(position);
    }
  });
  it("does not retain stale values or change separators for LF, CRLF, or mixed input", () => {
    for (const original of [large, large.replaceAll("\n", "\r\n"), large.replace("\n", "\r\n")]) {
      const state = EditorState.create({
        doc: original,
        extensions: [preserveLineEndings(original), trackDocumentStructure],
      });
      const snapshot = documentText(state.doc);
      const spy = vi.spyOn(state.doc, "toString");
      expect(documentText(state.doc)).toBe(snapshot);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
      expect(sourceMarkdown(state)).toBe(original);
      const edited = state.update({ changes: { from: 0, insert: "新开头" } }).state;
      expect(documentText(edited.doc)).toBe("新开头" + snapshot);
      expect(sourceMarkdown(edited)).toBe("新开头" + original);
    }
  });
});

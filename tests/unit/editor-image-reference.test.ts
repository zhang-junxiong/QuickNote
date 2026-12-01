import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import { resolveEditorMarkdownImage } from "@/features/editor/markdown/markdown-image-reference";
import {
  formatNoteImage,
  parseMarkdownNoteImage,
  parseNoteImageTag,
} from "@/features/editor/markdown/note-image";
import { rebaseNoteLinks } from "@/features/editor/markdown/rebase-note-links";

it("resolves explicit, collapsed and shortcut images with the first document definition", () => {
  const source = [
    "![全式 **说明** &amp; 原图][STRASSE 视图]",
    "![Straße 视图][]",
    "![Straße 视图]",
  ];
  const body = source.join("\n\n") + "\n\n间隔\n".repeat(200) + "\n";
  const definition = '[Straße   视图]: <../附件/图 一%23.png> "标注 &quot;原件&quot;"';
  const state = EditorState.create({ doc: body + definition + "\n\n[STRASSE 视图]: wrong.png" });
  for (const [index, image] of source.entries()) {
    expect(resolveEditorMarkdownImage(state, image)).toEqual({
      src: "../%E9%99%84%E4%BB%B6/%E5%9B%BE%20%E4%B8%80%23.png",
      alt: index === 0 ? "全式 说明 & 原图" : "Straße 视图",
      title: '标注 "原件"',
      width: null,
    });
  }

  const images: string[] = [];
  quicknoteMarkdownParser.parse(state.doc.toString()).iterate({
    enter(node) {
      if (node.name === "Image") images.push(state.sliceDoc(node.from, node.to));
    },
  });
  expect(images).toEqual(source);
});

it("resolves quoted multiline definitions and refreshes the cache after an edit", () => {
  const usage = "![比例][样图]";
  const start = EditorState.create({
    doc: [usage, "", "> [样图]:", ">   assets/a.png", '>   "局部截图"'].join("\n"),
  });
  expect(resolveEditorMarkdownImage(start, usage)).toMatchObject({
    src: "assets/a.png",
    title: "局部截图",
  });
  const from = start.doc.toString().indexOf("a.png");
  const next = start.update({ changes: { from, to: from + 5, insert: "b.png" } }).state;
  expect(resolveEditorMarkdownImage(next, usage)?.src).toBe("assets/b.png");
  expect(resolveEditorMarkdownImage(start, usage)?.src).toBe("assets/a.png");
});

it("ignores definitions inside metadata, code, raw HTML, footnotes and display math", () => {
  const body = [
    "---",
    "literal: |",
    "  [yaml]: yaml.png",
    "---",
    "",
    "```md",
    "[fence]: fence.png",
    "```",
    "",
    "    [indented]: indented.png",
    "",
    "<script>",
    "[script]: script.png",
    "</script>",
    "",
    "$$",
    "[math]: math.png",
    "$$",
    "",
    "[^note]: note.png",
    "",
    '<img src="a.png" width="200">',
    "[real]: assets/real.png",
  ].join("\n");
  const state = EditorState.create({ doc: body });
  for (const label of ["yaml", "fence", "indented", "script", "math", "^note", "missing"]) {
    expect(resolveEditorMarkdownImage(state, `![例][${label}]`), label).toBeNull();
  }
  expect(resolveEditorMarkdownImage(state, "![例][real]")?.src).toBe("assets/real.png");
});

it.each([
  "https://example.invalid/photo.png",
  "https%3Aexample.invalid/photo.png",
  "%2F%2Fexample.invalid/photo.png",
  "assets/image.png%3Aalternate.png",
  "assets/%00.png",
])("rejects blocked reference destinations %s", (target) => {
  const state = EditorState.create({ doc: `[img]: ${target}` });
  expect(resolveEditorMarkdownImage(state, "![图][img]")).toBeNull();
});

it("does not use a later definition when the first destination is blocked", () => {
  const state = EditorState.create({
    doc: "![图][img]\n\n[img]: javascript:alert(1)\n\n[img]: assets/image.png",
  });
  expect(resolveEditorMarkdownImage(state, "![图][img]")).toBeNull();
});

it("resizes one shared usage and keeps rebased definition and sibling usages portable", () => {
  const usage = "![第一张][ref]";
  const other = "![第二张][ref]";
  const definition = '[ref]: <assets/山 水%23.png> "相册说明"';
  const original = [usage, other, "", definition].join("\n");
  const image = resolveEditorMarkdownImage(EditorState.create({ doc: original }), usage)!;
  const resized = formatNoteImage(image, 220, true);
  expect(parseNoteImageTag(resized)).toMatchObject({ ...image, width: 220, inlineBoundary: true });
  expect(parseMarkdownNoteImage(formatNoteImage(parseNoteImageTag(resized)!, null))).toEqual(image);

  const markdown = original.replace(usage, resized);
  expect(markdown.slice(resized.length + 1)).toBe([other, "", definition].join("\n"));
  const rebased = rebaseNoteLinks(markdown, "Inbox/图文.md", "资料");
  const rebasedImage = resolveEditorMarkdownImage(EditorState.create({ doc: rebased }), other)!;
  expect(rebasedImage).toEqual({
    ...image,
    src: "../Inbox/assets/%E5%B1%B1%20%E6%B0%B4%23.png",
    alt: "第二张",
  });
  expect(parseNoteImageTag(rebased.split("\n")[0]!)?.src).toBe(rebasedImage.src);
});

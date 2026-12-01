import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  imageMetadataFields,
  planImageMetadataEdit,
  type ImageMetadataFields,
} from "@/features/editor/markdown/image-metadata";
import { resolveEditorMarkdownImage } from "@/features/editor/markdown/markdown-image-reference";
import { parseNoteImageTag } from "@/features/editor/markdown/note-image";

const notePath = "Inbox/记录.md";

function plan(source: string, markdown: string, fields: ImageMetadataFields) {
  const state = EditorState.create({ doc: source });
  const from = source.indexOf(markdown);
  const to = from + markdown.length;
  return planImageMetadataEdit(state, from, to, notePath, fields);
}

describe("编辑图片说明与路径", () => {
  it("空操作逐字保留原表达式，修改标题与路径时也保留原有加粗替代文字", () => {
    const image = "![**原说明**](<../assets/旧 图%23%25.png>  '旧标题')";
    const source = `上文\n\n${image}\n\n下文`;
    const fields = { path: "../assets/旧 图#%.png", alt: "原说明", title: "旧标题" };
    const old = resolveEditorMarkdownImage(EditorState.create({ doc: source }), image)!;
    expect(imageMetadataFields(old)).toEqual(fields);
    expect(plan(source, image, fields)).toEqual({
      status: "ok",
      insert: image,
      src: old.src,
      checkPath: false,
    });

    const next = plan(source, image, {
      ...fields,
      path: String.raw`..\assets\新 #%(图).PNG`,
      title: '带 "引用" 的新标题',
    });
    expect(next.status).toBe("ok");
    if (next.status !== "ok") return;
    expect(next.checkPath).toBe(true);
    expect(decodeURIComponent(next.src)).toBe("../assets/新 #%(图).PNG");
    expect(next.src).toContain("%20%23%25%28");
    expect(next.insert).toBe(`![**原说明**](<${next.src}>  '带 &quot;引用&quot; 的新标题')`);
  });

  it("保留 HTML 大小写、宽度形式、原有属性布局与行内边界", () => {
    const image = "<IMG width = '320px'   src=\"../assets/旧.jpg\" alt='原'  /><!---->";
    const result = plan(`${image}\n正文`, image, {
      path: "../assets/旧.jpg",
      alt: "新 & 图",
      title: '标题 "原样"',
    });
    expect(result).toEqual({
      status: "ok",
      insert:
        "<IMG width = '320px'   src=\"../assets/旧.jpg\" alt='新 &amp; 图' title=\"标题 &quot;原样&quot;\"  /><!---->",
      src: "../assets/旧.jpg",
      checkPath: false,
    });
    if (result.status === "ok") expect(parseNoteImageTag(result.insert)?.width).toBe(320);

    const noWidth = '<img src="./old.gif">';
    expect(plan(noWidth, noWidth, { path: "new.webp", alt: "", title: "" })).toEqual({
      status: "ok",
      insert: '<img src="new.webp">',
      src: "new.webp",
      checkPath: true,
    });
  });

  it.each([
    ["![原说明][PHOTO]", "![新说明][PHOTO]"],
    ["![PHOTO][]", "![新说明][PHOTO]"],
    ["![PHOTO]", "![新说明][PHOTO]"],
  ])("只改替代文字时保留 %s 的原引用目标", (image, insert) => {
    const original = `${image}\n\n[PHOTO]: ../assets/ref.jpeg "共享标题"`;
    expect(
      plan(original, image, { path: "../assets/ref.jpeg", alt: "新说明", title: "共享标题" }),
    ).toEqual({ status: "ok", insert, src: "../assets/ref.jpeg", checkPath: false });
  });

  it("只解除改了共享标题或目标的那一个图片引用", () => {
    const selected = "![**原说明**][photo]";
    const rest = '\n\n![其他图片][photo]\n\n[photo]: ../assets/ref.jpeg "共享标题"';
    const source = selected + rest;
    const titleOnly = plan(source, selected, {
      path: "../assets/ref.jpeg",
      alt: "原说明",
      title: "本图标题",
    });
    expect(titleOnly).toEqual({
      status: "ok",
      insert: '![**原说明**](../assets/ref.jpeg "本图标题")',
      src: "../assets/ref.jpeg",
      checkPath: false,
    });
    const changeSource = plan(source, selected, {
      path: "../assets/new.gif",
      alt: "原说明",
      title: "共享标题",
    });
    expect(changeSource).toEqual({
      status: "ok",
      insert: '![**原说明**](../assets/new.gif "共享标题")',
      src: "../assets/new.gif",
      checkPath: true,
    });
    if (changeSource.status === "ok") {
      const after = changeSource.insert + source.slice(selected.length);
      expect(after.slice(changeSource.insert.length)).toBe(rest);
      expect(
        resolveEditorMarkdownImage(EditorState.create({ doc: after }), "![其他图片][photo]")?.src,
      ).toBe("../assets/ref.jpeg");
    }
  });

  it.each([
    "C:\\Pictures\\a.png",
    "\\\\host\\a.png",
    "../../a.png",
    "../.git/a.png",
    "p.svg",
    "p.pdf",
    "AUX.png",
  ])("拒绝不在许可范围内的图片路径 %s", (path) => {
    const image = "![图](old.png)";
    expect(plan(image, image, { alt: "图", title: "", path })).toEqual({ status: "invalid-path" });
  });

  it("拒绝控制字符和不再指向真实图片的旧位置", () => {
    const image = "![图](old.png)";
    const fields = { path: "old.png", alt: "图", title: "" };
    expect(plan(image, image, { ...fields, alt: "坏\n值" })).toEqual({ status: "invalid-text" });
    expect(plan(`\`${image}\``, image, fields)).toEqual({ status: "stale" });
    expect(plan(image + "尾", image + "尾", fields)).toEqual({ status: "stale" });
  });
});

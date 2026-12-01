import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import {
  formatNoteImage,
  NOTE_IMAGE_MAX_WIDTH,
  parseMarkdownNoteImage,
  parseNoteImageTag,
  scanNoteImageTag,
} from "@/features/editor/markdown/note-image";

const example = '<img src="./图像%20%23.png" alt="截图" width="240">';

describe("workspace note images", () => {
  it("parses a strict Typora-style image tag with quoted attributes and source offsets", () => {
    const source =
      "😀示意 <IMG WIDTH = '180px' alt='图 &amp; 说明 >' src=\"./图%20一.png\" /> 后文";
    const from = source.indexOf("<IMG");
    const tag = scanNoteImageTag(source, from);
    expect(tag).toMatchObject({ src: "图%20一.png", alt: "图 & 说明 >", title: "", width: 180 });
    expect(source.slice(tag!.srcFrom, tag!.srcTo)).toBe("./图%20一.png");
    expect(source.slice(tag!.end)).toBe(" 后文");
    expect(scanNoteImageTag(source, from, tag!.end - 1)).toBeNull();
    expect(parseNoteImageTag(source.slice(from))).toBeNull();
    expect(parseNoteImageTag(source.slice(from, tag!.end))).not.toBeNull();
  });

  it.each([
    '<img src="file:///C:/img.png" width="160">',
    '<img src="java&#x73;cript&#58;foo" width="160">',
    '<img src="https%3Aexample.invalid/img.png" width="160">',
    '<img src="%2F%2Fexample.invalid/img.png" width="160">',
    '<img src="C%3A/a.png" width="160">',
    '<img src="a.png%3Afoo.png" width="160">',
    '<img src="%5Cother.png" width="160">',
    '<img src="a%00.png" width="160">',
    '<img src="a.png" width="160" onerror="alert(1)">',
    '<img src="a.png" width="160" style="width:10px">',
    '<img src="a.png" SRC="b.png" width="160">',
    '<img src=a.png width="160">',
    '<img src="a.png" width="10%">',
    '<img src="a.png" width="0">',
    '<img src="a.png" width="NaN">',
    `<img src="a.png" width="${NOTE_IMAGE_MAX_WIDTH + 1}">`,
  ])("leaves unsupported or unsafe tags as Markdown source", (source) => {
    expect(parseNoteImageTag(source)).toBeNull();
    expect(quicknoteMarkdownParser.parse(source).toString()).not.toContain("QuickNoteImage");
  });

  it("preserves relative destinations, alt and title through resize and restore", () => {
    const original =
      '![图 **示例** &amp; \\[一\\]](<../附件/图 一%23.png> "说明 &quot;文字&quot;")';
    const image = parseMarkdownNoteImage(original);
    const width = formatNoteImage(image!, 275);
    expect(width).toContain('width="275"');
    expect(parseNoteImageTag(width)).toMatchObject({
      src: "../%E9%99%84%E4%BB%B6/%E5%9B%BE%20%E4%B8%80%23.png",
      alt: "图 示例 & [一]",
      title: '说明 "文字"',
      width: 275,
    });
    const restored = formatNoteImage(parseNoteImageTag(width)!, null);
    expect(restored).toMatch(/^!\[/);
    expect(parseMarkdownNoteImage(restored)).toEqual(image);
  });

  it("retains literal ampersands and backslashes in alt and title as data", () => {
    const image = {
      src: "a(1)&b.png",
      alt: "\\&quot; | 注 & <脚本>",
      title: '\\&quot; "设置"',
      width: null,
    };
    expect(parseNoteImageTag(formatNoteImage(image, 160))).toMatchObject({
      ...image,
      width: 160,
    });
    expect(parseMarkdownNoteImage(formatNoteImage(image, null))).toEqual({
      ...image,
      src: "a%281%29&b.png",
    });
  });

  it("consumes only the exact inline boundary and removes it when resetting width", () => {
    const original = "![图片](image.png)";
    const image = parseMarkdownNoteImage(original)!;
    const bare = formatNoteImage(image, 200);
    const sized = formatNoteImage(image, 200, true);
    const tag = parseNoteImageTag(sized)!;
    expect(tag).toMatchObject({ end: sized.length, width: 200, inlineBoundary: true });
    expect(sized.slice(tag.srcFrom, tag.srcTo)).toBe("image.png");
    expect(scanNoteImageTag(sized, 0, sized.length - 1)).toMatchObject({
      end: bare.length,
      inlineBoundary: false,
    });
    expect(parseNoteImageTag(`${bare}<!----><!---->`)).toBeNull();
    expect(parseNoteImageTag(`${bare}<!-- unrelated -->`)).toBeNull();
    expect(formatNoteImage(tag, null, true)).toBe(original);
  });
});

describe("Lezer inline image syntax", () => {
  it("keeps adjacent lines and same-line content as Markdown, preserving UTF-16 positions", () => {
    const markdown = `${example}\r\n# 下一节\r\n\r\n前缀😀 ${example} 后缀\r\n${example}\r\n*后一段*`;
    const tree = quicknoteMarkdownParser.parse(markdown);
    const matches: string[] = [];
    tree.iterate({
      enter(node) {
        if (node.name === "QuickNoteImage") matches.push(markdown.slice(node.from, node.to));
      },
    });
    expect(matches).toEqual([example, example, example]);
    expect(tree.toString()).toContain("ATXHeading1");
    expect(tree.toString()).toContain("Emphasis");
    expect(tree.toString()).not.toContain("HTMLBlock");
  });

  it("leaves front matter, fenced and indented code, links and code spans unchanged", () => {
    const markdown = [
      "---",
      "title: test",
      "literal: |",
      `  ${example}`,
      "---",
      "```html",
      example,
      "```",
      "",
      `    ${example}`,
      "",
      `See \`${example}\` and [${example}](#anchor).`,
    ].join("\n");
    const tree = quicknoteMarkdownParser.parse(markdown).toString();
    expect(tree).toContain("FencedCode");
    expect(tree).toContain("InlineCode");
    expect(tree).toContain("Link");
    expect(tree).not.toContain("QuickNoteImage");
  });

  it("preserves subsequent list items and quote paragraphs after standalone images", () => {
    const markdown = [
      `- ${example}`,
      "- **下一项**",
      "",
      `> ${example}`,
      "> # 引用标题",
      ">",
      "> *引用正文*",
      "",
      "# 末尾标题",
    ].join("\n");
    const tree = quicknoteMarkdownParser.parse(markdown);
    const imageParents: (string | undefined)[] = [];
    tree.iterate({
      enter({ name, node }) {
        if (name === "QuickNoteImage") imageParents.push(node.parent?.parent?.name);
      },
    });
    expect(imageParents).toEqual(["ListItem", "Blockquote"]);
    expect(tree.toString()).toContain("ListItem(ListMark,Paragraph(StrongEmphasis");
    expect(tree.toString()).toContain("ATXHeading1(HeaderMark)");
    expect(tree.toString()).toContain("Paragraph(Emphasis(");
    expect(tree.toString()).not.toContain("HTMLBlock");
  });

  it.each([
    ["", "# 下一节\n\n**正文**", "<h1>下一节</h1>\n<p><strong>正文</strong></p>"],
    ["", "**相邻正文**", "\n<strong>相邻正文</strong></p>"],
    ["> ", "> **引用正文**", "\n<strong>引用正文</strong></p>"],
    ["- ", "  **续行**\n- 下一项", "\n<strong>续行</strong></li>\n<li>下一项</li>"],
  ])("preserves standard Markdown after a resized image in %j", (prefix, following, htmlSuffix) => {
    const image = parseMarkdownNoteImage("![图片](image.png)")!;
    const tag = formatNoteImage(image, 240, true);
    const source = `${prefix}${tag}\n${following}`;
    const html = new MarkdownIt({ html: true }).render(source);
    expect(html).toContain('<img src="image.png" alt="图片" width="240">');
    expect(html).toContain(htmlSuffix);
    const tree = quicknoteMarkdownParser.parse(source);
    const images: Array<{ text: string; paragraphText: string }> = [];
    tree.iterate({
      enter(node) {
        if (node.name !== "QuickNoteImage") return;
        const parent = node.node.parent!;
        images.push({
          text: source.slice(node.from, node.to),
          paragraphText: source.slice(parent.from, parent.to),
        });
      },
    });
    expect(images[0]?.text).toBe(tag);
    expect(images[0]?.paragraphText.endsWith(tag)).toBe(following.startsWith("#"));
    expect(tree.toString()).not.toContain("HTMLBlock");
  });
});

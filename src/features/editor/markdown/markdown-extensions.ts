import { GFM, parser, type MarkdownExtension } from "@lezer/markdown";
import { cjkStrong } from "./cjk-strong";
import { withFrontMatter } from "./front-matter-parser";
import { scanNoteImageTag } from "./note-image";
import { isPrintPageBreak } from "./page-break-syntax";
import { firstParagraphTasks } from "./task-list-parser";
import { typographicSyntaxExtension } from "./typographic-syntax";

const noteImage: MarkdownExtension = {
  defineNodes: ["QuickNoteImage"],
  parseInline: [
    {
      name: "QuickNoteImage",
      before: "HTMLTag",
      parse(context, next, from) {
        if (next !== 60 || context.hasOpenLink) return -1;
        const tag = scanNoteImageTag(context.text, from - context.offset);
        if (!tag) return -1;
        return context.addElement(context.elt("QuickNoteImage", from, tag.end + context.offset));
      },
    },
  ],
  parseBlock: [
    {
      name: "QuickNoteImageBlock",
      before: "HTMLBlock",
      parse(context, line) {
        if (line.next !== 60) return false;
        const tag = scanNoteImageTag(line.text, line.pos);
        if (!tag || tag.inlineBoundary || !/^[ \t]*\r?$/.test(line.text.slice(tag.end)))
          return false;

        // CommonMark's generic HTML block would absorb the following nonblank lines.
        const from = context.lineStart + line.pos;
        const end = context.lineStart + tag.end;
        const image = context.elt("QuickNoteImage", from, end);
        context.nextLine();
        context.addElement(context.elt("Paragraph", from, end, [image]));
        return true;
      },
    },
  ],
};

const printPageBreak: MarkdownExtension = {
  defineNodes: [{ name: "PrintPageBreak", block: true }],
  parseBlock: [
    {
      name: "PrintPageBreak",
      before: "HTMLBlock",
      endLeaf: (context, line) =>
        context.parentType().name === "Document" && isPrintPageBreak(line.text),
      parse(context, line) {
        if (context.parentType().name !== "Document" || !isPrintPageBreak(line.text)) return false;
        const from = context.lineStart;
        const to = from + line.text.length;
        context.nextLine();
        context.addElement(context.elt("PrintPageBreak", from, to));
        return true;
      },
    },
  ],
};

export const quicknoteMarkdownExtensions: MarkdownExtension = [
  GFM,
  firstParagraphTasks,
  cjkStrong,
  typographicSyntaxExtension,
  noteImage,
  printPageBreak,
];
export const quicknoteMarkdownParser = withFrontMatter(
  parser.configure(quicknoteMarkdownExtensions),
);

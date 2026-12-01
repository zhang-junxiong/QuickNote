import { GFM, InlineContext, parser, type MarkdownExtension } from "@lezer/markdown";
import { withFrontMatter } from "./front-matter-parser";
import { scanNoteImageTag } from "./note-image";
import { isPrintPageBreak } from "./page-break-syntax";
import { typographicSyntaxExtension } from "./typographic-syntax";

const punctuation = /[\p{P}\p{S}]/u;
const cjkPunctuation = /[\u3000-\u303f\uff00-\uffef]/u;
const horizontalSpace = /[\t\p{Zs}]/u;

const cjkStrong: MarkdownExtension = {
  parseInline: [
    {
      name: "CjkStrong",
      before: "Emphasis",
      parse(context, next, start) {
        if (
          next !== 42 ||
          context.char(start + 1) !== 42 ||
          context.char(start + 2) === 42 ||
          context.char(start - 1) === 42
        ) {
          return -1;
        }

        // Chinese punctuation commonly abuts the next word or number after a
        // bold run. Also recognize older runs with spaces before the closing **.
        let previous = start;
        while (
          previous > context.offset &&
          horizontalSpace.test(context.slice(previous - 1, previous))
        ) {
          previous -= 1;
        }
        const closingContext = context.slice(previous - 1, previous);
        if (!cjkPunctuation.test(closingContext) || !punctuation.test(closingContext)) return -1;

        const before = context.slice(start - 1, start);
        const after = context.slice(start + 2, start + 3);
        const opens =
          Boolean(after) &&
          !/\s/u.test(after) &&
          (!punctuation.test(after) || !before || /\s/u.test(before) || punctuation.test(before));
        return context.addDelimiter(InlineContext.emphasisAsterisk, start, start + 2, opens, true);
      },
    },
  ],
};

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
  cjkStrong,
  typographicSyntaxExtension,
  noteImage,
  printPageBreak,
];
export const quicknoteMarkdownParser = withFrontMatter(
  parser.configure(quicknoteMarkdownExtensions),
);

import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { readCalloutLine } from "./callouts";
import { scanFootnotes } from "./footnote-syntax";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";
import { createListMarkerFormatter } from "./list-marker";
import { linkReferences } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { parseNoteImageTag } from "./note-image";
import { tableInlinePlainText, tableLinkReferences } from "./table-inline";

const parsedDocuments = new WeakMap<Text, Tree>();
const footnotesByDocument = new WeakMap<Text, ReturnType<typeof scanFootnotes>>();
export const unescapeMarkdown = new MarkdownIt().utils.unescapeAll;

interface TextReplacement {
  from: number;
  to: number;
  text: string;
}

interface ClipboardRendering {
  replacements: readonly TextReplacement[];
  renderTableCell: (source: string, links: ReturnType<typeof tableLinkReferences>) => string;
}

export function completeMarkdownTree(state: EditorState) {
  if (syntaxTreeAvailable(state, state.doc.length)) return syntaxTree(state);
  const cached = parsedDocuments.get(state.doc);
  if (cached) return cached;
  const tree = quicknoteMarkdownParser.parse(state.doc.toString());
  parsedDocuments.set(state.doc, tree);
  return tree;
}

export function renderedMarkdownText(
  state: EditorState,
  tree: Tree,
  from: number,
  to: number,
  clipboard?: ClipboardRendering,
): string {
  const forStatistics = !clipboard;
  const edits: TextReplacement[] = [...(clipboard?.replacements ?? [])];
  const formatListMarker = forStatistics ? null : createListMarkerFormatter(state.doc);
  const replace = (start: number, end: number, text = "") => {
    if (start < end && start < to && from < end) edits.push({ from: start, to: end, text });
  };
  const spaceAfter = (position: number, bound: number) =>
    state.sliceDoc(position, bound).match(/^[ \t]*/)?.[0].length ?? 0;

  const noteDefinitions = new Set<number>();
  if (forStatistics) {
    const frontMatter = scanFrontMatter(
      state.doc.sliceString(0, Math.min(state.doc.length, maxFrontMatterLength + 2)),
    );
    if (frontMatter) replace(frontMatter.from, frontMatter.nextLineFrom);
    let footnotes = footnotesByDocument.get(state.doc);
    if (!footnotes) {
      footnotes = scanFootnotes(state.doc.toString());
      footnotesByDocument.set(state.doc, footnotes);
    }
    for (const marker of footnotes.markers) {
      if (marker.from >= to) break;
      if (marker.kind === "definition") noteDefinitions.add(marker.from);
      replace(marker.from, marker.kind === "definition" ? marker.markerTo : marker.to);
    }
  }

  let references: ReturnType<typeof linkReferences> | undefined;
  tree.iterate({
    from,
    to,
    enter({ name, node, from: start, to: end }) {
      switch (name) {
        case "TaskMarker":
          if (forStatistics) replace(start, end);
          else if (from <= start && end <= to) {
            replace(start, end, /^\[[xX]\]$/.test(state.sliceDoc(start, end)) ? "☑" : "☐");
          }
          break;
        case "ListMark": {
          if (!formatListMarker) {
            replace(start, end);
            break;
          }
          const editingMarker = state.selection.ranges.some(
            (range) => range.empty && range.from >= start && range.from <= end,
          );
          if (!editingMarker && from <= start && end <= to) {
            const label = formatListMarker(node);
            if (label !== null) replace(start, end, label);
          }
          break;
        }
        case "Paragraph":
          if (forStatistics && node.parent?.name === "Document") {
            const line = state.doc.lineAt(start);
            if (end <= line.to && /^ {0,3}\[toc\][ \t]*$/i.test(line.text)) {
              references ??= linkReferences(state, tree);
              if (!references.has("toc")) replace(line.from, line.to);
            }
          }
          break;
        case "LinkReference":
          if (forStatistics) {
            const label = node.getChild("LinkLabel");
            if (!label || !noteDefinitions.has(label.from)) replace(start, end);
            return false;
          }
          break;
        case "Blockquote":
          if (forStatistics && node.parent?.name === "Document") {
            const line = state.doc.lineAt(start);
            const marker = readCalloutLine(line.text);
            if (marker && node.getChild("Paragraph")?.from === line.from + marker.start) {
              replace(line.from + marker.start, line.from + marker.start + marker.raw.length);
            }
          }
          break;
        case "Entity":
          if (forStatistics || (from <= start && end <= to)) {
            const source = state.sliceDoc(start, end);
            const decoded = unescapeMarkdown(source);
            if (decoded !== source) replace(start, end, from <= start && end <= to ? decoded : "");
          }
          break;
        case "Escape":
          replace(start, start + 1);
          break;
        case "HardBreak":
        case "HorizontalRule":
          if (forStatistics) replace(start, end, "\n");
          break;
        case "PrintPageBreak":
          if (forStatistics) replace(start, end);
          else if (from <= start && end <= to) replace(start, end, "分页符");
          break;
        case "HeaderMark": {
          const line = state.doc.lineAt(start);
          if (node.parent?.name.startsWith("SetextHeading")) {
            replace(line.from - 1, line.to);
          } else if (node.parent?.from === start) {
            replace(start, end + spaceAfter(end, line.to));
          } else {
            const padding = state.sliceDoc(line.from, start).match(/[ \t]*$/)?.[0].length ?? 0;
            replace(start - padding, end);
          }
          break;
        }
        case "EmphasisMark":
        case "StrikethroughMark":
        case "TypographicMark":
        case "TypographicEscape":
        case "CodeMark":
          replace(start, end);
          break;
        case "Link":
        case "Image": {
          const [opening, closing] = node.getChildren("LinkMark");
          if (opening && closing) {
            replace(start, opening.to);
            replace(closing.from, end);
          }
          break;
        }
        case "QuickNoteImage": {
          if (from <= start && end <= to) {
            const image = parseNoteImageTag(state.sliceDoc(start, end));
            if (image) replace(start, end, image.alt);
          }
          break;
        }
        case "Autolink":
          for (const marker of node.getChildren("LinkMark")) replace(marker.from, marker.to);
          break;
        case "QuoteMark":
          replace(start, state.sliceDoc(end, end + 1) === " " ? end + 1 : end);
          break;
        case "FencedCode": {
          const openLine = state.doc.lineAt(start);
          replace(start, Math.min(end, openLine.to + 1));
          const marks = node.getChildren("CodeMark");
          const closing = marks[1];
          if (closing) {
            const closeLine = state.doc.lineAt(closing.from);
            replace(closeLine.from - 1, end);
          }
          return false;
        }
        case "CodeBlock":
          return false;
        case "TableHeader":
        case "TableRow": {
          let previous = start;
          for (const cell of node.getChildren("TableCell")) {
            const bothCellsSelected = previous > start && from < previous && to > cell.from;
            replace(previous, cell.from, bothCellsSelected ? "\t" : "");
            previous = cell.to;
          }
          replace(previous, end);
          break;
        }
        case "TableDelimiter":
          if (node.parent?.name === "Table") {
            replace(state.doc.lineAt(start).from - 1, end);
          }
          break;
        case "TableCell":
          if (from <= start && end <= to) {
            const source = state.sliceDoc(start, end);
            const links = tableLinkReferences(state.doc);
            const text = clipboard
              ? clipboard.renderTableCell(source, links)
              : tableInlinePlainText(source, links);
            replace(start, end, text);
            return false;
          }
          break;
      }
      return undefined;
    },
  });

  let position = from;
  let result = "";
  for (const edit of edits.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (edit.to <= position) continue;
    if (edit.from >= position) result += state.sliceDoc(position, edit.from) + edit.text;
    position = Math.min(to, edit.to);
  }
  return result + state.sliceDoc(position, to);
}

/** Extracts contextual readable text without touching the editor, its selection, or the clipboard. */
export function markdownWritingText(state: EditorState, from: number, to: number) {
  return renderedMarkdownText(state, completeMarkdownTree(state), from, to);
}

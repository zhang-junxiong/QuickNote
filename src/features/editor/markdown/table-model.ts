import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorState, type ChangeSpec, type Text } from "@codemirror/state";
import { parsedDocument } from "./document-structure";
import { LARGE_DOCUMENT } from "./document-text";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { tableBreakTagEnd } from "./markdown-it-table-break";
import { inlineMathAt, scanMarkdownMath } from "./math-syntax";
import { planBlockParagraph } from "./paragraph-placement";

function tableTree(state: EditorState, at: number) {
  if (syntaxTreeAvailable(state, state.doc.length)) return syntaxTree(state);
  if (state.doc.length >= LARGE_DOCUMENT) {
    // Use only complete GFM table nodes. Never treat a partial table near the
    // parse frontier as a complete replacement widget.
    const tree = ensureSyntaxTree(state, Math.min(state.doc.length, at + 4096), 5);
    if (tree) {
      let node = tree.resolveInner(at, 1);
      while (node.parent && node.name !== "Table") node = node.parent;
      if (node.name === "Table" && node.to < tree.length && syntaxTreeAvailable(state, node.to + 1))
        return tree;
    }
  }
  return parsedDocument(state.doc);
}

export interface CellRange {
  from: number;
  to: number;
}

export interface TableCellPoint {
  row: number;
  col: number;
}

export interface TableCellRegion {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function tableCellRegion(anchor: TableCellPoint, head: TableCellPoint): TableCellRegion {
  return {
    top: Math.min(anchor.row, head.row),
    bottom: Math.max(anchor.row, head.row),
    left: Math.min(anchor.col, head.col),
    right: Math.max(anchor.col, head.col),
  };
}

export type TableAlignment = "left" | "center" | "right" | "none";

export const MAX_PASTE_ROWS = 1001;
export const MAX_PASTE_COLUMNS = 30;

export interface TableData {
  start: number;
  end: number;
  rows: string[][];
  sourceRows: string[][];
  rowRanges: CellRange[][];
  rowLineRanges: CellRange[];
  delimiter: string[];
  delimiterRanges: CellRange[];
  alignments: TableAlignment[];
  columnCount: number;
  headerLineFrom: number;
  delimiterLineFrom: number;
  delimiterLineTo: number;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** GFM removes the structural pipe escape before parsing inline content. */
export function decodeTablePipes(source: string, skipped?: (offset: number) => void): string {
  return source.replace(/(\\+)\|/g, (match, escapes: string, offset: number) => {
    if (escapes.length % 2 === 0) return match;
    skipped?.(offset + escapes.length - 1);
    return escapes.slice(1) + "|";
  });
}

/** Escape table separators in existing inline Markdown without changing its other escapes. */
export function encodeTablePipes(source: string): string {
  return source.replace(/(\\*)\|/g, (match, escapes: string) =>
    escapes.length % 2 === 1 ? match : "\\" + match,
  );
}

const cellInlinePrefix = "x ";
const cellBreakTag = "<br>";
const tableCellBreakParser = quicknoteMarkdownParser.configure({
  defineNodes: ["TableCellMath"],
  parseInline: [
    {
      name: "TableCellMath",
      before: "HTMLTag",
      parse(context, next, from) {
        if (next !== 36) return -1;
        const range = inlineMathAt(context.text, from - context.offset);
        if (!range) return -1;
        return context.addElement(context.elt("TableCellMath", from, range.to + context.offset));
      },
    },
  ],
});

/** Find actual inline hard-break tags in the raw cell, without treating other HTML as markup. */
export function tableCellBreakSpans(text: string): CellRange[] {
  if (!/<br[\s/>]/i.test(text)) return [];
  const source = cellInlinePrefix + text;
  const result: CellRange[] = [];
  tableCellBreakParser.parse(source).iterate({
    enter({ name, from, to }) {
      if (name === "Image") return false;
      if (name === "HTMLTag" && tableBreakTagEnd(source, from, to) === to) {
        result.push({ from: from - cellInlinePrefix.length, to: to - cellInlinePrefix.length });
      }
      return undefined;
    },
  });
  return result;
}

/** Keep a logical cell on one Markdown row. Literal inline syntax retains native whitespace. */
export function encodeTableCellBreaks(text: string): string {
  if (!/[\r\n]/.test(text)) return text;
  const normalized = text.replace(/\r\n?/g, "\n");
  const encoded = normalized.replaceAll("\n", cellBreakTag);
  const breaks = new Set(tableCellBreakSpans(encoded).map(({ from }) => from));
  let added = 0;
  return normalized.replace(/\n/g, (_character, offset: number) => {
    const semantic = breaks.has(offset + added);
    added += cellBreakTag.length - 1;
    return semantic ? cellBreakTag : " ";
  });
}

/** Inline regions where a backslash is literal apart from the table's pipe escape. */
export function tableCellLiteralSpans(text: string, preserveScripts = false): CellRange[] {
  // Treat even a cell beginning with three backticks as inline Markdown.
  const prefix = cellInlinePrefix;
  const source = prefix + text;
  const ranges = scanMarkdownMath(source)
    .filter(({ display }) => !display)
    .map(({ bodyFrom, bodyTo }) => ({
      from: bodyFrom - prefix.length,
      to: bodyTo - prefix.length,
    }));
  const scripts: CellRange[] = [];
  const needsScripts = preserveScripts && text.includes("\\") && /[~^]/.test(text);
  if (text.includes("`") || needsScripts) {
    quicknoteMarkdownParser.parse(source).iterate({
      enter({ name, from, to, node }) {
        if (name === "InlineCode") {
          const open = node.firstChild;
          const close = node.lastChild;
          if (open?.name === "CodeMark" && close?.name === "CodeMark" && open.to <= close.from) {
            ranges.push({ from: open.to - prefix.length, to: close.from - prefix.length });
          }
          return false;
        }
        if (needsScripts && (name === "Subscript" || name === "Superscript")) {
          scripts.push({ from: from - prefix.length, to: to - prefix.length });
        }
        return undefined;
      },
    });
  }
  for (const range of scripts) {
    // A math/formatted span needs only the same structural pipe handling.
    if (!ranges.some((span) => span.from < range.to && range.from < span.to)) ranges.push(range);
  }
  return ranges.sort((a, b) => a.from - b.from);
}

function mapCellSyntax(
  text: string,
  plain: (source: string, offset: number) => string,
  inline: (source: string, offset: number) => string,
  preserveScripts: boolean,
): string {
  let start = 0;
  let result = "";
  for (const { from, to } of tableCellLiteralSpans(text, preserveScripts)) {
    result += plain(text.slice(start, from), start) + inline(text.slice(from, to), from);
    start = to;
  }
  return result + plain(text.slice(start), start);
}

export function unescapeCellText(text: string): string {
  return decodeCellText(text);
}

function decodeCellText(text: string, skipped?: (offset: number) => void): string {
  const breaks = tableCellBreakSpans(text);
  if (!breaks.length) return decodeCellEscapes(text, skipped);
  const escapes: number[] = [];
  const decoded = decodeCellEscapes(text, (offset) => escapes.push(offset));
  let escapeIndex = 0;
  let previous = 0;
  let result = "";
  for (const { from, to } of breaks) {
    while (escapeIndex < escapes.length && escapes[escapeIndex]! < from) {
      skipped?.(escapes[escapeIndex]!);
      escapeIndex += 1;
    }
    result += decoded.slice(previous, from - escapeIndex) + "\n";
    previous = to - escapeIndex;
    // The final source unit represents the native LF. A raw caret inside the
    // tag remains before it, and selecting that LF includes the entire tag.
    for (let index = from; skipped && index < to - 1; index += 1) skipped(index);
  }
  for (; skipped && escapeIndex < escapes.length; escapeIndex += 1) skipped(escapes[escapeIndex]!);
  return result + decoded.slice(previous);
}

function decodeCellEscapes(text: string, skipped?: (offset: number) => void): string {
  if (!text.includes("\\")) return text;
  return mapCellSyntax(
    text,
    (source, offset) => unescapePlainCell(source, skipped && ((index) => skipped(offset + index))),
    (source, offset) => decodeTablePipes(source, skipped && ((index) => skipped(offset + index))),
    true,
  );
}

/** Map native cell selection boundaries back to the original Markdown, including escapes. */
export function tableCellSourceRange(source: string, selection: CellRange): CellRange {
  let { from, to } = selection;
  decodeCellText(source, (offset) => {
    // An escape at the start of a selected character belongs to that character.
    if (offset < from) from += 1;
    if (offset < to) to += 1;
  });
  return { from, to };
}

function unescapePlainCell(text: string, skipped?: (offset: number) => void): string {
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (character === "\\" && (next === "|" || next === "\\")) {
      skipped?.(index);
      output += next;
      index += 1;
    } else {
      output += character;
    }
  }
  return output;
}

export function escapeCellText(text: string): string {
  return escapeCell(text, false);
}

/** A native cell editor accepts Markdown escapes in addition to plain cell contents. */
export function escapeEditedCellText(text: string, original?: string, editEnd?: number): string {
  const encoded = escapeCell(text, true);
  if (!original || !/[\\<]/.test(original) || original === encoded) return encoded;

  // A textarea decodes source spellings such as <BR /> and escaped pipes.
  // Keep the bytes on either side of the native edit, using the full new
  // Markdown for context when encoding code, math, and other inline syntax.
  const before = unescapeCellText(original);
  const after = unescapeCellText(encoded);
  const shorter = Math.min(before.length, after.length);
  // Native input leaves the caret after the change. When equal characters
  // repeat, anchor the unchanged tail there (e.g. inserting between two LFs).
  let suffix = 0;
  const tail =
    editEnd !== undefined && after === text ? Math.min(shorter, after.length - editEnd) : 0;
  while (suffix < tail && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  let prefix = 0;
  while (prefix + suffix < shorter && before[prefix] === after[prefix]) prefix++;
  while (prefix + suffix < shorter && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  const oldRange = tableCellSourceRange(original, { from: prefix, to: before.length - suffix });
  const newRange = tableCellSourceRange(encoded, { from: prefix, to: after.length - suffix });
  const joined =
    original.slice(0, oldRange.from) +
    encoded.slice(newRange.from, newRange.to) +
    original.slice(oldRange.to);
  let safe = encodeTablePipes(joined);
  // A newly exposed odd backslash would consume a compact row's next separator.
  if (isEscaped(safe, safe.length) && !isEscaped(original, original.length)) safe += "\\";
  return unescapeCellText(safe) === after ? safe : encoded;
}

function escapeCell(text: string, preserveMarkdownEscapes: boolean): string {
  const escaped = /[\\|]/.test(text)
    ? mapCellSyntax(
        text,
        (source) => escapePlainCell(source, preserveMarkdownEscapes),
        encodeTablePipes,
        preserveMarkdownEscapes,
      )
    : text;
  return encodeTableCellBreaks(escaped);
}

function escapePlainCell(text: string, preserveMarkdownEscapes: boolean): string {
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (character === "\\") {
      const inlineEscape = next && next !== "|" && next !== "\\" && /^[!-/:-@[-`{-~]$/.test(next);
      output += preserveMarkdownEscapes && inlineEscape ? "\\" : "\\\\";
    } else if (character === "|") output += "\\|";
    else output += character;
  }
  return output;
}

function splitCellSegments(lineText: string): Array<{ start: number; end: number }> {
  const pipes: number[] = [];
  for (let index = 0; index < lineText.length; index += 1) {
    if (lineText[index] === "|" && !isEscaped(lineText, index)) pipes.push(index);
  }
  if (!pipes.length) return [];

  const firstNonSpace = lineText.length - lineText.trimStart().length;
  const lastNonSpace = lineText.trimEnd().length;
  const hasLeadingPipe = pipes[0] === firstNonSpace;
  const hasTrailingPipe = pipes[pipes.length - 1] === lastNonSpace - 1;

  const segments: Array<{ start: number; end: number }> = [];
  let segmentStart = 0;
  for (const pipe of pipes) {
    if (pipe === firstNonSpace && hasLeadingPipe) {
      segmentStart = pipe + 1;
      continue;
    }
    segments.push({ start: segmentStart, end: pipe });
    segmentStart = pipe + 1;
  }
  if (!hasTrailingPipe) {
    segments.push({ start: segmentStart, end: lineText.length });
  }
  return segments;
}

/** 解析一行表格的单元格，允许有/无首尾管道，返回精确源码 range。 */
export function splitCells(
  lineText: string,
  lineFrom = 0,
): Array<{ text: string; from: number; to: number }> {
  return splitCellSegments(lineText).map((segment) => {
    const raw = lineText.slice(segment.start, segment.end);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const contentStart =
      segment.start + (leading === raw.length ? Math.ceil(leading / 2) : leading);
    const contentEnd = Math.max(contentStart, segment.end - trailing);
    return {
      text: unescapeCellText(lineText.slice(contentStart, contentEnd)),
      from: lineFrom + contentStart,
      to: lineFrom + contentEnd,
    };
  });
}

export function isDelimiterLine(text: string): boolean {
  const cells = splitCells(text);
  if (!cells.length) return false;
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell.text));
}

export function handwrittenTableWidth(text: string): number {
  const heading = text.trimEnd();
  if (!/^ {0,3}\|/.test(heading) || !heading.endsWith("|")) return 0;
  if (isEscaped(heading, heading.length - 1) || isDelimiterLine(heading)) return 0;
  const cells = splitCells(heading);
  return cells.some((cell) => cell.text) ? cells.length : 0;
}

export function alignmentOf(cell: string): TableAlignment {
  const trimmed = cell.trim();
  const left = trimmed.startsWith(":");
  const right = trimmed.endsWith(":");
  if (left && right) return "center";
  if (left) return "left";
  if (right) return "right";
  return "none";
}

export function alignmentMarker(alignment: TableAlignment): string {
  switch (alignment) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

export function parseTableAt(state: EditorState, start: number): TableData | null {
  if (start < 0 || start > state.doc.length) return null;
  const headerLine = state.doc.lineAt(start);
  if (headerLine.from !== start) return null;
  if (!headerLine.text.includes("|")) return null;
  if (headerLine.number >= state.doc.lines) return null;

  const delimiterLine = state.doc.line(headerLine.number + 1);
  if (!isDelimiterLine(delimiterLine.text)) return null;

  const first = headerLine.from + headerLine.text.length - headerLine.text.trimStart().length;
  let node = tableTree(state, first).resolveInner(first, 1);
  while (node.parent && node.name !== "Table") node = node.parent;
  if (node.name !== "Table" || node.parent?.name !== "Document" || node.from !== first) {
    return null;
  }

  const headerCells = splitCells(headerLine.text, headerLine.from);
  const delimiterCells = splitCells(delimiterLine.text, delimiterLine.from);
  if (!headerCells.length || !delimiterCells.length) return null;

  const lines = [headerLine, delimiterLine];
  const endLine = state.doc.lineAt(node.to);
  for (let number = delimiterLine.number + 1; number <= endLine.number; number += 1) {
    lines.push(state.doc.line(number));
  }

  const rows: string[][] = [];
  const sourceRows: string[][] = [];
  const rowRanges: CellRange[][] = [];
  const rowLineRanges: CellRange[] = [];
  const pushRow = (cells: ReturnType<typeof splitCells>, line: { from: number; to: number }) => {
    rows.push(cells.map((cell) => cell.text));
    sourceRows.push(cells.map((cell) => state.sliceDoc(cell.from, cell.to)));
    rowRanges.push(cells.map((cell) => ({ from: cell.from, to: cell.to })));
    rowLineRanges.push({ from: line.from, to: line.to });
  };

  pushRow(headerCells, headerLine);
  for (let index = 2; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    const cells = splitCells(line.text, line.from);
    if (!cells.length) {
      const from = line.from + line.text.length - line.text.trimStart().length;
      cells.push({
        from,
        to: line.from + line.text.trimEnd().length,
        text: unescapeCellText(line.text.trim()),
      });
    }
    pushRow(cells, line);
  }

  const columnCount = Math.max(...rows.map((row) => row.length), delimiterCells.length, 1);

  return {
    start: headerLine.from,
    end: lines[lines.length - 1]?.to ?? headerLine.to,
    rows,
    sourceRows,
    rowRanges,
    rowLineRanges,
    delimiter: delimiterCells.map((cell) => cell.text),
    delimiterRanges: delimiterCells.map((cell) => ({ from: cell.from, to: cell.to })),
    alignments: Array.from({ length: columnCount }, (_, index) =>
      alignmentOf(delimiterCells[index]?.text ?? ""),
    ),
    columnCount,
    headerLineFrom: headerLine.from,
    delimiterLineFrom: delimiterLine.from,
    delimiterLineTo: delimiterLine.to,
  };
}

/** Find the editable cell nearest to a source position on a rendered table row. */
export function tableCellAtSource(
  state: EditorState,
  position: number,
): { tableStart: number; row: number; col: number; caret: number } | null {
  if (!Number.isInteger(position) || position < 0 || position > state.doc.length) return null;
  const line = state.doc.lineAt(position);
  const startOfContent = line.from + line.text.length - line.text.trimStart().length;
  let node = tableTree(state, startOfContent).resolveInner(startOfContent, 1);
  while (node.parent && node.name !== "Table") node = node.parent;
  if (node.name !== "Table" || node.parent?.name !== "Document") return null;

  const header = state.doc.lineAt(node.from);
  const offset = line.number - header.number;
  if (offset === 1) return null;
  const row = offset === 0 ? 0 : offset - 1;
  const table = parseTableAt(state, header.from);
  const ranges = table?.rowRanges[row];
  if (!ranges?.length || table?.rowLineRanges[row]?.from !== line.from) return null;

  let col = 0;
  let closest = Infinity;
  for (const [index, range] of ranges.entries()) {
    const distance = Math.max(range.from - position, position - range.to, 0);
    if (distance >= closest) continue;
    col = index;
    closest = distance;
  }
  const range = ranges[col]!;
  const source = state.sliceDoc(range.from, range.to);
  let rawCaret = Math.max(0, Math.min(position - range.from, source.length));
  if ((source.codePointAt(rawCaret - 1) ?? 0) > 0xffff) rawCaret -= 1;
  let caret = rawCaret;
  decodeCellText(source, (skipped) => {
    if (skipped < rawCaret) caret -= 1;
  });
  return { tableStart: header.from, row, col, caret };
}

export function findTables(state: EditorState, from: number, to: number): TableData[] {
  const tables: TableData[] = [];
  let line = state.doc.lineAt(Math.max(0, Math.min(from, state.doc.length)));
  while (line.from <= to) {
    if (line.text.includes("|")) {
      const table = parseTableAt(state, line.from);
      if (table) {
        tables.push(table);
        if (table.end >= state.doc.length) break;
        line = state.doc.lineAt(table.end + 1);
        continue;
      }
    }
    if (line.number >= state.doc.lines) break;
    line = state.doc.line(line.number + 1);
  }
  return tables;
}

/** Keep the writing line separated from the table and any neighboring block. */
export function planTableParagraph(table: TableData, doc: Text, side: "before" | "after") {
  return planBlockParagraph({ from: table.start, to: table.end }, doc, side);
}

export function serializeRow(cells: string[]): string {
  return `| ${cells.map(encodeTableCellBreaks).join(" | ")} |`;
}

export function serializeDelimiter(cells: string[]): string {
  return `| ${cells.map((cell) => cell.trim() || "---").join(" | ")} |`;
}

function serializeTable(rows: string[][], delimiter: string[]): string {
  return [
    serializeRow(rows[0] ?? []),
    serializeDelimiter(delimiter),
    ...rows.slice(1).map(serializeRow),
  ].join("\n");
}

export function tableToMarkdown(table: TableData): string {
  const { rows, delimiter } = normalize(table);
  return serializeTable(rows, delimiter);
}

const sourceGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wideSourceGrapheme =
  /[\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]|\ufe0f|\u20e3|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
// A formatted draft must still fit the backend's existing note save limit.
const maxFormattedNoteBytes = 8 * 1024 * 1024;

function sourceCellWidth(text: string, from: number, tabSize: number) {
  let column = from;
  for (const { segment } of sourceGraphemes.segment(text)) {
    if (segment === "\t") column += tabSize - (column % tabSize);
    else if (/^[\p{Mark}\p{Control}\p{Format}]+$/u.test(segment)) continue;
    else column += !/^[\uff61-\uffdc]/u.test(segment) && wideSourceGrapheme.test(segment) ? 2 : 1;
  }
  return column - from;
}

function rawSourceCells(line: string) {
  const segments = splitCellSegments(line);
  const raw = segments.length ? segments.map(({ start, end }) => line.slice(start, end)) : [line];
  return raw.map((cell) => cell.replace(/^[ \t]+|[ \t]+$/g, ""));
}

/** Explicitly align source pipes without rewriting cell content or filling out ragged rows. */
export function tidyTableSource(state: EditorState, start: number): ChangeSpec | null {
  const table = parseTableAt(state, start);
  if (!table) return null;
  const original = state.sliceDoc(table.start, table.end);
  const lines = original.split("\n");
  const indent = /^[ \t]*/.exec(lines[0]!)![0];
  const rawRows = lines.map(rawSourceCells);
  const sourceColumns = Array.from({ length: table.columnCount }, (): string[] => []);
  for (const [row, cells] of rawRows.entries()) {
    if (row === 1) continue;
    for (const [col, cell] of cells.entries()) sourceColumns[col]?.push(cell);
  }

  let columnStart = sourceCellWidth(indent, 0, state.tabSize) + 2;
  const sizes = sourceColumns.map((cells, column) => {
    const from = columnStart;
    const delimiter = table.delimiter[column];
    const left = delimiter?.startsWith(":") ? 1 : 0;
    const right = delimiter?.endsWith(":") ? 1 : 0;
    let width = delimiter ? Math.max(delimiter.length, 3 + left + right) : 0;
    for (const text of cells) width = Math.max(width, sourceCellWidth(text, from, state.tabSize));
    columnStart += width + 3;
    return { from, width, left, right };
  });

  let length = 0;
  const formatted: string[] = [];
  for (const [row, cells] of rawRows.entries()) {
    const parts: string[] = [];
    length += indent.length + 2;
    for (const [col, cell] of cells.entries()) {
      const size = sizes[col];
      if (!size) return null;
      const padding = size.width - sourceCellWidth(cell, size.from, state.tabSize);
      if (padding < 0) return null;
      length += cell.length + padding + 3;
      if (length > maxFormattedNoteBytes) return null;
      parts.push(
        row === 1
          ? ":".repeat(size.left) +
              "-".repeat(size.width - size.left - size.right) +
              ":".repeat(size.right)
          : cell + " ".repeat(padding),
      );
    }
    formatted.push(`${indent}| ${parts.join(" | ")} |`);
  }
  const insert = formatted.join("\n");
  if (insert === original) return null;
  const change = { from: table.start, to: table.end, insert };
  const doc = state.changes(change).apply(state.doc);
  if (new TextEncoder().encode(doc.toString()).length > maxFormattedNoteBytes) return null;
  const verified = parseTableAt(EditorState.create({ doc }), start);
  if (
    !verified ||
    verified.end !== start + insert.length ||
    verified.columnCount !== table.columnCount ||
    verified.alignments.some((alignment, col) => alignment !== table.alignments[col]) ||
    verified.sourceRows.length !== table.sourceRows.length ||
    verified.sourceRows.some((row, index) => {
      const old = table.sourceRows[index]!;
      return row.length !== old.length || row.some((cell, col) => cell !== old[col]);
    })
  )
    return null;
  return change;
}

/** Clear existing cells, keeping padding, alignments and neighboring source intact. */
export function clearTableRegion(
  table: TableData,
  region: TableCellRegion,
  doc: Text,
): ChangeSpec | null {
  const { top, bottom, left, right } = region;
  if (
    ![top, bottom, left, right].every(Number.isInteger) ||
    top < 0 ||
    left < 0 ||
    top > bottom ||
    left > right ||
    bottom >= table.rows.length ||
    right >= table.columnCount
  ) {
    return null;
  }

  const changes: ChangeSpec[] = [];
  for (let row = top; row <= bottom; row += 1) {
    const ranges = table.rowRanges[row]!;
    const line = table.rowLineRanges[row]!;
    const source = doc.sliceString(line.from, line.to).trim();
    const hasLeadingPipe = source.startsWith("|");
    const hasTrailingPipe = source.endsWith("|") && !isEscaped(source, source.length - 1);
    for (let col = left; col <= right && col < ranges.length; col += 1) {
      const range = ranges[col]!;
      if (range.from === range.to) continue;
      // Without an edge pipe, the next separator would become an edge instead of
      // preserving the emptied cell. A formerly bare row needs both edges.
      const leading = col === 0 && !hasLeadingPipe ? "| " : "";
      const trailing = col === ranges.length - 1 && !hasTrailingPipe ? " |" : "";
      changes.push({ ...range, insert: leading + trailing });
    }
  }
  return changes;
}

/** Replace one rectangle, without re-escaping the existing cell Markdown. */
export function pasteTableCells(
  table: TableData,
  doc: Text,
  row: number,
  column: number,
  cells: readonly (readonly string[])[],
): ChangeSpec | null {
  const sourceWidth = cells[0]?.length ?? 0;
  if (
    !Number.isInteger(row) ||
    !Number.isInteger(column) ||
    row < 0 ||
    row >= table.rows.length ||
    column < 0 ||
    column >= table.columnCount ||
    !sourceWidth ||
    sourceWidth > MAX_PASTE_COLUMNS ||
    cells.length > MAX_PASTE_ROWS ||
    cells.some((line) => line.length !== sourceWidth)
  ) {
    return null;
  }

  const height = Math.max(table.rows.length, row + cells.length);
  const width = Math.max(table.columnCount, column + sourceWidth);
  if (
    height > Math.max(MAX_PASTE_ROWS, table.rows.length) ||
    width > Math.max(MAX_PASTE_COLUMNS, table.columnCount)
  ) {
    return null;
  }

  const pasted = cells.map((line) => line.map(tablePasteCellSource));
  if (
    height !== table.rows.length ||
    width !== table.columnCount ||
    table.delimiter.length !== width
  ) {
    const rows = Array.from({ length: height }, (_, index) =>
      normalizeRow(table.sourceRows[index] ?? [], width),
    );
    pasted.forEach((line, offset) => rows[row + offset]!.splice(column, sourceWidth, ...line));
    return {
      from: table.start,
      to: table.end,
      insert: serializeTable(rows, normalizeRow(table.delimiter, width)),
    };
  }

  return pasted.flatMap((line, offset): ChangeSpec[] => {
    const target = row + offset;
    const source = table.sourceRows[target]!;
    const ranges = table.rowRanges[target]!;
    const rowLine = table.rowLineRanges[target]!;
    if (line.every((value, index) => value === source[column + index])) return [];
    if (ranges.length < column + sourceWidth || ranges.length === 1) {
      // A short row can be a bare line. Keep it in the table when filling it in.
      const updated = normalizeRow(source, width);
      updated.splice(column, sourceWidth, ...line);
      return [{ ...rowLine, insert: serializeRow(updated) }];
    }
    return replaceTableCellRanges(
      source,
      ranges,
      doc.sliceString(rowLine.from, rowLine.to).trim(),
      column,
      line,
    );
  });
}

function tablePasteCellSource(value: string): string {
  const text = encodeTableCellBreaks(value);
  // A trailing escape must not absorb the existing separator in a tightly spaced row.
  const trailingEscapes = text.match(/\\+$/)?.[0].length ?? 0;
  return encodeTablePipes(trailingEscapes % 2 ? text + "\\" : text);
}

function replaceTableCellRanges(
  source: string[],
  ranges: CellRange[],
  raw: string,
  column: number,
  cells: string[],
): ChangeSpec[] {
  return cells.flatMap((value, index) => {
    const col = column + index;
    if (value === source[col]) return [];
    const trimmed = value.trimStart();
    // Frame empty or block-like edge cells so they cannot open a new block.
    const leading =
      col === 0 &&
      !raw.startsWith("|") &&
      (!trimmed || trimmed !== value || tableCellBlockPrefix.test(trimmed))
        ? "| "
        : "";
    const trailing =
      col === ranges.length - 1 &&
      !trimmed &&
      (!raw.endsWith("|") || isEscaped(raw, raw.length - 1))
        ? " |"
        : "";
    return [{ ...ranges[col]!, insert: leading + value + trailing }];
  });
}

const MAX_TABLE_FILL_BYTES = 2 * 1024 * 1024;

/** Fill an existing selection without normalizing unselected cells or the delimiter. */
export function fillTableRegion(
  table: TableData,
  state: EditorState,
  { top, bottom, left, right }: TableCellRegion,
  value: string,
): ChangeSpec | null {
  const height = bottom - top + 1;
  const width = right - left + 1;
  if (
    ![top, bottom, left, right].every(Number.isInteger) ||
    top < 0 ||
    left < 0 ||
    bottom >= table.rows.length ||
    right >= table.columnCount ||
    height < 1 ||
    width < 1 ||
    height > MAX_PASTE_ROWS ||
    width > MAX_PASTE_COLUMNS ||
    (top === 0 && right >= table.delimiter.length) ||
    value.length * height * width > MAX_TABLE_FILL_BYTES
  )
    return null;

  const cell = tablePasteCellSource(value.trim());
  const encoder = new TextEncoder();
  if (encoder.encode(cell).length * height * width > MAX_TABLE_FILL_BYTES) return null;
  const changes: ChangeSpec[] = [];
  for (let row = top; row <= bottom; row += 1) {
    const ranges = table.rowRanges[row]!;
    const source = table.sourceRows[row]!;
    const line = table.rowLineRanges[row]!;
    const raw = state.sliceDoc(line.from, line.to).trimEnd();
    const append = cell ? Math.max(0, right + 1 - ranges.length) : 0;

    if (ranges.length === 1 && left === 0 && !splitCellSegments(raw).length) {
      if (source[0] !== cell || append) {
        changes.push({ ...ranges[0]!, insert: serializeRow(Array<string>(append + 1).fill(cell)) });
      }
      continue;
    }
    const count = Math.max(0, Math.min(right + 1, ranges.length) - left);
    changes.push(
      ...replaceTableCellRanges(
        source,
        ranges,
        raw.trimStart(),
        left,
        Array<string>(count).fill(cell),
      ),
    );
    if (!append) continue;

    const from = line.from + raw.length;
    const trailingPipe = raw.endsWith("|") && !isEscaped(raw, raw.length - 1);
    const separator = trailingPipe ? "" : isEscaped(raw, raw.length) ? " |" : "|";
    const inserted = Array.from({ length: append }, (_, index) =>
      ranges.length + index < left ? "  |" : ` ${cell} |`,
    );
    changes.push({ from, insert: separator + inserted.join("") });
  }
  if (!changes.length) return changes;

  const update = state.changes(changes);
  const merged = update.apply(state.doc);
  if (encoder.encode(merged.toString()).length > maxFormattedNoteBytes) return null;
  const verified = parseTableAt(EditorState.create({ doc: merged }), table.start);
  return verified?.end === update.mapPos(table.end, 1) &&
    verified.rows.length === table.rows.length &&
    verified.columnCount === table.columnCount
    ? changes
    : null;
}

export type TableMoveAxis = "row" | "column";

export interface TableStructureClipboard {
  axis: TableMoveAxis;
  rows: string[][];
  alignments: readonly TableAlignment[];
}

const tableCellBlockPrefix =
  /^(?:#{1,6}(?:[ \t]|$)|[<>]|`{3,}|~{3,}|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|\[[^\]]+\]:)/;

function moveValue(values: string[], from: number, to: number): string[] {
  values.splice(to, 0, ...values.splice(from, 1));
  return values;
}

/** Reorder a table item using the destination's final zero-based index. */
export function moveTableItem(
  table: TableData,
  doc: Text,
  axis: TableMoveAxis,
  from: number,
  to: number,
): ChangeSpec | null {
  const first = axis === "row" ? 1 : 0;
  const count = axis === "row" ? table.rows.length : table.columnCount;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < first ||
    to < first ||
    from >= count ||
    to >= count ||
    from === to
  ) {
    return null;
  }
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  if (axis === "row") {
    const ranges = table.rowLineRanges.slice(low, high + 1);
    const lines = ranges.map((range) => doc.sliceString(range.from, range.to));
    const before = lines.join("\n");
    const insert = moveValue(lines, from - low, to - low).join("\n");
    return insert === before ? [] : { from: ranges[0]!.from, to: ranges.at(-1)!.to, insert };
  }

  const headerWidth = Math.max(high + 1, table.sourceRows[0]!.length, table.delimiter.length);
  const moveCells = (
    values: string[],
    ranges: CellRange[],
    line: CellRange,
    kind: "header" | "body" | "delimiter",
  ): ChangeSpec[] => {
    const width = kind === "body" ? Math.max(high + 1, values.length) : headerWidth;
    const missing = kind === "delimiter" ? "---" : "";
    const padded = Array.from({ length: width }, (_, index) => values[index] ?? missing);
    const moved = moveValue([...padded], from, to);
    const changed = moved.some((value, index) => value !== padded[index]);
    if (!changed && (width === ranges.length || kind === "body")) {
      return [];
    }
    const raw = doc.sliceString(line.from, line.to).trim();
    // A new empty edge or a block opener moved into the first cell needs a pipe.
    const firstCell = moved[0] ?? "";
    const needsLeadingPipe =
      !raw.startsWith("|") &&
      (!firstCell || (firstCell !== values[0] && tableCellBlockPrefix.test(firstCell)));
    const emptyTrailingCell =
      !moved.at(-1) && (!raw.endsWith("|") || isEscaped(raw, raw.length - 1));
    if (width !== ranges.length || needsLeadingPipe || emptyTrailingCell) {
      const insert = kind === "delimiter" ? serializeDelimiter(moved) : serializeRow(moved);
      return [{ ...line, insert }];
    }
    return moved.flatMap((value, index) => {
      if (value === values[index]) return [];
      const range = ranges[index]!;
      // A bare final cell can end in a single backslash. When moved before a
      // tight separator, keep it literal without changing the cell's source.
      const escapes = value.match(/\\+$/)?.[0].length ?? 0;
      const insert =
        escapes % 2 && doc.sliceString(range.to, range.to + 1) === "|" ? value + " " : value;
      return [{ ...range, insert }];
    });
  };

  const [header, ...body] = table.sourceRows;
  return [
    ...moveCells(header!, table.rowRanges[0]!, table.rowLineRanges[0]!, "header"),
    ...moveCells(
      table.delimiter,
      table.delimiterRanges,
      { from: table.delimiterLineFrom, to: table.delimiterLineTo },
      "delimiter",
    ),
    ...body.flatMap((values, row) =>
      moveCells(values, table.rowRanges[row + 1]!, table.rowLineRanges[row + 1]!, "body"),
    ),
  ];
}

export type TableMutation =
  | "add-row"
  | "add-row-before"
  | "delete-row"
  | "add-column"
  | "add-column-before"
  | "delete-column";

function normalizeRow(row: string[], width: number): string[] {
  const next = [...row];
  while (next.length < width) next.push("");
  if (next.length > width) next.length = width;
  return next;
}

function normalize(table: TableData): { rows: string[][]; delimiter: string[] } {
  const width = table.columnCount;
  return {
    rows: table.sourceRows.map((row) => normalizeRow(row, width)),
    delimiter: normalizeRow(table.delimiter, width).map((cell) =>
      /^:?-+:?$/.test(cell.trim()) ? cell.trim() : "---",
    ),
  };
}

type ColumnSplice = { at: number; removed: number; added: number; source?: readonly string[] };

function spliceBodyRows(
  table: TableData,
  at: number,
  removed: number,
  added: number,
  width: number,
): ChangeSpec {
  const from = at === 1 ? table.delimiterLineTo : table.rowLineRanges[at - 1]!.to;
  const to = removed ? table.rowLineRanges[at + removed - 1]!.to : from;
  const insert = added ? ("\n" + serializeRow(Array<string>(width).fill(""))).repeat(added) : "";
  return { from, to, insert };
}

function spliceColumnLine(
  source: string,
  width: number,
  { at, removed, added, source: pasted }: ColumnSplice,
  kind: "header" | "body" | "delimiter",
): string {
  const indent = source.slice(0, source.length - source.trimStart().length);
  const trailing = source.slice(source.trimEnd().length);
  const line = source.trim();
  const spans = splitCellSegments(line);
  const original = spans.length ? spans.map(({ start, end }) => line.slice(start, end)) : [line];
  const padded = /[ \t]\||\|[ \t]/.test(line) || !spans.length;
  const empty = kind === "delimiter" ? "---" : "";
  const newCell = padded ? " " + empty + " " : empty;
  const cells = [...original];
  const minimum = kind !== "body" ? width : pasted ? at + removed : 0;
  while (cells.length < minimum) cells.push(newCell);
  // A short body row already represents absent cells as empty. Preserve the row if
  // no actual cell shifts; full-width rows continue to spell out appended columns.
  if (at < cells.length || original.length >= width || kind !== "body" || pasted) {
    const inserted = pasted?.map((cell) => (padded ? ` ${cell} ` : cell));
    cells.splice(at, removed, ...(inserted ?? Array<string>(added).fill(newCell)));
  }
  if (cells.length === original.length && cells.every((value, index) => value === original[index]))
    return source;
  if (!cells.length) cells.push(newCell);

  const values = cells.map((cell) => cell.trim());
  const leading = line.startsWith("|");
  const trailingPipe = line.endsWith("|") && !isEscaped(line, line.length - 1);
  const first = values[0]!;
  const leadingPipe =
    leading ||
    !first ||
    tableCellBlockPrefix.test(first) ||
    indent.length + cells[0]!.length - cells[0]!.trimStart().length > 3 ||
    (cells.length === 1 && !trailingPipe);
  // GFM requires the right edge on a delimiter containing only one column.
  const lastPipe = trailingPipe || !values.at(-1) || (kind === "delimiter" && cells.length === 1);
  const renderedCells = cells.map((cell, index) => {
    const escapes = cell.match(/\\+$/)?.[0].length ?? 0;
    return escapes % 2 && (index < cells.length - 1 || lastPipe) ? cell + " " : cell;
  });
  const candidate =
    indent + (leadingPipe ? "|" : "") + renderedCells.join("|") + (lastPipe ? "|" : "") + trailing;
  const parsed = splitCellSegments(candidate);
  return parsed.length === values.length &&
    parsed.every(({ start, end }, index) => candidate.slice(start, end).trim() === values[index])
    ? candidate
    : indent + serializeRow(values) + trailing;
}

function sameSourceRow(row: readonly string[], expected: readonly string[]): boolean {
  return row.length === expected.length && row.every((cell, col) => cell === expected[col]);
}

function normalizeStructureClipboard(
  clip: TableStructureClipboard,
): TableStructureClipboard | null {
  if (!Array.isArray(clip.rows) || !Array.isArray(clip.alignments)) return null;
  const width = clip.alignments.length;
  const height = clip.rows.length;
  if (
    width < 1 ||
    width > MAX_PASTE_COLUMNS ||
    height < 1 ||
    height > MAX_PASTE_ROWS ||
    (clip.axis === "row" ? height !== 1 : clip.axis !== "column" || width !== 1) ||
    !clip.alignments.every((alignment) => ["left", "center", "right", "none"].includes(alignment))
  ) {
    return null;
  }
  const rows: string[][] = [];
  let length = 0;
  for (const row of clip.rows) {
    if (!Array.isArray(row) || row.length !== width) return null;
    const normalized: string[] = [];
    for (const cell of row) {
      if (typeof cell !== "string") return null;
      length += cell.length;
      if (length > MAX_TABLE_FILL_BYTES || /[\r\n]/.test(cell)) return null;
      // Live drafts can include the outer padding that splitCells omits on disk.
      const source = cell.trim();
      if (splitCellSegments(`| ${source} |`).length !== 1) return null;
      normalized.push(source);
    }
    rows.push(normalized);
  }
  return { ...clip, rows };
}

function planStructureRow(
  table: TableData,
  doc: Text,
  target: TableCellPoint,
  clip: TableStructureClipboard,
  replace: boolean,
): { changes: ChangeSpec[]; rows: string[][]; delimiter: string[]; region: TableCellRegion } {
  const at = Math.max(1, target.row);
  const width = Math.max(table.columnCount, clip.alignments.length);
  const pasted = normalizeRow(clip.rows[0]!, width);
  const rows = [...table.sourceRows];
  const delimiter = [...table.delimiter];
  const changes: ChangeSpec[] = [];
  if (width > table.columnCount) {
    const added = width - table.columnCount;
    const column = { at: table.columnCount, added, removed: 0 };
    const header = table.rowLineRanges[0]!;
    const marks = clip.alignments.slice(table.columnCount).map(alignmentMarker);
    const delimiterLine = { from: table.delimiterLineFrom, to: table.delimiterLineTo };
    rows[0] = normalizeRow(rows[0]!, width);
    while (delimiter.length < column.at) delimiter.push("---");
    delimiter.push(...marks);
    changes.push(
      {
        ...header,
        insert: spliceColumnLine(
          doc.sliceString(header.from, header.to),
          column.at,
          column,
          "header",
        ),
      },
      {
        ...delimiterLine,
        insert: spliceColumnLine(
          doc.sliceString(delimiterLine.from, delimiterLine.to),
          column.at,
          { ...column, source: marks },
          "delimiter",
        ),
      },
    );
  }
  if (replace) {
    if (!sameSourceRow(pasted, rows[at]!)) {
      changes.push({ ...table.rowLineRanges[at]!, insert: serializeRow(pasted) });
    }
    rows[at] = pasted;
  } else {
    const from = at === 1 ? table.delimiterLineTo : table.rowLineRanges[at - 1]!.to;
    changes.push({ from, insert: "\n" + serializeRow(pasted) });
    rows.splice(at, 0, pasted);
  }
  return { changes, rows, delimiter, region: { top: at, bottom: at, left: 0, right: width - 1 } };
}

function planStructureColumn(
  table: TableData,
  doc: Text,
  target: TableCellPoint,
  clip: TableStructureClipboard,
  replace: boolean,
): { changes: ChangeSpec[]; rows: string[][]; delimiter: string[]; region: TableCellRegion } {
  const at = target.col;
  const removed = replace ? 1 : 0;
  const width = table.columnCount + 1 - removed;
  const height = Math.max(table.sourceRows.length, clip.rows.length);
  const changes: ChangeSpec[] = [];
  const replaceLine = (
    cells: string[],
    range: CellRange,
    kind: "header" | "body" | "delimiter",
    value: string,
  ) => {
    const minimum = kind === "body" ? Math.max(cells.length, at + removed) : table.columnCount;
    const missing = kind === "delimiter" ? "---" : "";
    const next = [...cells];
    while (next.length < minimum) next.push(missing);
    next.splice(at, removed, value);
    if (!sameSourceRow(next, cells)) {
      const current = doc.sliceString(range.from, range.to);
      const insert = spliceColumnLine(
        current,
        table.columnCount,
        { at, removed, added: 1, source: [value] },
        kind,
      );
      if (insert !== current) changes.push({ ...range, insert });
    }
    return next;
  };

  const rows = table.sourceRows.map((cells, row) =>
    replaceLine(
      cells,
      table.rowLineRanges[row]!,
      row === 0 ? "header" : "body",
      clip.rows[row]?.[0] ?? "",
    ),
  );
  const delimiter = replaceLine(
    table.delimiter,
    { from: table.delimiterLineFrom, to: table.delimiterLineTo },
    "delimiter",
    replace && table.alignments[at] === clip.alignments[0] && table.delimiter[at]
      ? table.delimiter[at]
      : alignmentMarker(clip.alignments[0]!),
  );
  const appended: string[] = [];
  for (let index = rows.length; index < height; index += 1) {
    const cells = Array<string>(width).fill("");
    cells[at] = clip.rows[index]![0]!;
    rows.push(cells);
    appended.push(serializeRow(cells));
  }
  if (appended.length) changes.push({ from: table.end, insert: "\n" + appended.join("\n") });
  return { changes, rows, delimiter, region: { top: 0, bottom: height - 1, left: at, right: at } };
}

/** Paste one raw Markdown row or column without escaping it a second time. */
export function pasteTableStructure(
  table: TableData,
  state: EditorState,
  target: TableCellPoint,
  clipboard: TableStructureClipboard,
  replace: boolean,
): { changes: ChangeSpec; region: TableCellRegion } | null {
  if (
    state.readOnly ||
    !Number.isInteger(target.row) ||
    !Number.isInteger(target.col) ||
    target.row < 0 ||
    target.row >= table.sourceRows.length ||
    target.col < 0 ||
    target.col >= table.columnCount ||
    (clipboard.axis === "row" && replace && target.row === 0)
  ) {
    return null;
  }
  const clip = normalizeStructureClipboard(clipboard);
  if (!clip) return null;
  const rowPaste = clip.axis === "row";
  const height = rowPaste
    ? table.sourceRows.length + Number(!replace)
    : Math.max(table.sourceRows.length, clip.rows.length);
  const width = rowPaste
    ? Math.max(table.columnCount, clip.alignments.length)
    : table.columnCount + Number(!replace);
  if (
    height > Math.max(MAX_PASTE_ROWS, table.sourceRows.length) ||
    width > Math.max(MAX_PASTE_COLUMNS, table.columnCount) ||
    height * width > MAX_PASTE_ROWS * MAX_PASTE_COLUMNS
  ) {
    return null;
  }

  const current = parseTableAt(state, table.start);
  if (
    !current ||
    current.end !== table.end ||
    current.columnCount !== table.columnCount ||
    !sameSourceRow(current.delimiter, table.delimiter) ||
    current.sourceRows.length !== table.sourceRows.length ||
    current.sourceRows.some((row, index) => !sameSourceRow(row, table.sourceRows[index]!))
  ) {
    return null;
  }
  const plan = rowPaste
    ? planStructureRow(current, state.doc, target, clip, replace)
    : planStructureColumn(current, state.doc, target, clip, replace);
  const changes = state.changes(plan.changes);
  const doc = changes.apply(state.doc);
  if (
    doc.length > maxFormattedNoteBytes ||
    new TextEncoder().encode(doc.toString()).length > maxFormattedNoteBytes
  )
    return null;
  const verified = parseTableAt(EditorState.create({ doc }), current.start);
  if (
    !verified ||
    verified.end !== changes.mapPos(current.end, 1) ||
    verified.columnCount !== width ||
    !sameSourceRow(verified.delimiter, plan.delimiter) ||
    verified.sourceRows.length !== height ||
    verified.sourceRows.some((row, index) => !sameSourceRow(row, plan.rows[index]!))
  ) {
    return null;
  }
  return { changes, region: plan.region };
}

function spliceColumns(
  table: TableData,
  doc: Text,
  edit: ColumnSplice,
  retainedRows: number,
): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const changeLine = (range: CellRange, kind: "header" | "body" | "delimiter") => {
    const current = doc.sliceString(range.from, range.to);
    const insert = spliceColumnLine(current, table.columnCount, edit, kind);
    if (insert !== current) changes.push({ ...range, insert });
  };
  changeLine(table.rowLineRanges[0]!, "header");
  changeLine({ from: table.delimiterLineFrom, to: table.delimiterLineTo }, "delimiter");
  table.rowLineRanges.slice(1, retainedRows + 1).forEach((row) => changeLine(row, "body"));
  return changes;
}

/** Apply structural controls without rewriting untouched rows or re-escaping cell Markdown. */
export function mutateTable(
  table: TableData,
  doc: Text,
  action: TableMutation,
  index: number,
): ChangeSpec | null {
  if (!Number.isInteger(index)) return null;
  const width = table.columnCount;
  if (action === "add-row") {
    return spliceBodyRows(table, Math.max(1, Math.min(index + 1, table.rows.length)), 0, 1, width);
  }
  if (action === "add-row-before" || action === "delete-row") {
    if (index <= 0 || index >= table.rows.length) return null;
    return action === "add-row-before"
      ? spliceBodyRows(table, index, 0, 1, width)
      : spliceBodyRows(table, index, 1, 0, width);
  }
  if (action !== "add-column" && (index < 0 || index >= width)) return null;
  if (action === "delete-column" && width <= 1) return null;
  const edit =
    action === "add-column"
      ? { at: Math.max(0, Math.min(index + 1, width)), removed: 0, added: 1 }
      : action === "add-column-before"
        ? { at: index, removed: 0, added: 1 }
        : { at: index, removed: 1, added: 0 };
  return spliceColumns(table, doc, edit, table.rows.length - 1);
}

export function resizeTable(
  table: TableData,
  doc: Text,
  width: number,
  bodyRows: number,
): ChangeSpec | null {
  if (!Number.isInteger(width) || !Number.isInteger(bodyRows) || width < 1 || bodyRows < 0)
    return null;
  const oldWidth = table.columnCount;
  const oldRows = table.rows.length - 1;
  const retainedRows = Math.min(oldRows, bodyRows);
  const edit = {
    at: Math.min(oldWidth, width),
    removed: Math.max(0, oldWidth - width),
    added: Math.max(0, width - oldWidth),
  };
  const retainsWidth =
    table.delimiter.length === width ||
    table.sourceRows.slice(0, retainedRows + 1).some((row) => row.length === width);
  const changes =
    width !== oldWidth
      ? spliceColumns(table, doc, edit, retainedRows)
      : !retainsWidth
        ? spliceColumns(table, doc, edit, 0)
        : [];
  if (oldRows !== bodyRows) {
    changes.push(
      spliceBodyRows(
        table,
        retainedRows + 1,
        oldRows - retainedRows,
        bodyRows - retainedRows,
        width,
      ),
    );
  }
  return changes;
}

/** 单元格越界时把整行补全为规范表格行；仅替换该行。 */
export function normalizeRowText(table: TableData, rowIndex: number): string {
  const width = table.columnCount;
  return serializeRow(normalizeRow(table.sourceRows[rowIndex] ?? [], width));
}

export function setAlignmentText(
  table: TableData,
  column: number,
  alignment: TableAlignment,
): string | null {
  if (column < 0 || column >= table.columnCount) return null;
  const delimiter = normalizeRow(table.delimiter, table.columnCount).map((cell) =>
    /^:?-+:?$/.test(cell.trim()) ? cell.trim() : "---",
  );
  delimiter[column] = alignmentMarker(alignment);
  return serializeDelimiter(delimiter);
}

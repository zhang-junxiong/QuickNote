import { EditorState } from "@codemirror/state";
import {
  clipboardReferencesUsed,
  readClipboardOrigin,
  rebaseClipboardMarkdown,
  sameClipboardWorkspace,
  withClipboardOrigin,
  type ClipboardDocument,
} from "./clipboard-origin";
import { clipboardHtmlToMarkdown } from "./rich-clipboard";
import { renderTableInline, type tableLinkReferences } from "./table-inline";
import {
  alignmentOf,
  decodeTablePipes,
  encodeTableCellBreaks,
  encodeTablePipes,
  isDelimiterLine,
  MAX_PASTE_COLUMNS,
  MAX_PASTE_ROWS,
  parseTableAt,
  splitCells,
  type TableAlignment,
  type TableMoveAxis,
  type TableStructureClipboard,
} from "./table-model";

export { MAX_PASTE_COLUMNS, MAX_PASTE_ROWS };

type References = ReturnType<typeof tableLinkReferences>;
export type TableClipboardGrid =
  { rows: string[][]; alignments?: readonly TableAlignment[] } | { tooLarge: true };

const MAX_GRID_TEXT_LENGTH = 2 * 1024 * 1024;
const MAX_GRID_REFERENCES_LENGTH = 64 * 1024;
const tableStructureAttribute = "data-quicknote-table-structure";
const tableReferencesAttribute = "data-quicknote-table-references";
const tsvMime = "text/tab-separated-values";
const clipboardMetadata = new Set(["LINK", "META", "STYLE", "TITLE"]);

function plainCellMarkdown(value: string): string {
  return encodeTableCellBreaks(value.replace(/[\\`*_~^$=<>&[\]]/g, "\\$&"));
}

function readTsv(
  text: string,
  explicit: boolean,
  allowSingleCell = false,
): TableClipboardGrid | null {
  if (!text || (!explicit && !text.includes("\t"))) return null;
  if (text.length > MAX_GRID_TEXT_LENGTH) return { tooLarge: true };
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let endedRow = false;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    endedRow = false;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        closed = true;
      } else {
        field += character;
      }
      continue;
    }

    if (character === "\t" || character === "\r" || character === "\n") {
      row.push(field);
      if (row.length > MAX_PASTE_COLUMNS) return { tooLarge: true };
      field = "";
      closed = false;
      if (character === "\t") continue;
      rows.push(row);
      if (rows.length > MAX_PASTE_ROWS) return { tooLarge: true };
      row = [];
      endedRow = true;
      if (character === "\r" && text[index + 1] === "\n") index += 1;
    } else if (closed) {
      return null;
    } else if (character === '"' && !field) {
      quoted = true;
    } else {
      field += character;
    }
  }
  if (quoted) return null;
  if (!endedRow) {
    row.push(field);
    rows.push(row);
  }
  return rectangularGrid(rows, !explicit, allowSingleCell);
}

function rectangularGrid(
  rows: string[][],
  needTab: boolean,
  allowSingleCell: boolean,
): TableClipboardGrid | null {
  const width = rows[0]?.length ?? 0;
  if (rows.length > MAX_PASTE_ROWS || width > MAX_PASTE_COLUMNS) return { tooLarge: true };
  if (!width || (!allowSingleCell && rows.length * width <= 1) || (needTab && width < 2))
    return null;
  if (rows.some((row) => row.length !== width)) return null;
  return { rows: rows.map((row) => row.map(plainCellMarkdown)) };
}

function onlyClipboardTable(content: DocumentFragment): HTMLTableElement | null {
  const tables = content.querySelectorAll("table");
  const table = tables[0];
  if (tables.length !== 1 || !table || table.caption?.textContent?.trim()) return null;
  for (let node: Node = table; node.parentNode; node = node.parentNode) {
    const extra = [...node.parentNode.childNodes].some(
      (sibling) => sibling !== node && hasClipboardContent(sibling),
    );
    if (extra) return null;
  }
  return table;
}

function hasClipboardContent(node: Node): boolean {
  if (node.nodeType === Node.COMMENT_NODE || clipboardMetadata.has(node.nodeName)) return false;
  return node.nodeType !== Node.TEXT_NODE || Boolean(node.textContent?.trim());
}

function hasRectangularCells(table: HTMLTableElement, width: number): boolean {
  return [...table.rows].every(
    (row) =>
      row.cells.length === width &&
      [...row.cells].every((cell) => cell.rowSpan === 1 && cell.colSpan === 1),
  );
}

function expandSpannedTable(
  table: HTMLTableElement,
): { table: HTMLTableElement; width: number } | { tooLarge: true } | null {
  const rows = Array.from(table.rows);
  if (
    !rows.some((row) =>
      Array.from(row.cells).some((cell) => cell.rowSpan !== 1 || cell.colSpan !== 1),
    )
  )
    return null;
  const groupEnds = Array<number>(rows.length);
  for (let row = rows.length - 1; row >= 0; row -= 1) {
    groupEnds[row] =
      rows[row + 1]?.parentElement === rows[row]!.parentElement ? groupEnds[row + 1]! : row + 1;
  }

  // Undefined is a free slot, null is covered, and a cell is its single top-left anchor.
  const slots = rows.map((): Array<HTMLTableCellElement | null | undefined> => []);
  let width = 0;
  for (let row = 0; row < rows.length; row += 1) {
    let column = 0;
    for (const cell of rows[row]!.cells) {
      while (slots[row]![column] !== undefined) column += 1;
      const lastColumn = column + cell.colSpan;
      if (lastColumn > MAX_PASTE_COLUMNS || cell.rowSpan > MAX_PASTE_ROWS)
        return { tooLarge: true };

      // A partial clipboard selection can end before a span does. Never
      // spill into a different row group or invent rows beyond the copied ones.
      const lastRow = cell.rowSpan
        ? Math.min(groupEnds[row]!, row + cell.rowSpan)
        : groupEnds[row]!;
      for (let y = row; y < lastRow; y += 1) {
        for (let x = column; x < lastColumn; x += 1) {
          if (slots[y]![x] !== undefined) return null;
          slots[y]![x] = null;
        }
      }
      slots[row]![column] = cell;
      width = Math.max(width, lastColumn);
      column = lastColumn;
    }
  }

  // Reuse the inert template document so raw clipboard nodes never become active.
  const expanded = table.ownerDocument.createElement("table");
  const body = expanded.createTBody();
  for (const row of slots) {
    const target = body.insertRow();
    for (let column = 0; column < width; column += 1) {
      const cell = row[column];
      if (cell) {
        cell.removeAttribute("rowspan");
        cell.removeAttribute("colspan");
        target.append(cell);
      } else {
        target.insertCell();
      }
    }
  }
  return { table: expanded, width };
}

function readHtmlGrid(
  html: string,
  document: Document,
  allowSingleCell = false,
  target: ClipboardDocument | null = null,
): TableClipboardGrid | "single" | null {
  if (!/<table(?:\s|>)/i.test(html)) return null;
  if (html.length > MAX_GRID_TEXT_LENGTH) return { tooLarge: true };
  const template = document.createElement("template");
  template.innerHTML = html;
  const table = onlyClipboardTable(template.content);
  if (!table) return null;
  const height = table.rows.length;
  let width = table.rows[0]?.cells.length ?? 0;
  if (height > MAX_PASTE_ROWS || width > MAX_PASTE_COLUMNS) return { tooLarge: true };
  let source = table;
  if (!hasRectangularCells(table, width)) {
    if (table.hasAttribute(tableStructureAttribute)) return null;
    const expanded = expandSpannedTable(table);
    if (!expanded || "tooLarge" in expanded) return expanded;
    source = expanded.table;
    width = expanded.width;
  }
  if (!width) return null;
  if (height * width === 1 && !allowSingleCell) return "single";

  // Reuse the rich clipboard sanitizer, including its formatting and link rules.
  const sourceHtml = source.outerHTML;
  if (sourceHtml.length > MAX_GRID_TEXT_LENGTH) return { tooLarge: true };
  const origin = target ? readClipboardOrigin(html, document) : null;
  const sameWorkspace = sameClipboardWorkspace(origin, target);
  const [header, divider, ...body] = clipboardHtmlToMarkdown(
    sourceHtml,
    document,
    sameWorkspace ? origin : null,
  ).split("\n");
  if (!header || !divider || body.length !== height - 1) return null;
  const rows = [header, ...body].map((line) =>
    splitCells(line).map(({ from, to }) => decodeTablePipes(line.slice(from, to))),
  );
  const alignments = splitCells(divider).map(({ text }) => alignmentOf(text));
  if (alignments.length !== width || rows.some((row) => row.length !== width)) return null;
  const rebased = sameWorkspace
    ? rows.map((row) => row.map((cell) => rebaseClipboardMarkdown(cell, origin, target)))
    : rows;
  return alignments.some((alignment) => alignment !== "none")
    ? { rows: rebased, alignments }
    : { rows: rebased };
}

function countTablePipes(line: string): number {
  let count = 0;
  for (const _ of line.matchAll(/(?<!\\)(?:\\\\)*\|/g)) {
    count += 1;
    if (count > MAX_PASTE_COLUMNS + 1) break;
  }
  return count;
}

function isStructureCell(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_GRID_TEXT_LENGTH) return false;
  for (let position = 0; position < value.length; position += 1) {
    const code = value.charCodeAt(position);
    if ((code < 0x20 && code !== 0x09) || (0x7f <= code && code <= 0x9f)) return false;
  }
  return countTablePipes(value) === 0;
}

function isTableAlignment(value: unknown): value is TableAlignment {
  return value === "none" || value === "left" || value === "center" || value === "right";
}

function validateTableStructure(value: unknown): TableStructureClipboard | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return null;
  const { version, axis, rows, alignments } = value as Record<string, unknown>;
  if (
    version !== 1 ||
    (axis !== "row" && axis !== "column") ||
    !Array.isArray(rows) ||
    !Array.isArray(rows[0]) ||
    !Array.isArray(alignments)
  )
    return null;
  const width = rows[0].length;
  if (
    (axis === "row" && (rows.length !== 1 || width < 1 || width > MAX_PASTE_COLUMNS)) ||
    (axis === "column" && (width !== 1 || rows.length > MAX_PASTE_ROWS)) ||
    alignments.length !== width ||
    !alignments.every(isTableAlignment)
  )
    return null;

  let length = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width) return null;
    for (const cell of row) {
      if (!isStructureCell(cell)) return null;
      length += cell.length;
      if (length > MAX_GRID_TEXT_LENGTH) return null;
    }
  }
  return { axis, rows, alignments };
}

function readStructureReferences(table: HTMLTableElement): References | undefined {
  const encoded = table.getAttribute(tableReferencesAttribute);
  if (!encoded || encoded.length > MAX_GRID_REFERENCES_LENGTH) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const references: References = Object.create(null);
  for (const [key, value] of Object.entries(parsed)) {
    if (
      !key ||
      !value ||
      typeof value !== "object" ||
      typeof value.href !== "string" ||
      typeof value.title !== "string"
    )
      return undefined;
    references[key] = { href: value.href, title: value.title };
  }
  return references;
}

function attachStructureReferences(
  table: HTMLTableElement,
  rows: string[][],
  references: References,
) {
  if (!Object.keys(references).length) return;
  const used: References = Object.create(null);
  for (const row of rows) {
    for (const cell of row) {
      if (cell.includes("[")) {
        Object.assign(used, clipboardReferencesUsed(decodeTablePipes(cell), references));
      }
    }
  }
  if (!Object.keys(used).length) return;
  const encoded = JSON.stringify(used);
  if (encoded.length <= MAX_GRID_REFERENCES_LENGTH) {
    table.setAttribute(tableReferencesAttribute, encoded);
  }
}

/** Read raw Markdown only from a versioned marker on the one visible table it describes. */
export function readTableStructureClipboard(
  data: Pick<DataTransfer, "getData">,
  document: Document,
  target: ClipboardDocument | null = null,
): TableStructureClipboard | { invalid: true } | null {
  const html = data.getData("text/html");
  if (!html.toLowerCase().includes(tableStructureAttribute)) return null;
  if (html.length > MAX_GRID_TEXT_LENGTH) return { invalid: true };
  const template = document.createElement("template");
  template.innerHTML = html;
  const marked = template.content.querySelectorAll(`[${tableStructureAttribute}]`);
  if (!marked.length) return null;
  const table = onlyClipboardTable(template.content);
  if (!table || marked.length !== 1 || marked[0] !== table) return { invalid: true };

  try {
    const encoded = table.getAttribute(tableStructureAttribute)!;
    const structure = validateTableStructure(JSON.parse(encoded));
    if (!structure) return { invalid: true };
    const width = structure.rows[0]!.length;
    const header = table.rows[0];
    if (
      table.rows.length !== structure.rows.length ||
      !hasRectangularCells(table, width) ||
      (structure.axis === "column" &&
        (header?.parentElement !== table.tHead || header?.cells[0]?.tagName !== "TH"))
    )
      return { invalid: true };
    const origin = target ? readClipboardOrigin(html, document) : null;
    if (!sameClipboardWorkspace(origin, target)) return structure;
    const references =
      origin?.notePath === target?.notePath ? undefined : readStructureReferences(table);
    const rows = structure.rows.map((row) =>
      row.map((cell) => {
        const markdown = decodeTablePipes(cell);
        const rebased = rebaseClipboardMarkdown(markdown, origin, target, references);
        return rebased === markdown ? cell : encodeTablePipes(rebased);
      }),
    );
    return { ...structure, rows };
  } catch {
    return { invalid: true };
  }
}

function readMarkdownGrid(text: string): TableClipboardGrid | null {
  if (!text.includes("|")) return null;
  const source = text.replace(/^\ufeff/, "");
  const firstContent = /^[ \t\r\n]*/.exec(source)![0].length;
  const start =
    Math.max(source.lastIndexOf("\r", firstContent), source.lastIndexOf("\n", firstContent)) + 1;
  const lineBreak = /\r\n?|\n/g;
  lineBreak.lastIndex = start;
  const headerEnd = lineBreak.exec(source)?.index;
  if (headerEnd === undefined) return null;
  const delimiterStart = lineBreak.lastIndex;
  const delimiterEnd = lineBreak.exec(source)?.index ?? source.length;
  const delimiter = source.slice(delimiterStart, delimiterEnd);
  if (!/^[ \t|:-]+$/.test(delimiter)) return null;
  const dividerPipes = countTablePipes(delimiter);
  const headerPipes = countTablePipes(source.slice(start, headerEnd));
  if (!headerPipes || !dividerPipes) return null;
  if (Math.max(dividerPipes, headerPipes) > MAX_PASTE_COLUMNS + 1) return { tooLarge: true };
  if (!isDelimiterLine(delimiter)) return null;
  if (text.length > MAX_GRID_TEXT_LENGTH) return { tooLarge: true };

  const state = EditorState.create({ doc: source.slice(start) });
  let last = state.doc.lines;
  while (last > 2 && /^[ \t]*$/.test(state.doc.line(last).text)) last -= 1;
  if (last - 1 > MAX_PASTE_ROWS) return { tooLarge: true };
  for (let number = 3; number <= last; number += 1) {
    // GFM can absorb adjacent prose as a short row. Require visible table syntax
    // on each physical line before interpreting clipboard text as a grid.
    const pipes = countTablePipes(state.doc.line(number).text);
    if (!pipes) return null;
    if (pipes > MAX_PASTE_COLUMNS + 1) return { tooLarge: true };
  }
  const table = parseTableAt(state, 0);
  if (!table || table.end !== state.doc.line(last).to) return null;
  if (table.columnCount > MAX_PASTE_COLUMNS) return { tooLarge: true };
  return {
    rows: table.sourceRows.map((row) =>
      Array.from({ length: table.columnCount }, (_, column) => decodeTablePipes(row[column] ?? "")),
    ),
  };
}

/** A recognized multi-cell clipboard block with each cell represented as inline Markdown. */
export function readTableClipboardGrid(
  data: Pick<DataTransfer, "getData">,
  document: Document,
  allowSingleCell = false,
  target: ClipboardDocument | null = null,
): TableClipboardGrid | null {
  const htmlGrid = readHtmlGrid(data.getData("text/html"), document, allowSingleCell, target);
  if (htmlGrid === "single") return null;
  if (htmlGrid && "rows" in htmlGrid) return htmlGrid;
  const text = data.getData("text/plain");
  const explicitGrid = readTsv(data.getData(tsvMime), true, allowSingleCell);
  const plainGrid = explicitGrid ?? readTsv(text, false);
  const grid = plainGrid ?? readMarkdownGrid(text) ?? htmlGrid;
  if (grid || !allowSingleCell || !text || /[\t\r\n]/.test(text)) return grid;
  return text.length > MAX_GRID_TEXT_LENGTH
    ? { tooLarge: true }
    : { rows: [[plainCellMarkdown(text)]] };
}

/** Recognize a table for a standalone block without flattening any surrounding rich content. */
export function readStandaloneTableClipboardGrid(
  data: Pick<DataTransfer, "getData">,
  document: Document,
  explicit: boolean,
  target: ClipboardDocument | null = null,
): TableClipboardGrid | null {
  const html = data.getData("text/html");
  if (html.trim()) {
    const htmlGrid = readHtmlGrid(html, document, false, target);
    if (htmlGrid) return htmlGrid === "single" ? null : htmlGrid;
    if (html.length > MAX_GRID_TEXT_LENGTH) return null;

    const template = document.createElement("template");
    template.innerHTML = html;
    if ([...template.content.childNodes].some(hasClipboardContent)) return null;
  }

  const typedGrid = readTsv(data.getData(tsvMime), true);
  if (typedGrid) return typedGrid;
  const plainGrid = readTsv(data.getData("text/plain"), false);
  if (
    plainGrid &&
    "rows" in plainGrid &&
    !explicit &&
    (plainGrid.rows.length < 2 || !plainGrid.rows.some((row) => row.some((cell) => cell.trim())))
  )
    return null;
  return plainGrid;
}

function tabularText(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => (/["\t\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
        .join("\t"),
    )
    .join("\n");
}

export function tableClipboardPayload(
  rows: string[][],
  hasHeader: boolean,
  references: References,
  alignments: readonly TableAlignment[] = [],
  axis?: TableMoveAxis,
  source: ClipboardDocument | null = null,
) {
  const table = document.createElement("table");
  const header = hasHeader ? table.createTHead() : null;
  const body = table.createTBody();
  const rendered = rows.map((values, index) => {
    const isHeader = index === 0 && header !== null;
    const row = (isHeader ? header : body).insertRow();
    return values.map((value, column) => {
      const cell = document.createElement(isHeader ? "th" : "td");
      const alignment = alignments[column];
      if (alignment === "left" || alignment === "center" || alignment === "right") {
        cell.style.textAlign = alignment;
      }
      const { fragment, text } = renderTableInline(
        document,
        value,
        references,
        true,
        source?.notePath,
        source,
      );
      cell.append(fragment);
      row.appendChild(cell);
      return text;
    });
  });
  const text = tabularText(rendered);
  const clipboardHtml = () => withClipboardOrigin(table.outerHTML, source);
  if (axis && (axis === "row" || hasHeader)) {
    const structure = validateTableStructure({ version: 1, axis, rows, alignments });
    if (structure) {
      table.setAttribute(tableStructureAttribute, JSON.stringify({ version: 1, ...structure }));
      if (source) attachStructureReferences(table, rows, references);
      const html = clipboardHtml();
      if (html.length <= MAX_GRID_TEXT_LENGTH) return { text, html, structured: true };
      if (table.hasAttribute(tableReferencesAttribute)) {
        table.removeAttribute(tableReferencesAttribute);
        const withoutReferences = clipboardHtml();
        if (withoutReferences.length <= MAX_GRID_TEXT_LENGTH) {
          return { text, html: withoutReferences, structured: true };
        }
      }
      table.removeAttribute(tableStructureAttribute);
    }
  }
  return { text, html: clipboardHtml(), structured: false };
}

function tableClipboardItem(text: string, html: string): ClipboardItem {
  return new ClipboardItem({
    "text/plain": new Blob([text], { type: "text/plain" }),
    "text/html": new Blob([html], { type: "text/html" }),
  });
}

/** A structural cut requires an acknowledged rich write before removing the source. */
export async function writeStructuredTableClipboard(
  { text, html, structured }: ReturnType<typeof tableClipboardPayload>,
  clipboard: Pick<Clipboard, "write"> | undefined,
): Promise<void> {
  if (!structured || typeof ClipboardItem === "undefined" || !clipboard?.write) {
    throw new Error("无法写入整行或整列剪贴板");
  }
  await clipboard.write([tableClipboardItem(text, html)]);
}

export async function writeTableClipboard(
  rows: string[][],
  hasHeader: boolean,
  references: References,
  alignments: readonly TableAlignment[] = [],
  axis?: TableMoveAxis,
  source: ClipboardDocument | null = null,
): Promise<void> {
  const { text, html } = tableClipboardPayload(
    rows,
    hasHeader,
    references,
    alignments,
    axis,
    source,
  );
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([tableClipboardItem(text, html)]);
      return;
    } catch {
      // 某些 WebView 策略只支持写入纯文本。
    }
  }
  await navigator.clipboard.writeText(text);
}

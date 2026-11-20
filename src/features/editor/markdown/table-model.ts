import type { EditorState } from "@codemirror/state";

export interface CellRange {
  from: number;
  to: number;
}

export type TableAlignment = "left" | "center" | "right" | "none";

export interface TableData {
  start: number;
  end: number;
  rows: string[][];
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

export function unescapeCellText(text: string): string {
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (character === "\\" && (next === "|" || next === "\\")) {
      output += next;
      index += 1;
    } else {
      output += character;
    }
  }
  return output;
}

export function escapeCellText(text: string): string {
  let output = "";
  for (const character of text) {
    if (character === "\\") output += "\\\\";
    else if (character === "|") output += "\\|";
    else output += character;
  }
  return output;
}

/** 解析一行表格的单元格，允许有/无首尾管道，返回精确源码 range。 */
export function splitCells(
  lineText: string,
  lineFrom = 0,
): Array<{ text: string; from: number; to: number }> {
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
  if (!(hasTrailingPipe && segmentStart >= lineText.length)) {
    segments.push({ start: segmentStart, end: lineText.length });
  }

  return segments.map((segment) => {
    const raw = lineText.slice(segment.start, segment.end);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const contentStart = segment.start + leading;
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

  const headerCells = splitCells(headerLine.text, headerLine.from);
  const delimiterCells = splitCells(delimiterLine.text, delimiterLine.from);
  if (!headerCells.length || !delimiterCells.length) return null;

  const lines = [headerLine, delimiterLine];
  let lineNumber = delimiterLine.number + 1;
  while (lineNumber <= state.doc.lines) {
    const line = state.doc.line(lineNumber);
    const trimmed = line.text.trim();
    if (!trimmed || !line.text.includes("|")) break;
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) break;
    lines.push(line);
    lineNumber += 1;
  }

  const rows: string[][] = [];
  const rowRanges: CellRange[][] = [];
  const rowLineRanges: CellRange[] = [];
  const pushRow = (cells: ReturnType<typeof splitCells>, line: { from: number; to: number }) => {
    rows.push(cells.map((cell) => cell.text));
    rowRanges.push(cells.map((cell) => ({ from: cell.from, to: cell.to })));
    rowLineRanges.push({ from: line.from, to: line.to });
  };

  pushRow(headerCells, headerLine);
  for (let index = 2; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    pushRow(splitCells(line.text, line.from), line);
  }

  const columnCount = Math.max(...rows.map((row) => row.length), delimiterCells.length, 1);

  return {
    start: headerLine.from,
    end: lines[lines.length - 1]?.to ?? headerLine.to,
    rows,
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

export function serializeRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}

export function serializeDelimiter(cells: string[]): string {
  return `| ${cells.map((cell) => cell.trim() || "---").join(" | ")} |`;
}

export function tableToMarkdown(table: TableData): string {
  const width = table.columnCount;
  const rows = table.rows.map((row) => normalizeRow(row, width));
  const delimiter = normalizeRow(table.delimiter, width).map((cell) =>
    /^:?-+:?$/.test(cell.trim()) ? cell.trim() : "---",
  );
  return [
    serializeRow(rows[0] ?? []),
    serializeDelimiter(delimiter),
    ...rows.slice(1).map((row) => serializeRow(row)),
  ].join("\n");
}

export type TableMutation = "add-row" | "delete-row" | "add-column" | "delete-column";

function normalizeRow(row: string[], width: number): string[] {
  const next = [...row];
  while (next.length < width) next.push("");
  if (next.length > width) next.length = width;
  return next;
}

function normalize(table: TableData): { rows: string[][]; delimiter: string[] } {
  const width = table.columnCount;
  return {
    rows: table.rows.map((row) => normalizeRow(row, width)),
    delimiter: normalizeRow(table.delimiter, width).map((cell) =>
      /^:?-+:?$/.test(cell.trim()) ? cell.trim() : "---",
    ),
  };
}

/** 只生成目标表格块的 Markdown，不触碰表格之外的内容。 */
export function mutateTable(table: TableData, action: TableMutation, index: number): string | null {
  const { rows, delimiter } = normalize(table);
  const width = table.columnCount;

  if (action === "add-row") {
    const insertAt = Math.max(1, Math.min(index + 1, rows.length));
    rows.splice(
      insertAt,
      0,
      Array.from({ length: width }, () => ""),
    );
  } else if (action === "delete-row") {
    if (index <= 0 || rows.length <= 1) return null;
    rows.splice(index, 1);
  } else if (action === "add-column") {
    const insertAt = Math.max(0, Math.min(index + 1, width));
    rows.forEach((row) => row.splice(insertAt, 0, ""));
    delimiter.splice(insertAt, 0, "---");
  } else if (action === "delete-column") {
    if (width <= 1 || index < 0 || index >= width) return null;
    rows.forEach((row) => row.splice(index, 1));
    delimiter.splice(index, 1);
  }

  return [
    serializeRow(rows[0] ?? []),
    serializeDelimiter(delimiter),
    ...rows.slice(1).map((row) => serializeRow(row)),
  ].join("\n");
}

/** 单元格越界时把整行补全为规范表格行；仅替换该行。 */
export function normalizeRowText(table: TableData, rowIndex: number): string {
  const width = table.columnCount;
  return serializeRow(normalizeRow(table.rows[rowIndex] ?? [], width));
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

import type { EditorState } from "@codemirror/state";

export interface CellRange {
  from: number;
  to: number;
}

export interface TableData {
  start: number;
  end: number;
  rows: string[][];
  rowRanges: CellRange[][];
  delimiter: string[];
  columnCount: number;
}

function splitCells(lineText: string): { text: string; start: number; end: number }[] {
  const pipes: number[] = [];
  for (let i = 0; i < lineText.length; i += 1) {
    if (lineText[i] === "|" && (i === 0 || lineText[i - 1] !== "\\")) pipes.push(i);
  }
  if (pipes.length < 2) return [];
  if (pipes[0] !== 0) return [];
  const cells: { text: string; start: number; end: number }[] = [];
  const lastBoundary = lineText.endsWith("|") ? pipes[pipes.length - 1] : lineText.length;
  for (let i = 0; i < pipes.length - 1; i += 1) {
    if (pipes[i + 1] > lastBoundary) break;
    const rawStart = pipes[i] + 1;
    const rawEnd = pipes[i + 1] <= lastBoundary ? pipes[i + 1] : lastBoundary;
    const raw = lineText.slice(rawStart, rawEnd);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    cells.push({
      text: raw.trim(),
      start: rawStart + leading,
      end: Math.max(rawStart + leading, rawEnd - trailing),
    });
  }
  return cells;
}

function isDelimiterLine(text: string): boolean {
  const cells = splitCells(text);
  if (!cells.length) return false;
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell.text));
}

export function parseTableAt(state: EditorState, start: number): TableData | null {
  if (start < 0 || start > state.doc.length) return null;
  const firstLine = state.doc.lineAt(start);
  if (firstLine.from !== start) return null;
  if (!firstLine.text.startsWith("|")) return null;
  if (firstLine.number >= state.doc.lines) return null;
  const delimiterLine = state.doc.line(firstLine.number + 1);
  if (!isDelimiterLine(delimiterLine.text)) return null;

  const lines = [firstLine, delimiterLine];
  let lineNo = delimiterLine.number + 1;
  while (lineNo <= state.doc.lines) {
    const line = state.doc.line(lineNo);
    if (!line.text.startsWith("|")) break;
    lines.push(line);
    lineNo += 1;
  }

  const rows: string[][] = [];
  const rowRanges: CellRange[][] = [];
  const pushRow = (line: { from: number; text: string }) => {
    const cells = splitCells(line.text);
    rows.push(cells.map((c) => c.text));
    rowRanges.push(
      cells.map((c) => ({ from: line.from + c.start, to: line.from + c.end })),
    );
  };
  pushRow(firstLine);
  for (let i = 2; i < lines.length; i += 1) pushRow(lines[i]);

  const delimiter = splitCells(delimiterLine.text).map((c) => c.text);
  const columnCount = Math.max(...rows.map((r) => r.length), delimiter.length);

  return {
    start: firstLine.from,
    end: lines[lines.length - 1].to,
    rows,
    rowRanges,
    delimiter,
    columnCount,
  };
}

export function findTables(state: EditorState, from: number, to: number): TableData[] {
  const tables: TableData[] = [];
  let line = state.doc.lineAt(Math.max(0, from));
  while (line.from <= to) {
    if (line.text.startsWith("|")) {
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
  const normalized = cells.map((cell) => (cell.trim() ? cell.trim() : "---"));
  return `| ${normalized.join(" | ")} |`;
}

export function tableToMarkdown(table: TableData): string {
  const header = serializeRow(table.rows[0] ?? []);
  const delimiter = serializeDelimiter(table.delimiter);
  const body = table.rows.slice(1).map((row) => serializeRow(row));
  return [header, delimiter, ...body].join("\n");
}

export type TableMutation = "add-row" | "delete-row" | "add-column" | "delete-column";

export function mutateTable(table: TableData, action: TableMutation): string {
  const rows = table.rows.map((row) => [...row]);
  const delimiter = [...table.delimiter];
  const width = table.columnCount;

  rows.forEach((row) => {
    while (row.length < width) row.push("");
  });

  if (action === "add-row") {
    rows.push(Array.from({ length: width }, () => ""));
  } else if (action === "delete-row") {
    if (rows.length > 1) rows.pop();
  } else if (action === "add-column") {
    rows.forEach((row) => row.push(""));
    delimiter.push("---");
  } else if (action === "delete-column") {
    if (width > 1) {
      rows.forEach((row) => row.pop());
      delimiter.pop();
    }
  }

  return [
    serializeRow(rows[0] ?? []),
    serializeDelimiter(delimiter),
    ...rows.slice(1).map((row) => serializeRow(row)),
  ].join("\n");
}

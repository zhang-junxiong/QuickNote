import { Decoration, WidgetType, type EditorView } from "@codemirror/view";
import {
  mutateTable,
  parseTableAt,
  tableToMarkdown,
  type TableMutation,
} from "./table-model";

interface PendingFocus {
  start: number;
  row: number;
  col: number;
  caret: number;
}

let pendingFocus: PendingFocus | null = null;

export function setTablePendingFocus(focus: PendingFocus) {
  pendingFocus = focus;
}

function takePendingFocus(start: number): PendingFocus | null {
  if (pendingFocus && pendingFocus.start === start) {
    const value = pendingFocus;
    pendingFocus = null;
    return value;
  }
  return null;
}

function commitCell(
  view: EditorView,
  start: number,
  input: HTMLInputElement,
  focus: Omit<PendingFocus, "start"> | null,
): boolean {
  const row = Number(input.dataset.row);
  const col = Number(input.dataset.col);
  const table = parseTableAt(view.state, start);
  const range = table?.rowRanges[row]?.[col];
  if (!table || !range) return false;
  const next = input.value;
  if (next === table.rows[row][col]) return false;
  if (focus) setTablePendingFocus({ start, ...focus });
  view.dispatch({ changes: { from: range.from, to: range.to, insert: next } });
  return true;
}

function applyMutation(view: EditorView, start: number, action: TableMutation) {
  const table = parseTableAt(view.state, start);
  if (!table) return;
  const next = mutateTable(table, action);
  setTablePendingFocus({ start, row: 0, col: 0, caret: 0 });
  view.dispatch({ changes: { from: table.start, to: table.end, insert: next } });
}

export class TableWidget extends WidgetType {
  constructor(
    readonly start: number,
    readonly signature: string,
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.start === this.start && other.signature === this.signature;
  }

  toDOM(view: EditorView): HTMLElement {
    const table = parseTableAt(view.state, this.start);
    const root = document.createElement("div");
    root.className = "cm-table-widget";
    if (!table) {
      root.textContent = "表格解析失败";
      return root;
    }

    const header = document.createElement("div");
    header.className = "cm-table-toolbar";
    const title = document.createElement("span");
    title.className = "cm-table-title";
    title.textContent = "表格 Widget · 源码保持不变";
    header.appendChild(title);
    const actions: Array<[TableMutation, string]> = [
      ["add-row", "+ 行"],
      ["delete-row", "- 行"],
      ["add-column", "+ 列"],
      ["delete-column", "- 列"],
    ];
    actions.forEach(([action, label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.action = action;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        applyMutation(view, this.start, action);
      });
      header.appendChild(button);
    });
    root.appendChild(header);

    const tableEl = document.createElement("table");
    tableEl.className = "cm-table-grid";
    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");
    const body = document.createElement("tbody");

    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
      const tr = document.createElement("tr");
      for (let colIndex = 0; colIndex < table.columnCount; colIndex += 1) {
        const cell = document.createElement(rowIndex === 0 ? "th" : "td");
        const input = document.createElement("input");
        input.className = "cm-table-cell";
        input.value = table.rows[rowIndex][colIndex] ?? "";
        input.dataset.row = String(rowIndex);
        input.dataset.col = String(colIndex);
        input.spellcheck = false;

        input.addEventListener("blur", (event) => {
          // 点击同一 Widget 内另一个单元格时，提交后把焦点交给目标单元格
          const related = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
          const nextCell = related?.closest<HTMLInputElement>(".cm-table-cell") ?? null;
          const focus =
            nextCell && root.contains(nextCell)
              ? {
                  row: Number(nextCell.dataset.row),
                  col: Number(nextCell.dataset.col),
                  caret: nextCell.selectionStart ?? 0,
                }
              : null;
          commitCell(view, this.start, input, focus);
        });
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitCell(view, this.start, input, {
              row: rowIndex,
              col: colIndex,
              caret: input.value.length,
            });
            return;
          }
          if (event.key === "Tab") {
            event.preventDefault();
            const total = table.rows.length * table.columnCount;
            const current = rowIndex * table.columnCount + colIndex;
            const delta = event.shiftKey ? -1 : 1;
            const next = (current + delta + total) % total;
            const nextRow = Math.floor(next / table.columnCount);
            const nextCol = next % table.columnCount;
            const dispatched = commitCell(view, this.start, input, {
              row: nextRow,
              col: nextCol,
              caret: 0,
            });
            if (!dispatched) {
              const target = root.querySelector<HTMLInputElement>(
                `.cm-table-cell[data-row="${nextRow}"][data-col="${nextCol}"]`,
              );
              target?.focus();
              target?.setSelectionRange(0, 0);
            }
          }
        });

        cell.appendChild(input);
        tr.appendChild(cell);
      }
      if (rowIndex === 0) {
        Array.from(tr.children).forEach((child) => headerRow.appendChild(child));
        thead.appendChild(headerRow);
      } else {
        body.appendChild(tr);
      }
    }
    tableEl.appendChild(thead);
    tableEl.appendChild(body);
    root.appendChild(tableEl);

    const focus = takePendingFocus(this.start);
    if (focus) {
      requestAnimationFrame(() => {
        const target = root.querySelector<HTMLInputElement>(
          `.cm-table-cell[data-row="${focus.row}"][data-col="${focus.col}"]`,
        );
        if (target) {
          target.focus();
          target.setSelectionRange(focus.caret, focus.caret);
        }
      });
    }
    return root;
  }
}

export function tableBlockDecoration(table: { start: number; end: number }, signature: string) {
  return Decoration.widget({
    widget: new TableWidget(table.start, signature),
    block: true,
    side: 1,
  }).range(table.end);
}

export function tableSignature(table: { rows: string[][]; delimiter: string[] }): string {
  return tableToMarkdown({
    ...table,
    start: 0,
    end: 0,
    rowRanges: [],
    columnCount: table.rows[0]?.length ?? 0,
  });
}

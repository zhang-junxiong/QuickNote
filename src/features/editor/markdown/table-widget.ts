import { redo, undo } from "@codemirror/commands";
import { WidgetType, type EditorView } from "@codemirror/view";
import {
  alignmentMarker,
  escapeCellText,
  mutateTable,
  parseTableAt,
  serializeRow,
  type TableAlignment,
  type TableData,
  type TableMutation,
} from "./table-model";

const PAGE_SIZE = 100;
const COMMIT_DELAY_MS = 400;

interface PendingFocus {
  start: number;
  row: number;
  col: number;
  caret: number;
}

let pendingFocus: PendingFocus | null = null;
const pageByTable = new Map<number, number>();
let activeFlush: (() => void) | null = null;

/** 窗口关闭等场景下强制提交当前表格单元格中尚未提交的输入。 */
export function flushActiveTableEdit() {
  activeFlush?.();
}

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

function focusCell(root: HTMLElement, row: number, col: number, caret: number) {
  const target = root.querySelector<HTMLInputElement>(
    `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
  );
  if (!target) return;
  target.focus();
  const position = Math.min(Math.max(0, caret), target.value.length);
  target.setSelectionRange(position, position);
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
    const start = this.start;
    const root = document.createElement("div");
    root.className = "cm-table-widget";
    root.dataset.tableStart = String(start);

    const initial = parseTableAt(view.state, start);
    if (!initial) {
      root.textContent = "表格解析失败，已保留原始源码";
      return root;
    }

    let activeRow = 0;
    let activeCol = 0;
    let composing = false;
    let commitTimer: number | null = null;

    const toolbar = document.createElement("div");
    toolbar.className = "cm-table-toolbar";

    const title = document.createElement("span");
    title.className = "cm-table-title";
    title.textContent = "表格";
    toolbar.appendChild(title);

    const button = (label: string, action: TableMutation, titleText: string): HTMLButtonElement => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.title = titleText;
      element.dataset.action = action;
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", (event) => {
        event.preventDefault();
        commitActiveInput();
        applyMutation(action);
      });
      return element;
    };

    toolbar.appendChild(button("+ 行", "add-row", "在当前行后新增一行"));
    toolbar.appendChild(button("- 行", "delete-row", "删除当前行"));
    toolbar.appendChild(button("+ 列", "add-column", "在当前列后新增一列"));
    toolbar.appendChild(button("- 列", "delete-column", "删除当前列"));

    const alignmentGroup = document.createElement("span");
    alignmentGroup.className = "cm-table-align";
    const alignButtons: Array<[TableAlignment, string]> = [
      ["left", "左"],
      ["center", "中"],
      ["right", "右"],
    ];
    for (const [alignment, label] of alignButtons) {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.dataset.align = alignment;
      element.title = `设置当前列${label}对齐`;
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", (event) => {
        event.preventDefault();
        commitActiveInput();
        applyAlignment(alignment);
      });
      alignmentGroup.appendChild(element);
    }
    toolbar.appendChild(alignmentGroup);

    const gridHost = document.createElement("div");
    gridHost.className = "cm-table-grid-host";
    const footer = document.createElement("div");
    footer.className = "cm-table-footer";

    root.appendChild(toolbar);
    root.appendChild(gridHost);
    root.appendChild(footer);

    function currentTable(): TableData | null {
      return parseTableAt(view.state, start);
    }

    function pageFor(table: TableData): number {
      const stored = pageByTable.get(start) ?? 0;
      const pageCount = Math.max(1, Math.ceil((table.rows.length - 1) / PAGE_SIZE));
      const page = Math.min(Math.max(0, stored), pageCount - 1);
      pageByTable.set(start, page);
      return page;
    }

    function updateToolbar(table: TableData) {
      const alignment = table.alignments[activeCol] ?? "none";
      alignmentGroup.querySelectorAll<HTMLButtonElement>(".active").forEach((element) => {
        element.classList.remove("active");
      });
      if (alignment !== "none") {
        alignmentGroup
          .querySelector<HTMLButtonElement>(`[data-align="${alignment}"]`)
          ?.classList.add("active");
      }
    }

    function commitCell(
      input: HTMLInputElement,
      nextFocus: Omit<PendingFocus, "start"> | null,
    ): boolean {
      const table = parseTableAt(view.state, start);
      if (!table) return false;
      const row = Number(input.dataset.row);
      const col = Number(input.dataset.col);
      if (!Number.isInteger(row) || !Number.isInteger(col)) return false;
      const current = table.rows[row]?.[col] ?? "";
      const next = input.value;
      if (next === current) return false;
      const escaped = escapeCellText(next);
      if (nextFocus) setTablePendingFocus({ start, ...nextFocus });

      const range = table.rowRanges[row]?.[col];
      if (range) {
        view.dispatch({ changes: { from: range.from, to: range.to, insert: escaped } });
        return true;
      }
      const lineRange = table.rowLineRanges[row];
      if (!lineRange) return false;
      const values = Array.from({ length: table.columnCount }, (_, index) =>
        index === col ? escaped : escapeCellText(table.rows[row]?.[index] ?? ""),
      );
      view.dispatch({
        changes: { from: lineRange.from, to: lineRange.to, insert: serializeRow(values) },
      });
      return true;
    }

    function commitActiveInput() {
      if (commitTimer !== null) {
        window.clearTimeout(commitTimer);
        commitTimer = null;
      }
      const input = gridHost.querySelector<HTMLInputElement>(
        `.cm-table-cell[data-row="${activeRow}"][data-col="${activeCol}"]`,
      );
      if (input) commitCell(input, null);
    }

    function applyMutation(action: TableMutation) {
      const table = parseTableAt(view.state, start);
      if (!table) return;
      const index = action === "add-row" || action === "delete-row" ? activeRow : activeCol;
      const next = mutateTable(table, action, index);
      if (!next) return;

      let targetRow = activeRow;
      let targetCol = activeCol;
      if (action === "add-row") targetRow = Math.min(activeRow + 1, table.rows.length);
      if (action === "add-column") targetCol = Math.min(activeCol + 1, table.columnCount);
      if (action === "delete-row") targetRow = Math.max(1, activeRow - 1);
      if (action === "delete-column")
        targetCol = Math.max(0, Math.min(activeCol, table.columnCount - 2));
      activeRow = targetRow;
      activeCol = targetCol;
      setTablePendingFocus({
        start,
        row: targetRow,
        col: targetCol,
        caret: 0,
      });
      pageByTable.set(start, Math.max(0, Math.floor(Math.max(0, targetRow - 1) / PAGE_SIZE)));
      view.dispatch({
        changes: { from: table.start, to: table.end, insert: next },
      });
    }

    function applyAlignment(alignment: TableAlignment) {
      const table = parseTableAt(view.state, start);
      if (!table) return;
      const range = table.delimiterRanges[activeCol];
      if (!range) return;
      setTablePendingFocus({
        start,
        row: activeRow,
        col: activeCol,
        caret: 0,
      });
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: alignmentMarker(alignment) },
      });
    }

    function buildInput(rowIndex: number, colIndex: number, alignment: TableAlignment) {
      const table = currentTable();
      const input = document.createElement("input");
      input.className = "cm-table-cell";
      input.value = table?.rows[rowIndex]?.[colIndex] ?? "";
      input.dataset.row = String(rowIndex);
      input.dataset.col = String(colIndex);
      input.spellcheck = false;
      input.style.textAlign = alignment === "none" ? "left" : alignment;
      input.setAttribute("aria-label", `第 ${rowIndex + 1} 行第 ${colIndex + 1} 列`);

      let focusTimer: number | null = null;
      const clearTimer = () => {
        if (focusTimer !== null) {
          window.clearTimeout(focusTimer);
          focusTimer = null;
        }
      };

      input.addEventListener("focus", () => {
        activeRow = rowIndex;
        activeCol = colIndex;
        activeFlush = () => {
          if (!root.isConnected) return;
          clearTimer();
          commitCell(input, {
            row: rowIndex,
            col: colIndex,
            caret: input.selectionStart ?? input.value.length,
          });
        };
        const table = currentTable();
        if (table) updateToolbar(table);
      });

      input.addEventListener("compositionstart", () => {
        composing = true;
        clearTimer();
      });
      input.addEventListener("compositionend", () => {
        composing = false;
        scheduleCommit();
      });
      input.addEventListener("input", () => {
        if (!composing) scheduleCommit();
      });

      const scheduleCommit = () => {
        clearTimer();
        focusTimer = window.setTimeout(() => {
          focusTimer = null;
          if (!root.isConnected) return;
          const caret = input.selectionStart ?? input.value.length;
          commitCell(input, {
            row: rowIndex,
            col: colIndex,
            caret,
          });
        }, COMMIT_DELAY_MS);
      };

      input.addEventListener("blur", (blurEvent) => {
        clearTimer();
        activeFlush = null;
        if (composing) return;
        const related = blurEvent.relatedTarget;
        const nextCell =
          related instanceof HTMLElement
            ? related.closest<HTMLInputElement>(".cm-table-cell")
            : null;
        const focus =
          nextCell && nextCell !== input
            ? {
                row: Number(nextCell.dataset.row),
                col: Number(nextCell.dataset.col),
                caret: nextCell.selectionStart ?? 0,
              }
            : null;
        commitCell(input, focus);
      });

      input.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey) {
          const key = event.key.toLowerCase();
          if (key === "z") {
            event.preventDefault();
            clearTimer();
            setTablePendingFocus({
              start,
              row: rowIndex,
              col: colIndex,
              caret: input.selectionStart ?? 0,
            });
            if (event.shiftKey) redo(view);
            else undo(view);
            return;
          }
          if (key === "y") {
            event.preventDefault();
            clearTimer();
            setTablePendingFocus({
              start,
              row: rowIndex,
              col: colIndex,
              caret: input.selectionStart ?? 0,
            });
            redo(view);
            return;
          }
        }

        if (event.key === "Enter") {
          event.preventDefault();
          clearTimer();
          commitCell(input, {
            row: rowIndex,
            col: colIndex,
            caret: input.value.length,
          });
          return;
        }

        if (event.key !== "Tab") return;
        event.preventDefault();
        clearTimer();
        const table = currentTable();
        if (!table) return;
        const total = table.rows.length * table.columnCount;
        if (total <= 0) return;
        const current = rowIndex * table.columnCount + colIndex;
        const isLastCell = rowIndex === table.rows.length - 1 && colIndex === table.columnCount - 1;

        if (!event.shiftKey && isLastCell) {
          commitCell(input, null);
          const latest = currentTable();
          if (!latest) return;
          const next = mutateTable(latest, "add-row", latest.rows.length - 1);
          if (!next) return;
          setTablePendingFocus({
            start,
            row: latest.rows.length,
            col: 0,
            caret: 0,
          });
          pageByTable.set(start, Math.floor(Math.max(0, latest.rows.length - 1) / PAGE_SIZE));
          view.dispatch({
            changes: { from: latest.start, to: latest.end, insert: next },
          });
          return;
        }

        const delta = event.shiftKey ? -1 : 1;
        const nextIndex = (current + delta + total) % total;
        const nextRow = Math.floor(nextIndex / table.columnCount);
        const nextCol = nextIndex % table.columnCount;
        const dispatched = commitCell(input, {
          row: nextRow,
          col: nextCol,
          caret: 0,
        });
        if (!dispatched) {
          focusCell(root, nextRow, nextCol, 0);
        }
      });

      return input;
    }

    function render() {
      const table = currentTable();
      if (!table) return;
      pageByTable.set(start, pageFor(table));
      const page = pageByTable.get(start) ?? 0;
      const bodyStart = 1 + page * PAGE_SIZE;
      const bodyEnd = Math.min(table.rows.length, bodyStart + PAGE_SIZE);
      updateToolbar(table);

      gridHost.replaceChildren();
      const tableElement = document.createElement("table");
      tableElement.className = "cm-table-grid";

      const thead = document.createElement("thead");
      const headerRow = document.createElement("tr");
      for (let col = 0; col < table.columnCount; col += 1) {
        const th = document.createElement("th");
        const alignment = table.alignments[col] ?? "none";
        th.style.textAlign = alignment;
        th.appendChild(buildInput(0, col, alignment));
        headerRow.appendChild(th);
      }
      thead.appendChild(headerRow);
      tableElement.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (let row = bodyStart; row < bodyEnd; row += 1) {
        const tr = document.createElement("tr");
        for (let col = 0; col < table.columnCount; col += 1) {
          const td = document.createElement("td");
          td.appendChild(buildInput(row, col, table.alignments[col] ?? "none"));
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tableElement.appendChild(tbody);
      gridHost.appendChild(tableElement);

      footer.replaceChildren();
      const bodyRows = Math.max(0, table.rows.length - 1);
      if (bodyRows > PAGE_SIZE) {
        const pageCount = Math.ceil(bodyRows / PAGE_SIZE);
        const previous = document.createElement("button");
        previous.type = "button";
        previous.textContent = "上一页";
        previous.disabled = page <= 0;
        previous.addEventListener("mousedown", (event) => event.preventDefault());
        previous.addEventListener("click", (event) => {
          event.preventDefault();
          commitActiveInput();
          pageByTable.set(start, Math.max(0, page - 1));
          render();
        });

        const label = document.createElement("span");
        label.className = "cm-table-page";
        label.textContent = `第 ${bodyStart}–${bodyEnd - 1} 行 / 共 ${bodyRows} 行`;

        const next = document.createElement("button");
        next.type = "button";
        next.textContent = "下一页";
        next.disabled = page >= pageCount - 1;
        next.addEventListener("mousedown", (event) => event.preventDefault());
        next.addEventListener("click", (event) => {
          event.preventDefault();
          commitActiveInput();
          pageByTable.set(start, Math.min(pageCount - 1, page + 1));
          render();
        });

        footer.appendChild(previous);
        footer.appendChild(label);
        footer.appendChild(next);
      }
    }

    render();

    const focus = takePendingFocus(start);
    if (focus) {
      requestAnimationFrame(() => {
        focusCell(root, focus.row, focus.col, focus.caret);
      });
    }

    return root;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

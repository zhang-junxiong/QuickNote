import type { EditorView } from "@codemirror/view";
import "./table-insert.css";

const openByDocument = new WeakMap<Document, HTMLDialogElement>();
const maxColumns = 30;
const maxRows = 1000;
const pickerLimit = 6;

interface TableSize {
  columns: number;
  rows: number;
}

interface ExistingTableSize extends TableSize {
  removesContent: (columns: number, rows: number) => boolean;
  restoreFocus?: () => boolean;
}

function dimensionsField(doc: Document, labelText: string, initial: number, max: number) {
  const label = doc.createElement("label");
  const field = doc.createElement("input");
  field.type = "number";
  field.min = "1";
  field.max = String(max);
  field.step = "1";
  field.required = true;
  field.value = String(initial);
  label.append(labelText, field);
  return { label, field };
}

function tableSizePicker(
  page: Document,
  read: () => TableSize | null,
  choose: (size: TableSize) => void,
) {
  const section = page.createElement("div");
  section.className = "qn-table-size-picker";

  const summary = page.createElement("p");
  summary.className = "qn-table-size-summary";
  const grid = page.createElement("div");
  grid.className = "qn-table-size-grid";
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "常用表格尺寸，方向键选择，回车确认尺寸");
  section.append(summary, grid);

  function rowLabel(text: string) {
    const label = page.createElement("span");
    label.className = "qn-table-size-row-label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = text;
    grid.append(label);
  }

  rowLabel("表头");
  const header = Array.from({ length: pickerLimit }, () => {
    const cell = page.createElement("span");
    cell.className = "qn-table-size-header";
    cell.setAttribute("aria-hidden", "true");
    grid.append(cell);
    return cell;
  });
  const cells: { button: HTMLButtonElement; size: TableSize }[] = [];
  let current: HTMLButtonElement | undefined;

  function paint(size: TableSize | null, selected: TableSize | null = size) {
    const previewing = size && (size.columns !== selected?.columns || size.rows !== selected?.rows);
    summary.textContent = size
      ? `${previewing ? "预览 · " : ""}${size.columns} 列 · 1 行表头 · ${size.rows} 行数据`
      : "选择或输入表格尺寸";
    header.forEach((cell, index) => {
      cell.classList.toggle("in-range", size !== null && index < size.columns);
    });
    for (const { button, size: cell } of cells) {
      button.classList.toggle(
        "in-range",
        size !== null && cell.columns <= size.columns && cell.rows <= size.rows,
      );
      button.setAttribute(
        "aria-pressed",
        String(cell.columns === selected?.columns && cell.rows === selected.rows),
      );
    }
  }

  function setTabStop(button: HTMLButtonElement) {
    if (current) current.tabIndex = -1;
    current = button;
    current.tabIndex = 0;
  }

  for (let rows = 1; rows <= pickerLimit; rows++) {
    rowLabel(String(rows));
    for (let columns = 1; columns <= pickerLimit; columns++) {
      const size = { columns, rows };
      const button = page.createElement("button");
      button.type = "button";
      button.className = "qn-table-size-cell";
      button.dataset.cols = String(columns);
      button.dataset.rows = String(rows);
      button.setAttribute("aria-label", `${columns} 列、${rows} 行数据`);
      button.tabIndex = -1;
      button.addEventListener("pointerenter", () => paint(size, read()));
      button.addEventListener("focus", () => {
        setTabStop(button);
        paint(size, read());
      });
      button.addEventListener("click", () => choose(size));
      cells.push({ button, size });
      grid.append(button);
    }
  }
  grid.addEventListener("pointerleave", () => paint(read()));
  grid.addEventListener("focusout", (event) => {
    if (!(event.relatedTarget instanceof Node) || !grid.contains(event.relatedTarget))
      paint(read());
  });
  grid.addEventListener("keydown", (event) => {
    const cell = cells.find(({ button }) => button === event.target);
    if (!cell || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { columns, rows } = cell.size;
    const horizontal = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const vertical = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!horizontal && !vertical) return;
    event.preventDefault();
    const column = Math.min(pickerLimit, Math.max(1, columns + horizontal));
    const row = Math.min(pickerLimit, Math.max(1, rows + vertical));
    cells[(row - 1) * pickerLimit + column - 1]?.button.focus({ preventScroll: true });
  });

  return {
    section,
    sync() {
      const size = read();
      const column = Math.min(size?.columns ?? 1, pickerLimit);
      const row = Math.min(size?.rows ?? 1, pickerLimit);
      setTabStop(cells[(row - 1) * pickerLimit + column - 1]!.button);
      paint(size);
    },
  };
}

export function openTableInsertDialog(
  view: EditorView,
  insert: (columns: number, bodyRows: number) => boolean,
  existingTable?: ExistingTableSize,
): boolean {
  if (view.state.readOnly || view.compositionStarted) return false;
  const page = view.dom.ownerDocument;
  const existing = openByDocument.get(page);
  if (existing?.open) return true;
  const previousFocus = page.activeElement;
  const { doc, selection } = view.state;
  const title = existingTable ? "调整表格尺寸" : "插入表格";
  let applied = false;

  const dialog = page.createElement("dialog");
  dialog.className = "qn-table-insert";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", title);
  const heading = page.createElement("h2");
  heading.textContent = title;
  const form = page.createElement("form");
  const currentColumns = existingTable?.columns ?? 2;
  const currentRows = Math.max(existingTable?.rows ?? 1, 1);
  const columns = dimensionsField(
    page,
    "列数",
    currentColumns,
    Math.max(maxColumns, currentColumns),
  );
  const rows = dimensionsField(page, "数据行数", currentRows, Math.max(maxRows, currentRows));
  const fields = page.createElement("div");
  fields.className = "qn-table-insert-fields";
  fields.append(columns.label, rows.label);
  const readSize = () =>
    columns.field.validity.valid && rows.field.validity.valid
      ? { columns: columns.field.valueAsNumber, rows: rows.field.valueAsNumber }
      : null;
  const picker = tableSizePicker(page, readSize, (size) => {
    columns.field.value = String(size.columns);
    rows.field.value = String(size.rows);
    syncSize();
  });
  const error = page.createElement("p");
  error.className = "qn-table-insert-error";
  error.setAttribute("role", "alert");
  error.hidden = true;

  const actions = page.createElement("div");
  actions.className = "qn-table-insert-actions";
  const cancel = page.createElement("button");
  cancel.type = "button";
  cancel.className = "btn";
  cancel.textContent = "取消";
  cancel.addEventListener("click", () => dialog.close());
  const submit = page.createElement("button");
  submit.type = "submit";
  submit.className = "btn btn-primary";
  submit.textContent = existingTable ? "调整" : "插入";
  actions.append(cancel, submit);
  form.append(fields, picker.section);
  const confirmRemoval = page.createElement("input");
  confirmRemoval.type = "checkbox";
  const warning = page.createElement("label");
  warning.className = "qn-table-insert-warning";
  warning.append(confirmRemoval, "删除新尺寸之外的单元格内容");
  if (existingTable) form.append(warning);

  function syncSize() {
    picker.sync();
    const size = readSize();
    const removesContent = Boolean(size && existingTable?.removesContent(size.columns, size.rows));
    confirmRemoval.checked = false;
    confirmRemoval.required = removesContent;
    warning.hidden = !removesContent;
  }
  columns.field.addEventListener("input", syncSize);
  rows.field.addEventListener("input", syncSize);
  syncSize();
  form.append(error, actions);
  dialog.append(heading, form);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!dialog.open || !form.reportValidity()) return;
    if (
      !view.dom.isConnected ||
      view.state.readOnly ||
      view.compositionStarted ||
      view.state.doc !== doc ||
      !view.state.selection.eq(selection)
    ) {
      error.textContent = "编辑位置已变化，请关闭后重新插入表格";
      error.hidden = false;
      return;
    }
    const width = columns.field.valueAsNumber;
    const height = rows.field.valueAsNumber;
    if (existingTable?.removesContent(width, height) && !confirmRemoval.checked) {
      error.textContent = "请确认是否删除超出新尺寸的内容";
      error.hidden = false;
      return;
    }
    if (insert(width, height)) {
      applied = view.state.doc !== doc;
      dialog.close();
    } else {
      error.textContent = existingTable ? "当前表格无法调整尺寸" : "当前位置不能插入表格";
      error.hidden = false;
    }
  });
  dialog.addEventListener("close", () => {
    if (openByDocument.get(page) === dialog) openByDocument.delete(page);
    dialog.remove();
    function restoreFocus() {
      if (!view.dom.isConnected) return;
      const active = page.activeElement;
      if (active && active !== page.body && active !== previousFocus && active !== view.contentDOM)
        return;
      if (existingTable?.restoreFocus?.()) return;
      if (!applied && previousFocus instanceof HTMLElement && view.dom.contains(previousFocus)) {
        previousFocus.focus({ preventScroll: true });
      } else if (!view.dom.contains(active)) {
        view.focus();
      }
    }
    if (!applied) {
      restoreFocus();
      if (existingTable) {
        // If the committed cell is replaced during redraw, the old focus can be lost.
        page.defaultView?.requestAnimationFrame(() => {
          if (page.activeElement === page.body && view.state.doc === doc) restoreFocus();
        });
      }
      return;
    }
    // Wait for the replacement table to render and restore its own cell focus.
    const window = page.defaultView;
    window?.requestAnimationFrame(() => {
      window.requestAnimationFrame(restoreFocus);
    });
  });

  openByDocument.set(page, dialog);
  page.body.appendChild(dialog);
  dialog.showModal();
  columns.field.focus();
  columns.field.select();
  return true;
}

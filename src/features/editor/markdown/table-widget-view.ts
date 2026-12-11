import type { TableAlignment, TableData, TableMoveAxis, TableMutation } from "./table-model";

export type TableCopyScope = "table" | "row" | "column";

export interface TableWidgetViewActions {
  resize(): void;
  mutate(action: TableMutation): void;
  align(alignment: TableAlignment): void;
  copy(scope: TableCopyScope): Promise<void> | undefined;
  buildInput(row: number, col: number, alignment: TableAlignment): HTMLElement;
  selectGrip(axis: TableMoveAxis, index: number): void;
  keepEditorFocus(): boolean;
  insertEdge(axis: TableMoveAxis, index: number, action: TableMutation): void;
  turnPage(page: number, direction: "previous" | "next"): void;
}

/** DOM-only view. The owner keeps document identity, drafts and mutation guards. */
export function createTableWidgetView(root: HTMLElement, actions: TableWidgetViewActions) {
  const document = root.ownerDocument;
  const toolbar = document.createElement("div");
  toolbar.className = "cm-table-toolbar";

  const title = document.createElement("span");
  title.className = "cm-table-title";
  title.textContent = "表格";
  toolbar.appendChild(title);

  const resize = document.createElement("button");
  resize.type = "button";
  resize.dataset.action = "resize";
  resize.textContent = "调整尺寸";
  resize.title = "调整表格尺寸";
  resize.addEventListener("mousedown", (event) => event.preventDefault());
  resize.addEventListener("click", () => actions.resize());
  toolbar.appendChild(resize);

  const button = (label: string, action: TableMutation, titleText: string): HTMLButtonElement => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.title = titleText;
    element.dataset.action = action;
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      event.preventDefault();
      actions.mutate(action);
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
    element.title = `设置所选列${label}对齐`;
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      event.preventDefault();
      actions.align(alignment);
    });
    alignmentGroup.appendChild(element);
  }
  toolbar.appendChild(alignmentGroup);

  const selectionStatus = document.createElement("span");
  selectionStatus.className = "cm-table-selection-status";
  selectionStatus.hidden = true;
  toolbar.appendChild(selectionStatus);

  const gridHost = document.createElement("div");
  gridHost.className = "cm-table-grid-host";
  const footer = document.createElement("div");
  footer.className = "cm-table-footer";

  root.appendChild(toolbar);
  root.appendChild(gridHost);
  root.appendChild(footer);

  function copyButton(label: string, scope: TableCopyScope) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", async () => {
      if (element.disabled) return;
      const copied = actions.copy(scope);
      if (!copied) return;
      element.disabled = true;
      try {
        await copied;
        element.textContent = "已复制";
      } catch {
        element.textContent = "复制失败";
      } finally {
        window.setTimeout(() => {
          element.textContent = label;
          element.disabled = false;
        }, 1200);
      }
    });
    element.setAttribute("aria-label", label);
    return element;
  }

  toolbar.append(
    copyButton("复制表格", "table"),
    copyButton("复制当前行", "row"),
    copyButton("复制当前列", "column"),
  );
  const pasteStatus = document.createElement("span");
  pasteStatus.className = "cm-table-paste-status";
  pasteStatus.setAttribute("role", "status");
  toolbar.appendChild(pasteStatus);

  function buildGrip(axis: TableMoveAxis, index: number) {
    const grip = document.createElement("button");
    grip.type = "button";
    grip.tabIndex = -1;
    grip.className = `cm-table-grip cm-table-grip-${axis}`;
    grip.dataset.tableMoveAxis = axis;
    grip.dataset.tableMoveIndex = String(index);
    const item = axis === "row" ? `第 ${index} 行` : `第 ${index + 1} 列`;
    grip.title = `点击选择${item}，拖动可移动`;
    grip.setAttribute("aria-label", `选择${item}`);
    grip.addEventListener("click", (event) => {
      if (!event.detail) actions.selectGrip(axis, index);
    });
    return grip;
  }

  function buildEdgeControls(axis: TableMoveAxis, index: number) {
    const column = axis === "column";
    const action = column ? "add-column-before" : index === 0 ? "add-row" : "add-row-before";
    const label = column
      ? `在第 ${index + 1} 列左侧插入列`
      : index === 0
        ? "在表头下方插入行"
        : `在第 ${index} 行上方插入行`;
    const group = document.createElement("div");
    group.className = "cm-table-edge-controls";
    const add = document.createElement("button");
    add.type = "button";
    add.tabIndex = -1;
    add.className = "cm-table-insert-edge";
    add.dataset.tableInsert = action;
    add.textContent = "+";
    add.title = label;
    add.setAttribute("aria-label", label);
    add.addEventListener("mousedown", (event) => {
      if (event.button === 0 && actions.keepEditorFocus()) event.preventDefault();
    });
    add.addEventListener("click", (event) => {
      event.preventDefault();
      if (!add.isConnected) return;
      actions.insertEdge(axis, index, action);
    });
    group.appendChild(add);
    if (column || index > 0) group.appendChild(buildGrip(axis, index));
    return group;
  }

  function gripGutter(row?: number) {
    const gutter = document.createElement("th");
    gutter.className = "cm-table-reorder-gutter";
    if (row === undefined) gutter.setAttribute("aria-hidden", "true");
    else gutter.appendChild(buildEdgeControls("row", row));
    return gutter;
  }

  function renderGrid(table: TableData, page: number, pageSize: number) {
    const bodyStart = 1 + page * pageSize;
    const bodyEnd = Math.min(table.rows.length, bodyStart + pageSize);
    gridHost.replaceChildren();
    const tableElement = document.createElement("table");
    tableElement.className = "cm-table-grid";
    tableElement.style.setProperty("--cm-table-columns", String(table.columnCount));

    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");
    headerRow.dataset.tableRow = "0";
    headerRow.appendChild(gripGutter(table.rows.length === 1 ? 0 : undefined));
    for (let col = 0; col < table.columnCount; col += 1) {
      const th = document.createElement("th");
      th.dataset.tableColumn = String(col);
      const alignment = table.alignments[col] ?? "none";
      th.style.textAlign = alignment;
      th.append(buildEdgeControls("column", col), actions.buildInput(0, col, alignment));
      headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    tableElement.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (let row = bodyStart; row < bodyEnd; row += 1) {
      const tr = document.createElement("tr");
      tr.dataset.tableRow = String(row);
      tr.appendChild(gripGutter(row));
      for (let col = 0; col < table.columnCount; col += 1) {
        const td = document.createElement("td");
        td.dataset.tableColumn = String(col);
        td.appendChild(actions.buildInput(row, col, table.alignments[col] ?? "none"));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tableElement.appendChild(tbody);
    gridHost.appendChild(tableElement);
  }

  function renderPager(table: TableData, page: number, pageSize: number) {
    const bodyStart = 1 + page * pageSize;
    const bodyEnd = Math.min(table.rows.length, bodyStart + pageSize);
    footer.replaceChildren();
    const bodyRows = Math.max(0, table.rows.length - 1);
    if (bodyRows > pageSize) {
      const pageCount = Math.ceil(bodyRows / pageSize);
      const previous = document.createElement("button");
      previous.type = "button";
      previous.dataset.tablePage = "previous";
      previous.textContent = "上一页";
      previous.disabled = page <= 0;
      previous.addEventListener("mousedown", (event) => event.preventDefault());
      previous.addEventListener("click", (event) => {
        event.preventDefault();
        if (page > 0) actions.turnPage(page - 1, "previous");
      });

      const label = document.createElement("span");
      label.className = "cm-table-page";
      label.textContent = `第 ${bodyStart}–${bodyEnd - 1} 行 / 共 ${bodyRows} 行`;

      const next = document.createElement("button");
      next.type = "button";
      next.dataset.tablePage = "next";
      next.textContent = "下一页";
      next.disabled = page >= pageCount - 1;
      next.addEventListener("mousedown", (event) => event.preventDefault());
      next.addEventListener("click", (event) => {
        event.preventDefault();
        if (page < pageCount - 1) actions.turnPage(page + 1, "next");
      });

      footer.appendChild(previous);
      footer.appendChild(label);
      footer.appendChild(next);
    }
  }

  function updateToolbar(selection: string, alignment?: TableAlignment) {
    selectionStatus.hidden = !selection;
    selectionStatus.textContent = selection;
    for (const element of alignmentGroup.querySelectorAll<HTMLButtonElement>("button")) {
      const selected = element.dataset.align === alignment;
      element.classList.toggle("active", selected);
      element.setAttribute("aria-pressed", String(selected));
    }
  }

  return {
    toolbar,
    alignmentGroup,
    gridHost,
    footer,
    pasteStatus,
    renderGrid,
    renderPager,
    updateToolbar,
  };
}

import { structuralShortcutLabels } from "./structural-shortcuts";
import type { TableMoveAxis, TableMutation } from "./table-model";
import type { TableCopyScope } from "./table-widget-view";

export interface TableContextAction {
  id: string;
  label: string;
  disabled?: boolean;
  shortcut?: string;
  run: () => void;
}

export function groupTableContextActions(actions: readonly TableContextAction[]) {
  const row = { id: "tableRows", label: "行操作", actions: [] as TableContextAction[] };
  const column = { id: "tableColumns", label: "列操作", actions: [] as TableContextAction[] };
  const table = { id: "tableOperations", label: "表格操作", actions: [] as TableContextAction[] };
  for (const action of actions) {
    const parts = action.id.split("-");
    if (parts.includes("row")) row.actions.push(action);
    else if (parts.includes("column")) column.actions.push(action);
    else table.actions.push(action);
  }
  return [row, column, table].filter((group) => group.actions.length > 0);
}

interface TableMenuCommands {
  current(): boolean;
  mutate(action: TableMutation): void;
  move(axis: TableMoveAxis, offset: number): void;
  paragraph(side: "before" | "after"): void;
  selectAxis(axis: TableMoveAxis): void;
  copy(scope: TableCopyScope): void;
  tidy(): void;
  resize(): void;
}

interface TableMenuOptions {
  row: number;
  col: number;
  rowCount: number;
  columnCount: number;
  editable: boolean;
  resizeShortcut: string;
  commands: TableMenuCommands;
  block: ((action: "select" | "delete") => void) | null;
  selectStyle?: (() => void) | null;
  deleteStyle?: (() => void) | null;
  sourceCopy: {
    copyMarkdownSelection(): void;
    copyMarkdownTable(): void;
    copyHtmlSelection(): void;
    copyHtmlTable(): void;
  } | null;
  regionActions: TableContextAction[];
}

/** Menu descriptions only; prepared commands retain the owner's document guards. */
export function buildTableContextActions(options: TableMenuOptions): TableContextAction[] {
  const {
    row,
    col,
    rowCount,
    columnCount,
    editable,
    resizeShortcut,
    commands,
    block,
    selectStyle,
    deleteStyle,
    sourceCopy,
    regionActions,
  } = options;
  const { current } = commands;
  const mutate = (
    id: TableMutation,
    label: string,
    unavailable = false,
    shortcut?: string,
  ): TableContextAction => ({
    id,
    label,
    shortcut,
    disabled: unavailable || !editable,
    run: () => {
      if (!unavailable && current()) commands.mutate(id);
    },
  });
  const copy = (scope: TableCopyScope, label: string): TableContextAction => ({
    id: "copy-" + scope,
    label,
    run: () => {
      if (!current()) return;
      commands.copy(scope);
    },
  });
  const move = (
    id: string,
    label: string,
    axis: TableMoveAxis,
    offset: number,
    unavailable: boolean,
    shortcut?: string,
  ): TableContextAction => ({
    id,
    label,
    shortcut,
    disabled: unavailable || !editable,
    run: () => {
      if (unavailable || !current()) return;
      commands.move(axis, offset);
    },
  });
  const paragraph = (
    side: "before" | "after",
    label: string,
    shortcut?: string,
  ): TableContextAction => ({
    id: `paragraph-${side}`,
    label,
    shortcut,
    disabled: !editable,
    run: () => {
      if (current()) commands.paragraph(side);
    },
  });
  return [
    {
      id: "select-current-row",
      label: "选择当前行",
      shortcut: "Ctrl+L",
      run: () => {
        if (current()) commands.selectAxis("row");
      },
    },
    {
      id: "select-current-column",
      label: "选择当前列",
      run: () => {
        if (current()) commands.selectAxis("column");
      },
    },
    {
      id: "select-table-block",
      label: "选择整张表格",
      shortcut: structuralShortcutLabels.selectBlock,
      disabled: !block,
      run: () => block?.("select"),
    },
    {
      id: "delete-table-block",
      label: "删除整张表格",
      shortcut: structuralShortcutLabels.deleteBlock,
      disabled: !block || !editable,
      run: () => block?.("delete"),
    },
    ...(selectStyle ? [{ id: "select-style-scope", label: "选择样式范围", run: selectStyle }] : []),
    ...(deleteStyle
      ? [
          {
            id: "delete-style-scope",
            label: "删除样式范围",
            shortcut: structuralShortcutLabels.deleteStyleScope,
            disabled: !editable,
            run: deleteStyle,
          },
        ]
      : []),
    ...(sourceCopy
      ? [
          {
            id: "copy-markdown",
            label: "复制为 Markdown",
            shortcut: "Ctrl+Shift+C",
            run: sourceCopy.copyMarkdownSelection,
          },
          {
            id: "copy-table-markdown",
            label: "复制整张表格为 Markdown",
            run: sourceCopy.copyMarkdownTable,
          },
          {
            id: "copy-html-code",
            label: "复制为 HTML 代码",
            run: sourceCopy.copyHtmlSelection,
          },
          {
            id: "copy-table-html-code",
            label: "复制整张表格为 HTML 代码",
            run: sourceCopy.copyHtmlTable,
          },
        ]
      : []),
    ...regionActions,
    {
      id: "tidy-table-source",
      label: "整理表格源码",
      disabled: !editable,
      run: () => {
        if (current()) commands.tidy();
      },
    },
    paragraph("before", "在表格前插入段落"),
    paragraph("after", "在表格后插入段落", "Ctrl+Shift+Enter"),
    mutate("add-row-before", "在上方插入行", row === 0),
    mutate("add-row", "在下方插入行", false, "Ctrl+Enter"),
    mutate("delete-row", "删除当前行", row === 0, structuralShortcutLabels.deleteLine),
    mutate("add-column-before", "在左侧插入列"),
    mutate("add-column", "在右侧插入列"),
    mutate("delete-column", "删除当前列", columnCount === 1),
    move("move-row-up", "上移当前行", "row", -1, row <= 1, "Alt+↑"),
    move("move-row-down", "下移当前行", "row", 1, row === 0 || row >= rowCount - 1, "Alt+↓"),
    move("move-column-left", "左移当前列", "column", -1, col <= 0),
    move("move-column-right", "右移当前列", "column", 1, col >= columnCount - 1),
    {
      id: "resize",
      label: "调整表格尺寸",
      shortcut: resizeShortcut,
      disabled: !editable,
      run: () => {
        if (current()) commands.resize();
      },
    },
    copy("row", "复制当前行"),
    copy("column", "复制当前列"),
    copy("table", "复制整张表格"),
  ];
}

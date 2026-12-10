import { invertedEffects, isolateHistory, redo, undo } from "@codemirror/commands";
import { StateEffect, Text, type ChangeSpec, type EditorSelection } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import {
  editorFormatShortcutOverrides,
  getEditorFormatShortcut,
  matchEditorFormatShortcut,
} from "../format-shortcuts";
import { jumpEditorToPosition } from "../navigation-position";
import { clipboardDocument } from "./clipboard-origin";
import { inlineStyleEnvelope } from "./clipboard-style";
import { writePlainTextClipboard } from "./clipboard-text";
import {
  handleDocumentSearchShortcut,
  openDocumentSearch,
  revealTableRowEvent,
} from "./document-search";
import { editInlineText, type InlineTextCommand } from "./editing-shortcuts";
import { cellWordDeletion, wordAt } from "./selection-commands";
import {
  readTableClipboardGrid,
  readTableStructureClipboard,
  tableClipboardPayload,
  writeStructuredTableClipboard,
  writeTableClipboard,
  type TableClipboardGrid,
} from "./table-clipboard";
import { openTableInsertDialog } from "./table-insert";
import {
  prepareTableLinkEdit,
  tableLinkAtSelection,
  tableLinkReferenceKeyAtSelection,
  tablePreviewLinkCaret,
  type EditorLinkRequest,
} from "./link-picker-edit";
import { referenceKey } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { deleteMarkdownBlocks, selectMarkdownBlocks } from "./move-markdown-block";
import { encodeInlineLiteralText } from "./plain-text-paste";
import { structuralEditorShortcut, structuralShortcutLabels } from "./structural-shortcuts";
import { styleDeletionChanges, styleDeletionScopeAt, styleScopeAt } from "./style-scope";
import {
  isAllowedTableLink,
  renderTableInline,
  tableInlineMathContains,
  tableLinkReferences,
} from "./table-inline";
import {
  alignmentMarker,
  clearTableRegion,
  decodeTablePipes,
  encodeTableCellBreaks,
  encodeTablePipes,
  escapeEditedCellText,
  fillTableRegion,
  moveTableItem,
  mutateTable,
  parseTableAt,
  pasteTableCells,
  pasteTableStructure,
  planTableParagraph,
  resizeTable,
  serializeDelimiter,
  serializeRow,
  tableCellRegion,
  tableCellAtSource,
  tableCellLiteralSpans,
  tableCellSourceRange,
  tidyTableSource,
  unescapeCellText,
  type TableAlignment,
  type TableCellPoint,
  type TableCellRegion,
  type TableData,
  type TableMoveAxis,
  type TableMutation,
  type TableStructureClipboard,
} from "./table-model";
import { bindTableReorder } from "./table-reorder";
import { paintTableRegion } from "./table-region";

const PAGE_SIZE = 100;
const COMMIT_DELAY_MS = 400;

interface CellSelection {
  anchor: TableCellPoint;
  head: TableCellPoint;
  wholeColumn?: boolean;
}

type TableGridSelection =
  { kind: "row"; row: number } | { kind: "cells"; selection: CellSelection };

interface PendingFocus {
  start: number;
  row: number;
  col: number;
  caret: number;
  selectionEnd?: number;
  selectionDirection?: HTMLTextAreaElement["selectionDirection"];
  rowSelected?: boolean;
  cellSelection?: CellSelection;
  pageAnchor?: TableCellPoint;
  pager?: "previous" | "next";
  sourceElement?: Element;
  preventScroll?: boolean;
}

type CellFocus = Pick<
  PendingFocus,
  "row" | "col" | "caret" | "selectionEnd" | "selectionDirection"
>;
const structureFocus = StateEffect.define<{ start: number; before: CellFocus; after: CellFocus }>({
  map: (value, changes) => ({ ...value, start: changes.mapPos(value.start, 1) }),
});

export const tableFocusHistory = invertedEffects.of((transaction) =>
  transaction.effects
    .filter((effect) => effect.is(structureFocus))
    .map(({ value }) =>
      structureFocus.of({ start: value.start, before: value.after, after: value.before }),
    ),
);

interface TableEditorState {
  pendingFocus: PendingFocus | null;
  pages: Map<number, number>;
  suppressDeleteRepeat?: boolean;
  lastTabCell?: {
    selection: EditorSelection;
    doc: Text;
    cell: TableReadingPosition;
    blurredInput?: WeakRef<HTMLTextAreaElement>;
  };
}

export interface TableReadingPosition {
  readonly sourceOffset: number;
  readonly tableStart: number;
  readonly row: number;
  readonly col: number;
  readonly page: number;
  readonly gridSelection?: TableGridSelection;
  readonly focus:
    | { kind: "link"; href: string; index: number }
    | {
        kind: "cell";
        from: number;
        to: number;
        direction: HTMLTextAreaElement["selectionDirection"];
      };
}

export interface TableTabPosition {
  pages: ReadonlyMap<number, number>;
  cell: TableReadingPosition | null;
  viewport?: { start: number; offset: number };
}

const stateByEditor = new WeakMap<EditorView, TableEditorState>();
const editabilityObservers = new WeakMap<HTMLElement, MutationObserver>();
const reorderControllers = new WeakMap<HTMLElement, ReturnType<typeof bindTableReorder>>();
const readingProviders = new WeakMap<
  HTMLElement,
  {
    showPage: (page: number) => boolean;
    restoreGridSelection: (selection: TableGridSelection, page: number) => void;
  }
>();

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

const cellActionProviders = new WeakMap<HTMLTextAreaElement, () => TableContextAction[]>();
const cellFormatProviders = new WeakMap<
  HTMLTextAreaElement,
  (action: InlineTextCommand) => boolean
>();
const cellPasteProviders = new WeakMap<
  HTMLTextAreaElement,
  (data: Pick<DataTransfer, "getData">) => boolean
>();
const cellPlainPasteProviders = new WeakMap<HTMLTextAreaElement, (text: string) => boolean>();
const cellAxisCutProviders = new WeakMap<HTMLTextAreaElement, () => boolean>();
const pendingAxisCuts = new WeakSet<EditorView>();
const cellBaselines = new WeakMap<HTMLTextAreaElement, string>();
const cellDocuments = new WeakMap<HTMLTextAreaElement, Text>();
const cellToolbarProviders = new WeakMap<
  HTMLTextAreaElement,
  {
    view: EditorView;
    signature: string;
    readLink: () => string | null;
    readReferenceKey: () => string | null;
    openSearch: (replace: boolean) => void;
    prepareLink: (afterBlur?: boolean) => EditorLinkRequest | null;
    prepareResize: (afterBlur?: boolean) => (() => boolean) | null;
    prepareReading: (
      link: HTMLElement | null,
      afterBlur: boolean,
    ) => (() => TableReadingPosition | null) | null;
  }
>();
export const tableLinkActivateEvent = "quicknote-table-link-activate";
export const tableLinkPickEvent = "quicknote-table-link-pick";

interface TableCellChange {
  from: number;
  to: number;
  insert: string;
}

export interface TableStatisticsSource {
  composing: boolean;
  change: TableCellChange | null;
  selection: string[][] | string | null;
}

const tableStatisticsProviders = new WeakMap<HTMLTextAreaElement, () => TableStatisticsSource>();

/** Observe a focused cell without making its native draft a CodeMirror transaction. */
export function activeTableStatistics(view: EditorView): TableStatisticsSource | null {
  const input = view.root.activeElement;
  if (!(input instanceof HTMLTextAreaElement) || !view.contentDOM.contains(input)) return null;
  return tableStatisticsProviders.get(input)?.() ?? null;
}

export function tableCellAt(target: EventTarget | null): HTMLTextAreaElement | null {
  if (!(target instanceof Element)) return null;
  if (target instanceof HTMLTextAreaElement && target.classList.contains("cm-table-cell"))
    return target;
  return (
    target
      .closest(".cm-table-cell-host")
      ?.querySelector<HTMLTextAreaElement>("textarea.cm-table-cell") ?? null
  );
}

function previewTableLink(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>(".cm-table-cell-preview [data-href]");
}

export function tableCellLink(target: EventTarget | null): string | null {
  return previewTableLink(target)?.dataset.href ?? null;
}

export function tableCellPreviewCaret(view: EditorView, target: EventTarget | null) {
  const link = previewTableLink(target);
  const preview = link?.closest(".cm-table-cell-preview");
  if (!link || !preview) return undefined;
  const cell = tableCellAt(link);
  const href = link.dataset.href;
  if (
    !href ||
    !cell ||
    cell.value !== cellBaselines.get(cell) ||
    cellDocuments.get(cell) !== view.state.doc
  )
    return null;
  const occurrences = [...preview.querySelectorAll<HTMLElement>("[data-href]")].filter(
    (other) =>
      other.dataset.href === href && other.dataset.referenceKey === link.dataset.referenceKey,
  );
  return tablePreviewLinkCaret(
    cell.value,
    href,
    link.dataset.referenceKey ?? null,
    occurrences.indexOf(link),
    occurrences.length,
    tableLinkReferences(view.state.doc),
  );
}

export function tableCellReferenceKey(view: EditorView, target: EventTarget | null): string | null {
  const label = previewTableLink(target)?.dataset.referenceKey;
  if (label) return label;
  const cell = tableCellAt(target);
  const origin = cell && cell === target && cellToolbarProviders.get(cell);
  return origin && origin.view === view ? origin.readReferenceKey() : null;
}

export function editingTableCellLink(view: EditorView, target: EventTarget | null): string | null {
  const cell = tableCellAt(target);
  const origin = cell && cell === target && cellToolbarProviders.get(cell);
  return origin && origin.view === view ? origin.readLink() : null;
}

export function prepareTableReadingPosition(
  view: EditorView,
  target: EventTarget | null,
  afterBlur = false,
): (() => TableReadingPosition | null) | null {
  const cell = tableCellAt(target);
  const origin = cell && cellToolbarProviders.get(cell);
  return origin?.view === view ? origin.prepareReading(previewTableLink(target), afterBlur) : null;
}

/** A toolbar focusin arrives after the textarea blur cleared the visible grid selection. */
export function prepareBlurredTableReadingPosition(
  view: EditorView,
  target: EventTarget | null,
): (() => TableReadingPosition | null) | null {
  const { doc, selection } = view.state;
  const current = () =>
    view.dom.isConnected &&
    !retiredEditors.has(view) &&
    !view.compositionStarted &&
    view.state.doc === doc &&
    view.state.selection.eq(selection) &&
    !view.contentDOM.contains(view.root.activeElement);
  if (!current()) return null;

  if (target instanceof HTMLTextAreaElement) {
    const state = stateByEditor.get(view);
    const previous = state?.lastTabCell;
    const input = previous?.blurredInput;
    if (
      !previous ||
      input?.deref() !== target ||
      previous.doc !== doc ||
      !previous.selection.eq(selection)
    )
      return null;
    return () =>
      current() && state?.lastTabCell === previous && previous.blurredInput === input
        ? previous.cell
        : null;
  }

  const link = previewTableLink(target);
  if (!link || !view.contentDOM.contains(link)) return null;
  const read = prepareTableReadingPosition(view, link, true);
  return read && (() => (current() && view.contentDOM.contains(link) ? read() : null));
}

/** Restore a captured row or range after the origin table is rendered again. */
export function restoreTableGridSelection(cell: HTMLTextAreaElement, point: TableReadingPosition) {
  if (
    !point.gridSelection ||
    !cell.isConnected ||
    cell.dataset.row !== String(point.row) ||
    cell.dataset.col !== String(point.col)
  )
    return;
  const table = cell.closest<HTMLElement>(".cm-table-widget");
  if (table?.dataset.tableStart !== String(point.tableStart)) return;
  readingProviders.get(table)?.restoreGridSelection(point.gridSelection, point.page);
}

export function runTableCellFormat(cell: HTMLTextAreaElement, action: InlineTextCommand): boolean {
  return cell.isConnected && (cellFormatProviders.get(cell)?.(action) ?? false);
}

export function openTableCellSearch(view: EditorView, cell: HTMLTextAreaElement, replace: boolean) {
  const origin = cellToolbarProviders.get(cell);
  if (origin?.view === view && view.root.activeElement === cell) origin.openSearch(replace);
}

export function prepareTableCellLink(cell: HTMLTextAreaElement): EditorLinkRequest | null {
  return cell.isConnected ? (cellToolbarProviders.get(cell)?.prepareLink() ?? null) : null;
}

/** The toolbar's focus event can originate from a textarea that blur just rebuilt. */
export function prepareBlurredTableCellLink(
  view: EditorView,
  cell: HTMLTextAreaElement,
): EditorLinkRequest | null {
  const origin = cellToolbarProviders.get(cell);
  return origin?.view === view ? origin.prepareLink(true) : null;
}

export function prepareTableCellResize(
  view: EditorView,
  cell: HTMLTextAreaElement,
  afterBlur = false,
): (() => boolean) | null {
  const origin = cellToolbarProviders.get(cell);
  return origin?.view === view ? origin.prepareResize(afterBlur) : null;
}

export function pasteTableClipboardAt(
  cell: HTMLTextAreaElement,
  data: Pick<DataTransfer, "getData">,
): boolean {
  const paste = cell.isConnected ? cellPasteProviders.get(cell) : undefined;
  return paste?.(data) ?? false;
}

export function pastePlainTextAtTableCell(cell: HTMLTextAreaElement, text: string): boolean {
  return cell.isConnected && (cellPlainPasteProviders.get(cell)?.(text) ?? false);
}

export function cutTableAxisAt(cell: HTMLTextAreaElement): boolean {
  return cell.isConnected && (cellAxisCutProviders.get(cell)?.() ?? false);
}

export function sameTableCellDocument(
  before: HTMLTextAreaElement,
  after: HTMLTextAreaElement,
): boolean {
  const committed = cellDocuments.get(before);
  return committed !== undefined && committed === cellDocuments.get(after);
}

export function captureTableGridSelection(cell: HTMLTextAreaElement) {
  const read = cellToolbarProviders.get(cell)?.prepareReading(null, true);
  if (!read?.()?.gridSelection) return undefined;
  return (target: HTMLTextAreaElement) => {
    const position = read();
    const root = target.closest<HTMLElement>(".cm-table-widget");
    if (!root || !position?.gridSelection) return;
    readingProviders.get(root)?.restoreGridSelection(position.gridSelection, position.page);
  };
}

export function tableContextActions(input: HTMLTextAreaElement): readonly TableContextAction[] {
  return input.isConnected ? (cellActionProviders.get(input)?.() ?? []) : [];
}

function tableState(view: EditorView): TableEditorState {
  const existing = stateByEditor.get(view);
  if (existing) return existing;
  const state = { pendingFocus: null, pages: new Map<number, number>() };
  stateByEditor.set(view, state);
  return state;
}

export function clearTableTabCell(view: EditorView) {
  const state = stateByEditor.get(view);
  if (state) state.lastTabCell = undefined;
}

export function captureTableTabPosition(view: EditorView): TableTabPosition | undefined {
  const state = stateByEditor.get(view);
  if (!state) return undefined;
  const active = view.root.activeElement;
  const read = prepareTableReadingPosition(view, active);
  const previous = state.lastTabCell;
  const cell =
    read?.() ??
    (!view.contentDOM.contains(active) &&
    previous?.doc === view.state.doc &&
    previous.selection.eq(view.state.selection)
      ? previous.cell
      : null);
  const top = view.scrollDOM.getBoundingClientRect().top;
  // CodeMirror measures a block widget as one source range, even when its table is thousands of pixels tall.
  let viewport: TableTabPosition["viewport"];
  for (const table of view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-widget")) {
    const bounds = table.getBoundingClientRect();
    if (bounds.top <= top && bounds.bottom > top) {
      viewport = {
        start: Number(table.dataset.tableStart),
        offset: (top - bounds.top) / view.scaleY,
      };
      break;
    }
  }
  if (cell || viewport || state.pages.size) {
    return { cell, viewport, pages: new Map(state.pages) };
  }
  return undefined;
}

export function restoreTableTabPosition(view: EditorView, position: TableTabPosition) {
  const { doc, selection } = view.state;
  const window = view.dom.ownerDocument.defaultView;
  if (!window) return;
  const findTable = (start: number) =>
    view.contentDOM.querySelector<HTMLElement>(`.cm-table-widget[data-table-start="${start}"]`);
  const state = tableState(view);
  for (const [start, page] of position.pages) {
    const table = findTable(start);
    if (table) readingProviders.get(table)?.showPage(page);
    else state.pages.set(start, page);
  }

  const { viewport, cell } = position;
  if (!viewport && !cell) return;
  if (cell) state.lastTabCell = { selection, doc, cell };
  const userInput = new AbortController();
  for (const event of ["pointerdown", "wheel", "keydown"]) {
    view.dom.addEventListener(event, () => userInput.abort(), {
      capture: true,
      signal: userInput.signal,
    });
  }
  const current = () =>
    !userInput.signal.aborted &&
    !retiredEditors.has(view) &&
    view.dom.isConnected &&
    view.state.doc === doc &&
    view.state.selection.eq(selection);

  function restore() {
    if (!current()) return;
    if (viewport) {
      const table = findTable(viewport.start);
      if (table) {
        const offset =
          table.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top;
        view.scrollDOM.scrollTop += offset / view.scaleY + viewport.offset;
      }
    }
    if (!cell) return;
    const table = findTable(cell.tableStart);
    const input = table?.querySelector<HTMLTextAreaElement>(
      `.cm-table-cell[data-row="${cell.row}"][data-col="${cell.col}"]`,
    );
    if (!input) return;
    // Keyboard tab switching focuses the editor. A mouse click in the notes list keeps list focus.
    const focus = view.root.activeElement === view.contentDOM;
    if (cell.focus.kind === "cell") {
      if (focus) input.focus({ preventScroll: true });
      input.setSelectionRange(cell.focus.from, cell.focus.to, cell.focus.direction);
      restoreTableGridSelection(input, cell);
    } else if (focus) {
      const link = input.parentElement?.querySelectorAll<HTMLElement>(
        ".cm-table-cell-preview [data-href]",
      )[cell.focus.index];
      if (link?.dataset.href === cell.focus.href) link.focus({ preventScroll: true });
    }
  }

  window.requestAnimationFrame(() => {
    if (!current()) {
      userInput.abort();
      return;
    }
    if (viewport && !findTable(viewport.start)) {
      view.dispatch({ effects: EditorView.scrollIntoView(viewport.start, { y: "start" }) });
    }
    // Let the initial CodeMirror scroll effect and the restored page's measurements settle first.
    window.requestAnimationFrame(() => {
      restore();
      userInput.abort();
    });
  });
}

export function focusInsertedTable(view: EditorView, start: number, row: number, selectionEnd = 0) {
  const state = tableState(view);
  state.pages.delete(start);
  state.pendingFocus = { start, row, col: 0, caret: 0, selectionEnd };
}
type CellCommit = "clean" | "changed" | "blocked";
type CopyScope = "table" | "row" | "column";
type FlushCell = (restoreFocus?: boolean) => boolean;
const blockedFlushes = new Map<FlushCell, EditorView>();
const retiredEditors = new WeakSet<EditorView>();
let activeFlush: { view: EditorView; flush: FlushCell } | null = null;

/** 窗口关闭等场景下强制提交当前表格单元格中尚未提交的输入。 */
export function flushActiveTableEdit(owner?: EditorView, restoreFocus = true): boolean {
  const pending = new Set<FlushCell>();
  for (const [flush, view] of blockedFlushes) {
    if (!owner || owner === view) pending.add(flush);
  }
  if (activeFlush && (!owner || owner === activeFlush.view)) pending.add(activeFlush.flush);
  let complete = true;
  for (const flush of pending) {
    if (!flush(restoreFocus)) complete = false;
  }
  return complete;
}

export function releaseTableEdits(view: EditorView) {
  retiredEditors.add(view);
  if (activeFlush?.view === view) activeFlush = null;
  for (const [flush, owner] of blockedFlushes) {
    if (owner === view) blockedFlushes.delete(flush);
  }
}

function pageAtRow(row: number) {
  return Math.floor(Math.max(0, row - 1) / PAGE_SIZE);
}

function captureCellSelection(input: HTMLTextAreaElement) {
  return {
    draft: input.value,
    start: input.selectionStart,
    end: input.selectionEnd,
    direction: input.selectionDirection,
  };
}

const cellSourcePrefix = "x ";

function parseCellSelection(selection: ReturnType<typeof captureCellSelection>) {
  const { draft, start, end } = selection;
  // A cell's native LF is a source <br>. Keep the contents inline and map the
  // parser's boundaries back to native textarea offsets.
  const encoded = encodeTableCellBreaks(draft);
  const source = cellSourcePrefix + encoded;
  let offsets: number[] | undefined;
  if (encoded.length !== draft.length) {
    let offset = cellSourcePrefix.length;
    offsets = [offset];
    for (let index = 0; index < draft.length; index += 1) {
      offset += draft[index] === "\n" && source.startsWith("<br>", offset) ? 4 : 1;
      offsets.push(offset);
    }
  }
  return {
    source,
    encoded,
    tree: quicknoteMarkdownParser.parse(source),
    from: offsets?.[start] ?? start + cellSourcePrefix.length,
    to: offsets?.[end] ?? end + cellSourcePrefix.length,
    nativeOffset: (position: number) =>
      offsets ? offsets.indexOf(position) : position - cellSourcePrefix.length,
  };
}

function styleScopeInCell(
  selection: ReturnType<typeof captureCellSelection>,
  document: Text,
  deleting = false,
) {
  const { draft } = selection;
  const syntax = parseCellSelection(selection);
  const linkDestinations =
    draft.includes("[") || draft.includes("$") ? tableLinkDestinations(document) : null;
  if (
    linkDestinations &&
    tableInlineMathContains(
      syntax.encoded,
      syntax.from - cellSourcePrefix.length,
      tableLinkReferences(document),
    )
  )
    return null;
  const resolve = deleting ? styleDeletionScopeAt : styleScopeAt;
  const scope = resolve(
    syntax.source,
    syntax.tree,
    { from: syntax.from, to: syntax.to },
    (key) => linkDestinations?.has(key) ?? false,
  );
  if (!scope) return null;
  if (deleting && !styleDeletionChanges(Text.of([syntax.source]), syntax.tree, scope)) return null;
  const from = syntax.nativeOffset(scope.from);
  const to = syntax.nativeOffset(scope.to);
  return from >= 0 && to > from && to <= draft.length ? { from, to } : null;
}

function tableLinkDestinations(doc: Text) {
  return new Map(
    Object.entries(tableLinkReferences(doc)).map(([key, { href }]) => [referenceKey(key), href]),
  );
}

function selectionInCommittedCell(
  selection: ReturnType<typeof captureCellSelection>,
  value: string,
) {
  const { draft, start, end, direction } = selection;
  const offset =
    draft !== value && draft.trim() === value ? draft.length - draft.trimStart().length : 0;
  return {
    start: Math.min(Math.max(0, start - offset), value.length),
    end: Math.min(Math.max(0, end - offset), value.length),
    direction,
  };
}

function focusCell(
  root: HTMLElement,
  row: number,
  col: number,
  caret: number,
  selectionEnd = caret,
  selectionDirection?: HTMLTextAreaElement["selectionDirection"],
  preventScroll?: boolean,
) {
  const target = root.querySelector<HTMLTextAreaElement>(
    `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
  );
  if (!target) return;
  target.focus({ preventScroll });
  const position = Math.min(Math.max(0, caret), target.value.length);
  const end = Math.min(Math.max(position, selectionEnd), target.value.length);
  target.setSelectionRange(position, end, selectionDirection ?? undefined);
  return target;
}

export function restoreTableReadingPosition(view: EditorView, point: TableReadingPosition): void {
  const { doc, selection } = view.state;
  const owner = view.dom.ownerDocument;
  const window = owner.defaultView;
  if (!window) return;
  const findTable = () =>
    view.contentDOM.querySelector<HTMLElement>(
      `.cm-table-widget[data-table-start="${point.tableStart}"]`,
    );
  const canRestore = () => {
    const active = view.root.activeElement;
    return (
      view.dom.isConnected &&
      !retiredEditors.has(view) &&
      !view.compositionStarted &&
      view.state.doc === doc &&
      view.state.selection.eq(selection) &&
      (!active || active === view.contentDOM || active === owner.body)
    );
  };
  if (!canRestore()) return;
  if (!findTable()) tableState(view).pages.set(point.tableStart, point.page);

  function focus(target: HTMLElement) {
    target.focus({ preventScroll: true });
    if (view.root.activeElement === target) {
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }

  function restore(table: HTMLElement) {
    if (!readingProviders.get(table)?.showPage(point.page)) return;
    const cell = table.querySelector<HTMLTextAreaElement>(
      `.cm-table-cell[data-row="${point.row}"][data-col="${point.col}"]`,
    );
    if (!cell) return;
    if (point.focus.kind === "link") {
      const link = cell.parentElement?.querySelectorAll<HTMLElement>(
        ".cm-table-cell-preview [data-href]",
      )[point.focus.index];
      if (link?.dataset.href === point.focus.href) focus(link);
      return;
    }
    focus(cell);
    cell.setSelectionRange(point.focus.from, point.focus.to, point.focus.direction ?? undefined);
    restoreTableGridSelection(cell, point);
  }

  window.requestAnimationFrame(() => {
    if (!canRestore()) return;
    const table = findTable();
    if (table) restore(table);
    else view.dispatch({ effects: EditorView.scrollIntoView(point.sourceOffset) });
    window.requestAnimationFrame(() => {
      if (!canRestore()) return;
      const rendered = findTable();
      if (rendered) restore(rendered);
    });
  });
}

export function tableReadingSourceSelection(view: EditorView, point: TableReadingPosition) {
  if (point.focus.kind !== "cell") return null;
  const range = parseTableAt(view.state, point.tableStart)?.rowRanges[point.row]?.[point.col];
  if (!range) return null;
  const { from, to } = tableCellSourceRange(view.state.sliceDoc(range.from, range.to), point.focus);
  const start = range.from + from;
  const end = range.from + to;
  return point.focus.direction === "backward"
    ? { anchor: end, head: start }
    : { anchor: start, head: end };
}

export function focusTableSourcePosition(
  view: EditorView,
  position: number,
  end = position,
  direction?: HTMLTextAreaElement["selectionDirection"],
) {
  const cell = tableCellAtSource(view.state, position);
  if (!cell) return;
  const { tableStart, row, col, caret } = cell;
  let selectionEnd = caret;
  if (end !== position || direction !== undefined) {
    const range = parseTableAt(view.state, tableStart)?.rowRanges[row]?.[col];
    if (!range || position < range.from || end > range.to) return;
    const last = tableCellAtSource(view.state, end);
    if (last?.row !== row || last.col !== col || last.tableStart !== tableStart) return;
    selectionEnd = last.caret;
  }
  restoreTableReadingPosition(view, {
    sourceOffset: position,
    tableStart,
    row,
    col,
    page: row === 0 ? (tableState(view).pages.get(tableStart) ?? 0) : pageAtRow(row),
    focus: { kind: "cell", from: caret, to: selectionEnd, direction: direction ?? "none" },
  });
}

export class TableWidget extends WidgetType {
  constructor(
    readonly start: number,
    readonly signature: string,
    readonly referenceStamp: string,
    readonly notePath: string,
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return (
      other.start === this.start &&
      other.signature === this.signature &&
      other.referenceStamp === this.referenceStamp &&
      other.notePath === this.notePath
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const { start, notePath, signature } = this;
    const tableEditorState = tableState(view);
    const pageByTable = tableEditorState.pages;
    const root = document.createElement("div");
    root.className = "cm-table-widget";
    root.dataset.tableStart = String(start);

    let parsedDocument = view.state.doc;
    let parsedTable = parseTableAt(view.state, start);
    const initial = parsedTable;
    if (!initial) {
      root.textContent = "表格解析失败，已保留原始源码";
      return root;
    }
    root.dataset.tableEnd = String(initial.end);

    let activeRow = 0;
    let activeCol = 0;
    const pending = tableEditorState.pendingFocus;
    // CodeMirror maps the old block decoration first and refreshes the widget's
    // source signature on a later frame. Only the refreshed widget owns the handoff.
    const pendingSelection =
      pending?.start === start && signature === view.state.sliceDoc(initial.start, initial.end)
        ? pending
        : null;
    let selectedRow = pendingSelection?.rowSelected ? pendingSelection.row : null;
    let cellSelection = pendingSelection?.cellSelection;
    let pageAnchor = pendingSelection?.pageAnchor;
    let lastFocusedCell: TableCellPoint | undefined;
    let movingRangeFocus = false;
    let shiftClickedCell: HTMLTextAreaElement | null = null;
    let composing = false;
    const draftSources = new Map<string, { original: string; value: string; source: string }>();

    function cellDraftSource(table: TableData, row: number, col: number, value: string) {
      const original = table.sourceRows[row]?.[col] ?? "";
      const draft = draftSources.get(`${row}:${col}`);
      if (draft?.original !== original) return escapeEditedCellText(value, original);
      return draft.value === value ? draft.source : escapeEditedCellText(value, draft.source);
    }

    function setTablePendingFocus(focus: PendingFocus) {
      const active = view.root.activeElement;
      tableEditorState.pendingFocus = {
        ...focus,
        sourceElement:
          focus.sourceElement ??
          (active instanceof HTMLTextAreaElement && active.classList.contains("cm-table-cell")
            ? active
            : undefined),
      };
    }

    function canEdit() {
      return !view.state.readOnly && !composing;
    }

    const reorder = bindTableReorder(root, {
      canStart: () => canEdit() && !view.compositionStarted && !retiredEditors.has(view),
      document: () => view.state.doc,
      select(axis, index, document) {
        if (view.state.doc === document) selectGrip(axis, index);
      },
      move(axis, from, to, document) {
        if (view.state.doc !== document) return;
        const table = resolveTableControl();
        if (!table) return;
        const [row, col] =
          axis === "row"
            ? [from, activeRow === from ? activeCol : 0]
            : [activeCol === from ? activeRow : 0, from];
        applyMove(axis, from, to, row, col, table);
      },
    });
    reorderControllers.set(root, reorder);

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
    resize.addEventListener("click", () => resizeAt(activeRow, activeCol));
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
      element.title = `设置所选列${label}对齐`;
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", (event) => {
        event.preventDefault();
        applyAlignment(alignment);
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

    footer.addEventListener("focusout", (event) => {
      const target = event.relatedTarget;
      if (movingRangeFocus || (target instanceof Node && root.contains(target))) return;
      clearCellSelection();
      lastFocusedCell = undefined;
    });

    function currentTable(): TableData | null {
      if (parsedDocument !== view.state.doc) {
        parsedDocument = view.state.doc;
        parsedTable = parseTableAt(view.state, start);
      }
      return parsedTable;
    }

    function clearRowSelection() {
      if (selectedRow === null) return;
      gridHost.querySelector(".cm-table-row-selected")?.classList.remove("cm-table-row-selected");
      selectedRow = null;
    }

    function selectedRegion() {
      return cellSelection && tableCellRegion(cellSelection.anchor, cellSelection.head);
    }

    function selectedAxisAt(row: number, col: number): TableMoveAxis | null {
      if (selectedRow === row) return "row";
      if (cellSelection?.wholeColumn && cellSelection.anchor.col === col) return "column";
      return null;
    }
    function alignmentColumns() {
      const region = selectedRegion();
      return region ?? { left: activeCol, right: activeCol };
    }

    function clearCellSelection() {
      pageAnchor = undefined;
      if (!cellSelection) return;
      cellSelection = undefined;
      paintTableRegion(gridHost, null);
      updateToolbar();
    }

    function selectionLabel(region: TableCellRegion) {
      return `已选 ${region.bottom - region.top + 1} 行 × ${region.right - region.left + 1} 列`;
    }

    function cellPoint(cell: HTMLTextAreaElement): TableCellPoint {
      return { row: Number(cell.dataset.row), col: Number(cell.dataset.col) };
    }

    function samePoint(left: TableCellPoint, right: TableCellPoint) {
      return left.row === right.row && left.col === right.col;
    }

    function selectCells(anchor: TableCellPoint, head: TableCellPoint) {
      pageAnchor = undefined;
      clearRowSelection();
      if (samePoint(anchor, head)) {
        clearCellSelection();
        return;
      }
      cellSelection = { anchor, head };
      const region = tableCellRegion(anchor, head);
      paintTableRegion(gridHost, region);
      updateToolbar();
      view.dispatch({
        effects: EditorView.announce.of(selectionLabel(region)),
      });
    }

    function selectWholeRow(input: HTMLTextAreaElement, row: number) {
      clearCellSelection();
      clearRowSelection();
      input.select();
      selectedRow = row;
      input.closest("tr")?.classList.add("cm-table-row-selected");
      view.dispatch({ effects: EditorView.announce.of(`已选择第 ${row + 1} 行`) });
    }

    function selectTableAxis(axis: TableMoveAxis, row: number, col: number, tableStart = start) {
      if (composing || view.compositionStarted) return;
      // Focusing the editor can commit a native cell draft and recreate the widget.
      const { doc } = view.state;
      view.focus();
      const table =
        tableStart === start
          ? currentTable()
          : view.state.doc === doc
            ? parseTableAt(view.state, tableStart)
            : null;
      if (!table?.rowLineRanges[row] || col >= table.columnCount) return;
      const gridSelection: TableGridSelection =
        axis === "row"
          ? { kind: "row", row }
          : {
              kind: "cells",
              selection: {
                anchor: { row: 0, col },
                head: { row: table.rows.length - 1, col },
                wholeColumn: true,
              },
            };
      restoreTableReadingPosition(view, {
        sourceOffset: table.rowRanges[row]?.[col]?.from ?? table.rowLineRanges[row].from,
        tableStart,
        row,
        col,
        page: row > 0 ? pageAtRow(row) : pageFor(table),
        gridSelection,
        focus: {
          kind: "cell",
          from: 0,
          to: axis === "row" ? (table.rows[row]?.[col]?.length ?? 0) : 0,
          direction: "none",
        },
      });
    }

    gridHost.addEventListener("pointerdown", (event) => {
      shiftClickedCell = null;
      const target = tableCellAt(event.target);
      if (!target || !gridHost.contains(target)) return;
      const head = cellPoint(target);
      const region = selectedRegion();
      if (
        event.button === 2 &&
        (selectedRow === head.row ||
          (region &&
            region.top <= head.row &&
            head.row <= region.bottom &&
            region.left <= head.col &&
            head.col <= region.right))
      )
        return;
      const active = tableCellAt(view.root.activeElement);
      const anchor =
        cellSelection?.anchor ??
        pageAnchor ??
        (active && gridHost.contains(active) ? cellPoint(active) : undefined);
      if (
        event.button === 0 &&
        event.shiftKey &&
        !composing &&
        !view.compositionStarted &&
        anchor &&
        !samePoint(anchor, head)
      ) {
        event.preventDefault();
        shiftClickedCell = target;
        selectCells(anchor, head);
        if (!active || !gridHost.contains(active)) target.focus({ preventScroll: true });
        return;
      }
      clearRowSelection();
      clearCellSelection();
    });
    gridHost.addEventListener(
      "click",
      (event) => {
        if (!event.shiftKey || !shiftClickedCell || tableCellAt(event.target) !== shiftClickedCell)
          return;
        shiftClickedCell = null;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );

    function rowValues(row: number): string[] | null {
      const table = currentTable();
      if (!table?.rows[row]) return null;
      const cells = gridHost.querySelectorAll<HTMLTextAreaElement>(
        `.cm-table-cell[data-row="${row}"]`,
      );
      return Array.from({ length: table.columnCount }, (_, col) =>
        clipboardCellSource(table, row, col, cells[col]),
      );
    }

    function clipboardCellSource(
      table: TableData,
      row: number,
      col: number,
      input?: HTMLTextAreaElement,
    ) {
      return input && input.value !== cellBaselines.get(input)
        ? cellDraftSource(table, row, col, input.value)
        : (table.sourceRows[row]?.[col] ?? "");
    }

    function regionValues(region: TableCellRegion): string[][] | null {
      const table = currentTable();
      if (!table || region.bottom >= table.rows.length || region.right >= table.columnCount)
        return null;
      const current = tableCellAt(view.root.activeElement);
      return Array.from({ length: region.bottom - region.top + 1 }, (_, rowOffset) => {
        const row = region.top + rowOffset;
        return Array.from({ length: region.right - region.left + 1 }, (_, colOffset) => {
          const col = region.left + colOffset;
          const draft =
            current &&
            gridHost.contains(current) &&
            Number(current.dataset.row) === row &&
            Number(current.dataset.col) === col;
          return clipboardCellSource(table, row, col, draft ? current : undefined);
        });
      });
    }

    function clearRegion(region: TableCellRegion, focus: TableCellPoint) {
      if (!canEdit() || view.compositionStarted || retiredEditors.has(view)) return;
      const selection = cellSelection;
      if (!flushActiveTableEdit()) return;
      const table = currentTable();
      const changes = table && clearTableRegion(table, region, view.state.doc);
      if (!changes) return;
      const transaction = view.state.update({
        changes,
        annotations: isolateHistory.of("full"),
        userEvent: "delete.table",
      });
      if (!transaction.docChanged) return;
      setTablePendingFocus({ start, ...focus, caret: 0, cellSelection: selection });
      view.dispatch(transaction);
    }

    function syncEditability() {
      const readOnly = view.state.readOnly;
      gridHost.querySelectorAll<HTMLTextAreaElement>(".cm-table-cell").forEach((cell) => {
        cell.readOnly = readOnly;
      });
      toolbar.querySelectorAll<HTMLButtonElement>("[data-action], [data-align]").forEach((item) => {
        item.disabled = readOnly;
      });
      gridHost
        .querySelectorAll<HTMLButtonElement>(".cm-table-grip, .cm-table-insert-edge")
        .forEach((control) => {
          control.disabled = readOnly;
        });
    }

    function copyScope(scope: CopyScope, rowIndex: number, columnIndex: number) {
      const table = currentTable();
      if (!table?.rows[rowIndex] || columnIndex >= table.columnCount) return;
      const rowIndices = scope === "row" ? [rowIndex] : table.rows.map((_, row) => row);
      const columnIndices =
        scope === "column"
          ? [columnIndex]
          : Array.from({ length: table.columnCount }, (_, col) => col);
      const active = gridHost.querySelector<HTMLTextAreaElement>(
        `.cm-table-cell[data-row="${activeRow}"][data-col="${activeCol}"]`,
      );
      const rows = rowIndices.map((row) =>
        columnIndices.map((col) =>
          clipboardCellSource(
            table,
            row,
            col,
            row === activeRow && col === activeCol ? (active ?? undefined) : undefined,
          ),
        ),
      );
      return writeTableClipboard(
        rows,
        rowIndices[0] === 0,
        tableLinkReferences(view.state.doc),
        columnIndices.map((col) => table.alignments[col] ?? "none"),
        scope === "table" ? undefined : scope,
        view.state.facet(clipboardDocument),
      );
    }

    function prepareSourceCopy(input: HTMLTextAreaElement) {
      if (composing || view.compositionStarted || retiredEditors.has(view)) return null;
      const document = view.state.doc;
      const table = currentTable();
      const { row, col } = cellPoint(input);
      if (!table?.rows[row] || cellBaselines.get(input) !== (table.rows[row]?.[col] ?? ""))
        return null;
      const region =
        selectedRegion() ??
        (selectedRow === row
          ? { top: row, bottom: row, left: 0, right: table.columnCount - 1 }
          : null);
      const native = captureCellSelection(input);
      const hasSelection = input === view.root.activeElement && native.start < native.end;
      const cellText = hasSelection ? native.draft.slice(native.start, native.end) : native.draft;
      const active = tableCellAt(view.root.activeElement);
      const dirty =
        active && gridHost.contains(active) && active.value !== cellBaselines.get(active)
          ? active
          : null;
      if (dirty && cellDocuments.get(dirty) !== document) return null;
      const draft = dirty
        ? { ...cellPoint(dirty), value: captureCellSelection(dirty).draft }
        : null;
      const change = draft && editedCellChange(table, draft.row, draft.col, draft.value);
      if (draft && !change) return null;

      const owner = view.dom.ownerDocument;
      const copyCellSource = (row: number, col: number) =>
        draft?.row === row && draft.col === col
          ? cellDraftSource(table, row, col, draft.value)
          : (table.sourceRows[row]?.[col] ?? "");
      const projectColumns = ({ left, right }: Pick<TableCellRegion, "left" | "right">) =>
        Array.from({ length: right - left + 1 }, (_, offset) => left + offset);

      function guarded(format: "Markdown" | "HTML 代码", copy: () => string) {
        return () => {
          if (composing || view.compositionStarted || retiredEditors.has(view)) return false;
          // Menu focus can commit the captured draft and replace the old textarea.
          if (
            document !== view.state.doc &&
            (!change ||
              !document
                .replace(change.from, change.to, view.state.toText(change.insert))
                .eq(view.state.doc))
          )
            return false;
          void writePlainTextClipboard(owner, copy()).catch(() => {
            if (!retiredEditors.has(view)) {
              view.dispatch({
                effects: EditorView.announce.of(`无法复制 ${format}，请检查剪贴板权限`),
              });
            }
          });
          return true;
        };
      }
      const copyMarkdownSelection = guarded("Markdown", () => {
        if (!region) return encodeTableCellBreaks(cellText);
        const { top, bottom } = region;
        const columns = projectColumns(region);
        const rowSource = (index: number) =>
          serializeRow(columns.map((column) => copyCellSource(index, column)));
        return [
          rowSource(0),
          serializeDelimiter(columns.map((column) => table.delimiter[column] ?? "---")),
          ...Array.from({ length: bottom - Math.max(1, top) + 1 }, (_, offset) =>
            rowSource(Math.max(1, top) + offset),
          ),
        ].join("\n");
      });
      const copyMarkdownTable = guarded("Markdown", () => {
        if (!change) return document.sliceString(table.start, table.end);
        return (
          document.sliceString(table.start, change.from) +
          change.insert +
          document.sliceString(change.to, table.end)
        );
      });
      const htmlForRegion = (region: TableCellRegion) => {
        const { top, bottom } = region;
        const columns = projectColumns(region);
        const rows = Array.from({ length: bottom - top + 1 }, (_, offset) =>
          columns.map((column) => copyCellSource(top + offset, column)),
        );
        return tableClipboardPayload(
          rows,
          top === 0,
          tableLinkReferences(document),
          columns.map((column) => table.alignments[column] ?? "none"),
        ).html;
      };
      const copyHtmlSelection = guarded("HTML 代码", () => {
        if (region) return htmlForRegion(region);
        let source = copyCellSource(row, col);
        if (hasSelection) {
          const syntax = parseCellSelection(native);
          const formula =
            syntax.encoded.includes("$") &&
            tableInlineMathContains(
              syntax.encoded,
              syntax.from - cellSourcePrefix.length,
              tableLinkReferences(document),
            );
          const envelope = formula
            ? { before: "", after: "" }
            : inlineStyleEnvelope(syntax.tree, syntax.from, syntax.to, (from, to) =>
                syntax.source.slice(from, to),
              );
          source = escapeEditedCellText(envelope.before + cellText + envelope.after);
        }
        const { fragment } = renderTableInline(owner, source, tableLinkReferences(document), true);
        const container = owner.createElement("div");
        container.append(fragment);
        return container.innerHTML;
      });
      const copyHtmlTable = guarded("HTML 代码", () =>
        htmlForRegion({
          top: 0,
          bottom: table.rows.length - 1,
          left: 0,
          right: table.columnCount - 1,
        }),
      );
      return { copyMarkdownSelection, copyMarkdownTable, copyHtmlSelection, copyHtmlTable };
    }

    function copyButton(label: string, scope: CopyScope) {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", async () => {
        if (element.disabled) return;
        const copied = copyScope(scope, activeRow, activeCol);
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

    function pageFor(table: TableData): number {
      const stored = pageByTable.get(start) ?? 0;
      const pageCount = Math.max(1, Math.ceil((table.rows.length - 1) / PAGE_SIZE));
      const page = Math.min(Math.max(0, stored), pageCount - 1);
      pageByTable.set(start, page);
      return page;
    }

    function updateToolbar(table = currentTable()) {
      if (!table) return;
      const region = selectedRegion();
      selectionStatus.hidden = !region;
      selectionStatus.textContent = region ? selectionLabel(region) : "";
      const { left, right } = alignmentColumns();
      const alignment = table.alignments[left];
      const uniform = table.alignments.slice(left, right + 1).every((value) => value === alignment);
      for (const element of alignmentGroup.querySelectorAll<HTMLButtonElement>("button")) {
        const selected = uniform && element.dataset.align === alignment;
        element.classList.toggle("active", selected);
        element.setAttribute("aria-pressed", String(selected));
      }
    }

    function editedCellChange(
      table: TableData,
      row: number,
      col: number,
      next: string,
    ): TableCellChange | null {
      const range = table.rowRanges[row]?.[col];
      const target = range ?? table.rowLineRanges[row];
      if (!target) return null;
      const escaped = cellDraftSource(table, row, col, next);
      const insert = range
        ? escaped
        : serializeRow(
            Array.from({ length: table.columnCount }, (_, index) =>
              index === col ? escaped : (table.sourceRows[row]?.[index] ?? ""),
            ),
          );
      return { ...target, insert };
    }

    function commitCell(
      input: HTMLTextAreaElement,
      nextFocus: Omit<PendingFocus, "start"> | null,
    ): CellCommit {
      if (retiredEditors.has(view)) return "clean";
      if (composing) return "blocked";
      const baseline = cellBaselines.get(input);
      if (baseline === input.value) return "clean";
      if (view.state.readOnly || (!root.isConnected && cellDocuments.get(input) !== view.state.doc))
        return "blocked";
      const table = currentTable();
      if (!table) return "blocked";
      const row = Number(input.dataset.row);
      const col = Number(input.dataset.col);
      if (!Number.isInteger(row) || !Number.isInteger(col)) return "blocked";
      const current = table.rows[row]?.[col] ?? "";
      const next = input.value;
      // Never overwrite a concurrently replaced cell from an out-of-date widget.
      if (next !== current && current !== baseline) return "blocked";
      if (next !== current) {
        const changes = editedCellChange(table, row, col, next);
        if (!changes) return "blocked";
        if (changes.insert === view.state.sliceDoc(changes.from, changes.to)) {
          // Typing equivalent markup (for example a literal <br> for an existing
          // line break) needs no transaction or replacement widget.
          const { selectionStart, selectionEnd, selectionDirection } = input;
          input.value = current;
          input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
          cellBaselines.set(input, current);
          cellDocuments.set(input, view.state.doc);
          return "clean";
        }
        const priorFocus = tableEditorState.pendingFocus;
        if (nextFocus) setTablePendingFocus({ start, cellSelection, pageAnchor, ...nextFocus });
        try {
          view.dispatch({ changes });
        } catch {
          tableEditorState.pendingFocus = priorFocus;
          return "blocked";
        }
      }
      cellBaselines.set(input, next);
      cellDocuments.set(input, view.state.doc);
      return next === current ? "clean" : "changed";
    }

    function commitActiveInput() {
      const input = currentCellInput();
      return !input || commitCell(input, null) !== "blocked";
    }

    function currentCellInput() {
      return gridHost.querySelector<HTMLTextAreaElement>(
        `.cm-table-cell[data-row="${activeRow}"][data-col="${activeCol}"]`,
      );
    }

    function prepareTableBlock() {
      if (
        composing ||
        view.compositionStarted ||
        retiredEditors.has(view) ||
        !view.contentDOM.contains(root) ||
        view.posAtDOM(root) !== start
      )
        return null;
      const document = view.state.doc;
      const table = currentTable();
      if (!table) return null;
      const input = currentCellInput();
      const value = input?.value;
      const dirty = input && value !== cellBaselines.get(input);
      if (dirty && cellDocuments.get(input) !== document) return null;
      const point = input && cellPoint(input);
      const change = dirty && point && editedCellChange(table, point.row, point.col, input.value);
      if (dirty && !change) return null;

      return (operation: "select" | "delete") => {
        if (
          composing ||
          view.compositionStarted ||
          retiredEditors.has(view) ||
          !view.dom.isConnected ||
          (operation === "delete" && view.state.readOnly)
        )
          return;
        const focused = tableCellAt(view.root.activeElement);
        if (
          focused &&
          (cellToolbarProviders.get(focused)?.view !== view ||
            focused.closest<HTMLElement>(".cm-table-widget")?.dataset.tableStart !== String(start))
        )
          return;
        if (focused && focused !== input) {
          const status = tableStatisticsProviders.get(focused)?.();
          if (status?.composing || status?.change) return;
        }

        const expected = change
          ? document.replace(change.from, change.to, view.state.toText(change.insert))
          : document;
        if (view.state.doc === document) {
          if (input?.value !== value || (dirty && commitCell(input, null) === "blocked")) return;
        } else if (!change) return;
        // A menu/palette blur may already have committed this exact cell change.
        if (!expected.eq(view.state.doc) || !currentTable()) return;
        const accepted =
          operation === "select"
            ? selectMarkdownBlocks(view, start)
            : deleteMarkdownBlocks(view, start);
        if (accepted) {
          clearRowSelection();
          clearCellSelection();
          view.focus();
        }
      };
    }

    function focusPageControl(pager: PendingFocus["pager"]) {
      if (!pager) return false;
      const control =
        footer.querySelector<HTMLButtonElement>(`[data-table-page="${pager}"]:not(:disabled)`) ??
        footer.querySelector<HTMLButtonElement>("[data-table-page]:not(:disabled)");
      control?.focus({ preventScroll: true });
      return !!control;
    }

    function moveRangeFocus(page: number, focus: Omit<PendingFocus, "start">) {
      const table = currentTable();
      if (
        !table ||
        !root.isConnected ||
        composing ||
        view.compositionStarted ||
        retiredEditors.has(view)
      )
        return false;
      const previousPage = pageFor(table);
      pageByTable.set(start, page);
      movingRangeFocus = true;
      try {
        const input = currentCellInput();
        const result = input ? commitCell(input, focus) : "clean";
        if (result === "blocked") {
          pageByTable.set(start, previousPage);
          return false;
        }
        // The previous widget may remain connected until CodeMirror renders the
        // transaction. Its replacement owns the pending page, range and focus.
        if (result === "changed") return true;
        if (signature !== view.state.sliceDoc(table.start, table.end)) {
          setTablePendingFocus({ start, ...focus });
          return true;
        }
        cellSelection = focus.cellSelection;
        pageAnchor = focus.pageAnchor;
        clearRowSelection();
        if (page !== previousPage) render();
        else {
          paintTableRegion(gridHost, selectedRegion() ?? null);
          updateToolbar();
        }
        if (!focusPageControl(focus.pager)) focusCell(root, focus.row, focus.col, focus.caret);
        return true;
      } finally {
        movingRangeFocus = false;
      }
    }

    function prepareStructureEdit(
      changes: ChangeSpec | null,
      rows: number,
      columns?: number,
      tableStart = start,
      focus?: StateEffect<unknown>,
    ) {
      if (changes === null) return null;
      const transaction = view.state.update({
        changes,
        effects: focus,
        annotations: isolateHistory.of("full"),
        userEvent: "input.table",
      });
      if (!transaction.docChanged) return null;
      const updated = parseTableAt(transaction.state, tableStart);
      if (
        !updated ||
        updated.rows.length !== rows ||
        (columns !== undefined && updated.columnCount !== columns)
      )
        return null;
      return { transaction, updated };
    }

    function applyMutation(
      action: TableMutation,
      target: TableCellPoint = { row: activeRow, col: activeCol },
      nextCol = target.col,
    ): boolean {
      const input = tableCellAt(view.root.activeElement);
      const origin =
        input && root.contains(input)
          ? {
              ...cellPoint(input),
              caret: input.selectionStart,
              selectionEnd: input.selectionEnd,
              selectionDirection: input.selectionDirection,
            }
          : undefined;
      if (!canEdit() || view.compositionStarted || retiredEditors.has(view) || !commitActiveInput())
        return false;
      const table = currentTable();
      return table ? applyTableMutation(table, action, target, nextCol, origin) : false;
    }

    function applyTableMutation(
      table: TableData,
      action: TableMutation,
      target: TableCellPoint,
      nextCol = target.col,
      origin?: CellFocus,
    ): boolean {
      const editsRow =
        action === "add-row" || action === "add-row-before" || action === "delete-row";
      const delta = action.startsWith("add-") ? 1 : -1;
      const rows = table.rows.length + (editsRow ? delta : 0);
      const columns = table.columnCount + (editsRow ? 0 : delta);
      let targetRow = target.row;
      let targetCol = nextCol;
      if (action === "add-row") targetRow = Math.min(target.row + 1, table.rows.length);
      if (action === "add-column") targetCol = Math.min(target.col + 1, table.columnCount);
      if (action === "delete-row") targetRow = Math.max(1, target.row - 1);
      if (action === "delete-column")
        targetCol = Math.max(0, Math.min(target.col, table.columnCount - 2));
      const destination = {
        row: Math.min(targetRow, rows - 1),
        col: Math.min(targetCol, columns - 1),
        caret: 0,
      };
      const edit = prepareStructureEdit(
        mutateTable(table, view.state.doc, action, editsRow ? target.row : target.col),
        rows,
        editsRow ? undefined : columns,
        table.start,
        origin && structureFocus.of({ start: table.start, before: origin, after: destination }),
      );
      if (!edit) return false;
      activeRow = Math.min(destination.row, edit.updated.rows.length - 1);
      activeCol = Math.min(destination.col, edit.updated.columnCount - 1);
      setTablePendingFocus({ start: table.start, row: activeRow, col: activeCol, caret: 0 });
      pageByTable.set(
        table.start,
        activeRow === 0 && !editsRow ? pageFor(table) : pageAtRow(activeRow),
      );
      view.dispatch(edit.transaction);
      return true;
    }

    function insertTableParagraph(side: "before" | "after") {
      if (!canEdit() || view.compositionStarted || retiredEditors.has(view)) return;
      if (!flushActiveTableEdit(view, false)) return;
      const table = currentTable();
      if (!table) return;
      const { anchor, changes } = planTableParagraph(table, view.state.doc, side);
      if (!changes) {
        jumpEditorToPosition(view, anchor, false);
        return;
      }
      if (side === "before") pageByTable.set(start + changes.insert.length, pageFor(table));
      view.dispatch({
        changes,
        selection: { anchor },
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
        userEvent: "input.table-paragraph",
      });
      view.focus();
    }

    function applyMove(
      axis: TableMoveAxis,
      from: number,
      to: number,
      row: number,
      col: number,
      prepared?: TableData,
    ) {
      if (!canEdit() || view.compositionStarted || retiredEditors.has(view)) return;
      const table = prepared ?? currentTable();
      if (!table) return;
      const { doc } = view.state;
      const pending = moveTableItem(table, doc, axis, from, to);
      if (!pending) return;

      const cell = tableCellAt(view.root.activeElement);
      const keepSelection =
        cell &&
        gridHost.contains(cell) &&
        Number(cell.dataset.row) === row &&
        Number(cell.dataset.col) === col;
      const caret = keepSelection ? cell.selectionStart : 0;
      const selectionEnd = keepSelection ? cell.selectionEnd : caret;
      const selectionDirection = keepSelection ? cell.selectionDirection : undefined;
      if (!flushActiveTableEdit(view)) return;

      const latest = table.start === start ? currentTable() : null;
      const changes =
        view.state.doc === doc
          ? pending
          : latest && moveTableItem(latest, view.state.doc, axis, from, to);
      if (!changes) return;
      const transaction = view.state.update({
        changes,
        annotations: isolateHistory.of("full"),
        userEvent: "input.table",
      });
      if (!transaction.docChanged) return;
      const targetRow = axis === "row" ? to : row;
      const targetCol = axis === "column" ? to : col;
      pageByTable.set(table.start, targetRow > 0 ? pageAtRow(targetRow) : pageFor(table));
      setTablePendingFocus({
        start: table.start,
        row: targetRow,
        col: targetCol,
        caret,
        selectionEnd,
        selectionDirection,
        rowSelected: selectedRow === row,
      });
      view.dispatch(transaction);
    }

    function applyAlignment(alignment: TableAlignment) {
      if (!canEdit() || view.compositionStarted || retiredEditors.has(view) || !root.isConnected)
        return;
      const { left, right } = alignmentColumns();
      const row = activeRow;
      const col = activeCol;
      const input = gridHost.querySelector<HTMLTextAreaElement>(
        `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
      );
      const selection = input && captureCellSelection(input);
      const range = selection && selectionInCommittedCell(selection, selection.draft.trim());
      const active = view.root.activeElement;
      const focus: PendingFocus = {
        start,
        row,
        col,
        caret: range?.start ?? 0,
        selectionEnd: range?.end,
        selectionDirection: range?.direction,
        cellSelection,
        rowSelected: selectedRow === row,
        sourceElement: active && root.contains(active) ? active : undefined,
        preventScroll: true,
      };
      if (input && commitCell(input, focus) === "blocked") return;
      const table = currentTable();
      if (!table || right >= table.delimiterRanges.length) return;
      const insert = alignmentMarker(alignment);
      const changes = table.delimiterRanges
        .slice(left, right + 1)
        .flatMap((range, index) =>
          table.alignments[left + index] === alignment ? [] : [{ ...range, insert }],
        );
      if (!changes.length) return;
      setTablePendingFocus(focus);
      view.dispatch({
        changes,
        annotations: isolateHistory.of("full"),
        userEvent: "input.table",
      });
    }

    function tidySourceAt(input: HTMLTextAreaElement, row: number, col: number) {
      if (
        !canEdit() ||
        !view.state.facet(EditorView.editable) ||
        view.compositionStarted ||
        retiredEditors.has(view)
      )
        return;
      const saved = captureCellSelection(input);
      const focus: Omit<PendingFocus, "start"> = {
        row,
        col,
        caret: saved.start,
        selectionEnd: saved.end,
        selectionDirection: saved.direction,
        cellSelection,
        pageAnchor,
        rowSelected: selectedRow === row,
        sourceElement: input,
        preventScroll: true,
      };
      if (commitCell(input, focus) === "blocked") return;
      const table = currentTable();
      if (!table?.rows[row] || col >= table.columnCount || !canEdit()) return;
      const { state } = view;
      const changes = tidyTableSource(state, start);
      if (!changes) return;
      const range = selectionInCommittedCell(saved, table.rows[row]![col] ?? "");
      const transaction = state.update({
        changes,
        annotations: isolateHistory.of("full"),
        userEvent: "input.table",
      });
      if (view.state !== state || !transaction.newDoc.eq(state.changes(changes).apply(state.doc)))
        return;
      setTablePendingFocus({
        ...focus,
        start,
        caret: range.start,
        selectionEnd: range.end,
        selectionDirection: range.direction,
      });
      view.dispatch(transaction);
    }

    function resizeAt(
      row: number,
      col: number,
      saved?: ReturnType<typeof captureCellSelection>,
    ): boolean {
      const active = tableCellAt(view.root.activeElement);
      const point = active && cellPoint(active);
      const input =
        active && root.contains(active) && point && point.row === row && point.col === col
          ? active
          : null;
      const nativeSelection = saved ?? (input && captureCellSelection(input));
      if (!canEdit() || view.compositionStarted || !commitActiveInput()) return false;
      const table = currentTable();
      if (!table?.rows[row] || col >= table.columnCount) return false;
      const bodyRows = table.rows.length - 1;
      let restoreDocument = view.state.doc;
      const range =
        nativeSelection && selectionInCommittedCell(nativeSelection, table.rows[row]![col] ?? "");
      let focus: CellFocus = {
        row,
        col,
        caret: range?.start ?? 0,
        selectionEnd: range?.end,
        selectionDirection: range?.direction,
      };
      return openTableInsertDialog(
        view,
        (width, height) => {
          if (!canEdit()) return false;
          if (width === table.columnCount && height === bodyRows) return true;
          const boundary = { row: Math.min(row, height), col: Math.min(col, width - 1), caret: 0 };
          const cellRemoved = row !== boundary.row || col !== boundary.col;
          const edit = prepareStructureEdit(
            resizeTable(table, view.state.doc, width, height),
            height + 1,
            width,
            start,
            cellRemoved && range
              ? structureFocus.of({ start, before: focus, after: boundary })
              : undefined,
          );
          if (!edit) return false;
          if (cellRemoved) focus = boundary;
          pageByTable.set(start, pageAtRow(focus.row));
          setTablePendingFocus({ start, ...focus });
          view.dispatch(edit.transaction);
          restoreDocument = view.state.doc;
          return true;
        },
        {
          columns: table.columnCount,
          rows: bodyRows,
          removesContent: (width, height) =>
            table.rows.some((cells, index) =>
              cells.slice(index > height ? 0 : width).some((value) => value.trim()),
            ),
          restoreFocus: () => {
            if (view.state.doc !== restoreDocument || retiredEditors.has(view)) return false;
            const widget = view.contentDOM.querySelector<HTMLElement>(
              `.cm-table-widget[data-table-start="${start}"]`,
            );
            if (!widget) return false;
            const target = focusCell(
              widget,
              focus.row,
              focus.col,
              focus.caret,
              focus.selectionEnd,
              focus.selectionDirection,
            );
            return target === view.root.activeElement;
          },
        },
      );
    }

    function prepareCellStyleSelection(input: HTMLTextAreaElement, table: TableData) {
      const { doc, selection } = view.state;
      const { row, col } = cellPoint(input);
      const available = () =>
        !composing &&
        !view.compositionStarted &&
        !retiredEditors.has(view) &&
        selectedRow === null &&
        !selectedRegion() &&
        view.dom.isConnected;
      if (!available() || cellDocuments.get(input) !== doc) return null;
      const captured = captureCellSelection(input);
      const scope = styleScopeInCell(captured, doc);
      if (!scope) return null;
      const changedCell =
        captured.draft !== table.rows[row]?.[col] &&
        editedCellChange(table, row, col, captured.draft);
      const page = pageFor(table);
      return () => {
        if (!available()) return;
        const current = view.state;
        const sameDocument = current.doc === doc;
        if (sameDocument ? !selection.eq(current.selection) : !changedCell) return;
        if (
          !sameDocument &&
          changedCell &&
          !doc
            .replace(changedCell.from, changedCell.to, current.toText(changedCell.insert))
            .eq(current.doc)
        )
          return;
        const updated = currentTable();
        if (!updated) return;
        const value = sameDocument ? captured.draft : updated.rows[row]?.[col];
        if (value !== captured.draft && value !== captured.draft.trim()) return;
        const expectedSignature = current.doc.sliceString(updated.start, updated.end);
        const range = selectionInCommittedCell(
          { ...captured, start: scope.from, end: scope.to },
          value,
        );
        const apply = () => {
          if (
            !available() ||
            view.state.doc !== current.doc ||
            !view.state.selection.eq(current.selection) ||
            pageByTable.get(start) !== page
          )
            return true;
          const target = view.contentDOM.querySelector<HTMLTextAreaElement>(
            `.cm-table-widget[data-table-start="${start}"] .cm-table-cell[data-row="${row}"][data-col="${col}"]`,
          );
          const active = view.root.activeElement;
          if (
            active &&
            active !== view.dom.ownerDocument.body &&
            active !== view.contentDOM &&
            active !== target
          )
            return true;
          if (
            !target ||
            target.value !== value ||
            cellToolbarProviders.get(target)?.signature !== expectedSignature
          )
            return false;
          if (
            target === input &&
            sameDocument &&
            (target.selectionStart !== captured.start || target.selectionEnd !== captured.end)
          )
            return true;
          if (target !== input) {
            const status = tableStatisticsProviders.get(target)?.();
            if (status?.composing || Array.isArray(status?.selection)) return true;
          }
          target.focus({ preventScroll: true });
          if (view.root.activeElement === target && target.isConnected) {
            target.setSelectionRange(range.start, range.end, range.direction);
          }
          return true;
        };
        if (!apply()) {
          const window = view.dom.ownerDocument.defaultView;
          window?.requestAnimationFrame(() => {
            if (!apply()) window.requestAnimationFrame(apply);
          });
        }
      };
    }

    function applyCellSourceEdit(
      table: TableData,
      input: HTMLTextAreaElement,
      source: string,
      caret: number,
      userEvent: string,
      focusOrigin: Element = input,
    ) {
      const { row, col } = cellPoint(input);
      const { state } = view;
      const changes = pasteTableCells(table, state.doc, row, col, [[source]]);
      if (!changes) return false;
      const transaction = state.update({
        changes,
        annotations: isolateHistory.of("full"),
        userEvent,
      });
      if (view.state !== state || !transaction.newDoc.eq(state.changes(changes).apply(state.doc)))
        return false;
      clearRowSelection();
      clearCellSelection();
      pasteStatus.textContent = "";
      if (!transaction.docChanged) return true;
      setTablePendingFocus({
        start,
        row,
        col,
        caret,
        sourceElement: focusOrigin,
        preventScroll: true,
      });
      view.dispatch(transaction);
      return true;
    }

    function prepareCellStyleDeletion(input: HTMLTextAreaElement, table: TableData) {
      const { state } = view;
      if (
        composing ||
        view.compositionStarted ||
        retiredEditors.has(view) ||
        selectedRow !== null ||
        selectedRegion() ||
        cellDocuments.get(input) !== state.doc ||
        !view.contentDOM.contains(root) ||
        view.posAtDOM(root) !== start
      )
        return null;
      const captured = captureCellSelection(input);
      const scope = styleScopeInCell(captured, state.doc, true);
      if (!scope) return null;
      const { row, col } = cellPoint(input);
      const dirty = captured.draft !== cellBaselines.get(input);
      const change = dirty && editedCellChange(table, row, col, captured.draft);
      if (dirty && !change) return null;
      const draftChange = state.changes(change || []);
      const expected = draftChange.apply(state.doc);
      return () => {
        const sameDocument = view.state.doc === state.doc;
        if (
          !canEdit() ||
          view.compositionStarted ||
          retiredEditors.has(view) ||
          !view.dom.isConnected ||
          !view.state.selection.eq(
            sameDocument ? state.selection : state.selection.map(draftChange),
          ) ||
          selectedRow !== null ||
          selectedRegion()
        )
          return;
        const active = view.root.activeElement;
        const focused = tableCellAt(active);
        const activeRoot = focused?.closest(".cm-table-widget");
        if (
          active !== view.contentDOM &&
          active !== view.dom.ownerDocument.body &&
          (!focused ||
            !activeRoot ||
            !view.contentDOM.contains(focused) ||
            view.posAtDOM(activeRoot) !== start ||
            focused.readOnly ||
            focused.dataset.row !== String(row) ||
            focused.dataset.col !== String(col))
        )
          return;
        if (sameDocument) {
          if (
            input.value !== captured.draft ||
            input.selectionStart !== captured.start ||
            input.selectionEnd !== captured.end ||
            (dirty && commitCell(input, null) === "blocked")
          )
            return;
        } else if (!change) return;
        // A menu can blur and commit the original draft before its command runs.
        if (!expected.eq(view.state.doc)) return;
        const updated = currentTable();
        if (!updated) return;
        const raw = updated.sourceRows[row]?.[col];
        const value = updated.rows[row]?.[col];
        if (
          raw === undefined ||
          (value !== captured.draft && value !== captured.draft.trim()) ||
          (focused && focused !== input && focused.value !== value)
        )
          return;
        const range = selectionInCommittedCell(
          { ...captured, start: scope.from, end: scope.to },
          value,
        );
        const { from, to } = tableCellSourceRange(raw, { from: range.start, to: range.end });
        if (to > from)
          applyCellSourceEdit(
            updated,
            focused ?? input,
            raw.slice(0, from) + raw.slice(to),
            range.start,
            "delete.style",
            active instanceof Element ? active : input,
          );
      };
    }

    function contextActions(input: HTMLTextAreaElement, row: number, col: number) {
      const table = currentTable();
      if (!table?.rows[row] || col >= table.columnCount) return [];

      // Blurring an edited cell may rebuild its widget before the user selects a menu item.
      // An immutable document match permits that edit, but declines a stale or shifted range.
      const openedDocument = view.state.doc;
      const resizeSelection =
        view.root.activeElement === input ? captureCellSelection(input) : undefined;
      const current = () =>
        !retiredEditors.has(view) &&
        (openedDocument === view.state.doc || cellDocuments.get(input) === view.state.doc);
      const mutate = (
        id: TableMutation,
        label: string,
        unavailable = false,
        shortcut?: string,
      ): TableContextAction => ({
        id,
        label,
        shortcut,
        disabled: unavailable || !canEdit(),
        run: () => {
          if (!unavailable && current()) applyMutation(id, { row, col });
        },
      });
      const copy = (scope: CopyScope, label: string): TableContextAction => ({
        id: "copy-" + scope,
        label,
        run: () => {
          if (!current()) return;
          void copyScope(scope, row, col)?.catch(() => {
            view.dispatch({ effects: EditorView.announce.of("无法复制表格，请检查剪贴板权限") });
          });
        },
      });
      const region = selectedRegion();
      const selection = cellSelection;
      const selectStyle = prepareCellStyleSelection(input, table);
      const deleteStyle = prepareCellStyleDeletion(input, table);
      const block = prepareTableBlock();
      const sourceCopy = prepareSourceCopy(input);
      const copyOrigin = sourceCopy && prepareTableReadingPosition(view, input);
      const copyFromMenu = (copy: () => boolean) => () => {
        if (!copy()) return;
        const origin = copyOrigin?.();
        if (!origin) return;
        const { doc, selection } = view.state;
        const owner = view.dom.ownerDocument;
        const window = owner.defaultView;
        const restore = () => {
          const active = view.root.activeElement;
          if (view.state.doc !== doc || !view.state.selection.eq(selection)) return;
          if (!active || active === owner.body || active === view.contentDOM) {
            restoreTableReadingPosition(view, origin);
          }
        };
        // The menu can be chosen before the blur commit's replacement textarea is drawn.
        window?.requestAnimationFrame(() => {
          if (view.root.activeElement === input) window.requestAnimationFrame(restore);
          else restore();
        });
      };
      const regionActions: TableContextAction[] = region
        ? [
            {
              id: "copy-region",
              label: "复制所选单元格",
              run: () => {
                if (!current() || selection !== cellSelection) return;
                const values = regionValues(region);
                if (!values) return;
                void writeTableClipboard(
                  values,
                  region.top === 0,
                  tableLinkReferences(view.state.doc),
                  currentTable()?.alignments.slice(region.left, region.right + 1),
                  selection?.wholeColumn ? "column" : undefined,
                ).catch(() => {
                  view.dispatch({ effects: EditorView.announce.of("无法复制，请检查剪贴板权限") });
                });
              },
            },
            {
              id: "clear-region",
              label: "清空所选单元格",
              disabled: !canEdit(),
              run: () => {
                if (current() && selection === cellSelection) clearRegion(region, { row, col });
              },
            },
          ]
        : [];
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
        disabled: unavailable || !canEdit(),
        run: () => {
          if (unavailable || !current()) return;
          const index = axis === "row" ? row : col;
          applyMove(axis, index, index + offset, row, col);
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
        disabled: !canEdit(),
        run: () => {
          if (current()) insertTableParagraph(side);
        },
      });
      return [
        {
          id: "select-current-row",
          label: "选择当前行",
          shortcut: "Ctrl+L",
          run: () => {
            if (current()) selectTableAxis("row", row, col);
          },
        },
        {
          id: "select-current-column",
          label: "选择当前列",
          run: () => {
            if (current()) selectTableAxis("column", row, col);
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
          disabled: !block || !canEdit(),
          run: () => block?.("delete"),
        },
        ...(selectStyle
          ? [{ id: "select-style-scope", label: "选择样式范围", run: selectStyle }]
          : []),
        ...(deleteStyle
          ? [
              {
                id: "delete-style-scope",
                label: "删除样式范围",
                shortcut: structuralShortcutLabels.deleteStyleScope,
                disabled: !canEdit(),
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
                run: copyFromMenu(sourceCopy.copyMarkdownSelection),
              },
              {
                id: "copy-table-markdown",
                label: "复制整张表格为 Markdown",
                run: copyFromMenu(sourceCopy.copyMarkdownTable),
              },
              {
                id: "copy-html-code",
                label: "复制为 HTML 代码",
                run: copyFromMenu(sourceCopy.copyHtmlSelection),
              },
              {
                id: "copy-table-html-code",
                label: "复制整张表格为 HTML 代码",
                run: copyFromMenu(sourceCopy.copyHtmlTable),
              },
            ]
          : []),
        ...regionActions,
        {
          id: "tidy-table-source",
          label: "整理表格源码",
          disabled: !canEdit(),
          run: () => {
            if (current()) tidySourceAt(input, row, col);
          },
        },
        paragraph("before", "在表格前插入段落"),
        paragraph("after", "在表格后插入段落", "Ctrl+Shift+Enter"),
        mutate("add-row-before", "在上方插入行", row === 0),
        mutate("add-row", "在下方插入行", false, "Ctrl+Enter"),
        mutate("delete-row", "删除当前行", row === 0, structuralShortcutLabels.deleteLine),
        mutate("add-column-before", "在左侧插入列"),
        mutate("add-column", "在右侧插入列"),
        mutate("delete-column", "删除当前列", table.columnCount === 1),
        move("move-row-up", "上移当前行", "row", -1, row <= 1, "Alt+↑"),
        move(
          "move-row-down",
          "下移当前行",
          "row",
          1,
          row === 0 || row >= table.rows.length - 1,
          "Alt+↓",
        ),
        move("move-column-left", "左移当前列", "column", -1, col <= 0),
        move("move-column-right", "右移当前列", "column", 1, col >= table.columnCount - 1),
        {
          id: "resize",
          label: "调整表格尺寸",
          shortcut: getEditorFormatShortcut(
            "table",
            view.state.facet(editorFormatShortcutOverrides),
          ),
          disabled: !canEdit(),
          run: () => {
            if (current()) resizeAt(row, col, resizeSelection);
          },
        },
        copy("row", "复制当前行"),
        copy("column", "复制当前列"),
        copy("table", "复制整张表格"),
      ];
    }

    function buildInput(rowIndex: number, colIndex: number, alignment: TableAlignment) {
      const table = currentTable();
      const input = document.createElement("textarea");
      input.className = "cm-table-cell";
      input.value = table?.rows[rowIndex]?.[colIndex] ?? "";
      cellBaselines.set(input, input.value);
      cellDocuments.set(input, view.state.doc);
      input.rows = 1;
      input.wrap = "soft";
      input.readOnly = view.state.readOnly;
      input.dataset.row = String(rowIndex);
      input.dataset.col = String(colIndex);
      input.spellcheck = false;
      input.style.textAlign = alignment === "none" ? "left" : alignment;
      input.setAttribute("aria-label", `第 ${rowIndex + 1} 行第 ${colIndex + 1} 列`);
      cellActionProviders.set(input, () => contextActions(input, rowIndex, colIndex));
      tableStatisticsProviders.set(input, () => {
        if (composing) return { composing: true, change: null, selection: null };
        const current = currentTable();
        const next = input.value;
        const currentValue = current?.rows[rowIndex]?.[colIndex] ?? "";
        // A replaced widget may still contain a native draft from an earlier document.
        const baseline = cellBaselines.get(input);
        if (!current || baseline !== currentValue) {
          return { composing: false, change: null, selection: null };
        }
        const change =
          next !== currentValue ? editedCellChange(current, rowIndex, colIndex, next) : null;
        const region = selectedRegion();
        const selection = region
          ? regionValues(region)
          : selectedRow !== null
            ? [rowValues(selectedRow) ?? []]
            : input.value.slice(input.selectionStart, input.selectionEnd) || null;
        return { composing: false, change, selection };
      });

      let focusTimer: number | null = null;
      let plainPasteUntil = 0;
      const clearTimer = () => {
        if (focusTimer !== null) {
          window.clearTimeout(focusTimer);
          focusTimer = null;
        }
      };

      function commitPending(nextFocus: Omit<PendingFocus, "start"> | null): CellCommit {
        const result = commitCell(input, nextFocus);
        if (result === "blocked") {
          blockedFlushes.set(flushInput, view);
        } else {
          blockedFlushes.delete(flushInput);
          clearTimer();
        }
        return result;
      }

      function rememberTabCell(cell: TableReadingPosition | null | undefined, blurred = false) {
        if (cell) {
          // The commit can map the body selection when the cell changed length.
          const { doc, selection } = view.state;
          tableEditorState.lastTabCell = {
            doc,
            selection,
            cell,
            blurredInput: blurred ? new WeakRef(input) : undefined,
          };
        }
      }

      function flushInput(restoreFocus = true) {
        const origin =
          view.root.activeElement === input ? prepareTableReadingPosition(view, input, true) : null;
        const focus =
          restoreFocus && view.root.activeElement === input
            ? {
                row: rowIndex,
                col: colIndex,
                caret: input.selectionStart,
                selectionEnd: input.selectionEnd,
                selectionDirection: input.selectionDirection,
                rowSelected: selectedRow === rowIndex,
              }
            : null;
        const complete = commitPending(focus) !== "blocked";
        if (complete) rememberTabCell(origin?.());
        if (complete && !root.isConnected && activeFlush?.flush === flushInput) activeFlush = null;
        return complete;
      }

      function openCellSearch(replace: boolean) {
        const selection = captureCellSelection(input);
        const useSelection =
          selection.start < selection.end && selectedRow === null && !selectedRegion();
        if (!flushActiveTableEdit(view, false)) return;
        const table = currentTable();
        const cell = table?.rowRanges[rowIndex]?.[colIndex];
        const value = table?.rows[rowIndex]?.[colIndex];
        if (
          !useSelection ||
          !cell ||
          value === undefined ||
          (value !== selection.draft && value !== selection.draft.trim())
        ) {
          openDocumentSearch(view, replace, null);
          return;
        }
        const { start: from, end: to } = selectionInCommittedCell(selection, value);
        const range =
          from < to
            ? tableCellSourceRange(view.state.sliceDoc(cell.from, cell.to), { from, to })
            : null;
        openDocumentSearch(
          view,
          replace,
          range && {
            from: cell.from + range.from,
            to: cell.from + range.to,
          },
        );
      }

      function format(action: InlineTextCommand) {
        if (!canEdit() || input.readOnly || !input.isConnected) return false;
        const backward = input.selectionDirection === "backward";
        const anchor = backward ? input.selectionEnd : input.selectionStart;
        const head = backward ? input.selectionStart : input.selectionEnd;
        const result = editInlineText(input.value, anchor, head, action);
        input.focus();
        if (!input.isConnected || !canEdit()) return false;
        input.value = result.value;
        const direction = result.backward ? "backward" : "forward";
        input.setSelectionRange(result.from, result.to, direction);
        return (
          commitPending({
            row: rowIndex,
            col: colIndex,
            caret: result.from,
            selectionEnd: result.to,
            selectionDirection: direction,
          }) !== "blocked"
        );
      }

      function editableCellOrigin(afterBlur: boolean): boolean {
        return (
          canEdit() &&
          !input.readOnly &&
          !view.compositionStarted &&
          !retiredEditors.has(view) &&
          (afterBlur
            ? cellDocuments.get(input) === view.state.doc
            : input.isConnected && view.root.activeElement === input)
        );
      }

      function readLinkSelection() {
        if (
          !input.isConnected ||
          view.root.activeElement !== input ||
          view.state.doc !== cellDocuments.get(input) ||
          view.compositionStarted ||
          composing ||
          retiredEditors.has(view) ||
          selectedRow === rowIndex ||
          selectedRegion()
        )
          return null;
        return captureCellSelection(input);
      }

      function readLink(): string | null {
        const selection = readLinkSelection();
        if (!selection) return null;
        const href = tableLinkAtSelection(
          selection.draft,
          selection,
          tableLinkReferences(view.state.doc),
        );
        return href && isAllowedTableLink(href, notePath, true) ? href : null;
      }

      function readReferenceKey(): string | null {
        const selection = readLinkSelection();
        return (
          selection &&
          tableLinkReferenceKeyAtSelection(
            selection.draft,
            selection,
            tableLinkReferences(view.state.doc),
          )
        );
      }

      function prepareLink(afterBlur = false): EditorLinkRequest | null {
        if (!editableCellOrigin(afterBlur)) return null;
        const selection = captureCellSelection(input);
        const { draft } = selection;
        // A native draft may rebuild the widget. Keep it in history before opening the picker.
        if (!flushActiveTableEdit(view, false)) return null;
        const table = currentTable();
        if (!table?.rows[rowIndex] || colIndex >= table.columnCount) return null;
        const value = table.rows[rowIndex]?.[colIndex] ?? "";
        if (value !== draft && value !== draft.trim()) return null;
        const range = selectionInCommittedCell(selection, value);
        const findCell = () =>
          view.contentDOM.querySelector<HTMLTextAreaElement>(
            `.cm-table-widget[data-table-start="${start}"] .cm-table-cell[data-row="${rowIndex}"][data-col="${colIndex}"]`,
          );
        const document = view.state.doc;
        const editorSelection = view.state.selection;
        const originalCell = findCell();
        if (originalCell && originalCell.value !== value) return null;
        originalCell?.setSelectionRange(range.start, range.end, range.direction);
        const references = tableLinkReferences(document);
        const edit = prepareTableLinkEdit(value, range, notePath, references);
        if (!edit) return null;
        let restoredDocument = document;
        let restoredRange = range;
        let restoredValue = value;
        let applied = false;

        const currentDocument = (expected: Text) =>
          view.state.doc === expected &&
          !view.compositionStarted &&
          !retiredEditors.has(view) &&
          view.dom.isConnected &&
          canEdit();
        const currentCell = (expectedDocument: Text, expectedValue: string) => {
          if (!currentDocument(expectedDocument)) return null;
          const target = findCell();
          return target &&
            !target.readOnly &&
            target.value === expectedValue &&
            !tableStatisticsProviders.get(target)?.().composing
            ? target
            : null;
        };

        return {
          text: edit.text,
          href: edit.href,
          markdown: document.toString(),
          apply(text, href) {
            const target = currentCell(document, value);
            const active = view.root.activeElement;
            if (
              !target ||
              applied ||
              (active && view.dom.contains(active) && active !== target) ||
              !view.state.selection.eq(editorSelection) ||
              (target === originalCell &&
                (target.selectionStart !== range.start ||
                  target.selectionEnd !== range.end ||
                  target.selectionDirection !== range.direction))
            )
              return false;
            const next = edit.apply(text, href);
            if (!next) return false;
            if (next.value !== value) {
              const changes = editedCellChange(table, rowIndex, colIndex, next.value);
              if (!changes) return false;
              const transaction = view.state.update({
                changes,
                annotations: isolateHistory.of("full"),
                userEvent: "input.link",
              });
              const result = parseTableAt(transaction.state, start);
              if (
                !result ||
                result.rows.length !== table.rows.length ||
                result.columnCount !== table.columnCount ||
                result.rows[rowIndex]?.[colIndex] !== next.value
              )
                return false;
              view.dispatch(transaction);
              restoredDocument = transaction.newDoc;
            }
            restoredValue = next.value;
            restoredRange = next;
            applied = true;
            return true;
          },
          restoreFocus() {
            const canRestore = (target: HTMLTextAreaElement | null) => {
              const active = view.root.activeElement;
              return !active || active === target || active === view.dom.ownerDocument.body;
            };
            const restore = () => {
              const target = currentCell(restoredDocument, restoredValue);
              if (!target || !canRestore(target)) return false;
              target.focus({ preventScroll: true });
              target.setSelectionRange(
                restoredRange.start,
                restoredRange.end,
                restoredRange.direction,
              );
              return view.root.activeElement === target;
            };
            if (!currentDocument(restoredDocument) || !canRestore(findCell())) return false;
            if (restore()) return true;
            // Confirmation rebuilds the widget. Wait for CodeMirror to render the new textarea.
            requestAnimationFrame(restore);
            return true;
          },
        };
      }

      cellFormatProviders.set(input, format);
      cellToolbarProviders.set(input, {
        view,
        signature,
        readLink,
        readReferenceKey,
        openSearch: openCellSearch,
        prepareLink,
        prepareReading(link, afterBlur) {
          if (composing || view.compositionStarted || retiredEditors.has(view)) return null;
          const document = view.state.doc;
          const current = cellDocuments.get(input) === document;
          if (afterBlur ? !current : !view.contentDOM.contains(input)) return null;
          if (!link && view.root.activeElement !== input && !afterBlur) return null;
          const table = currentTable();
          if (!table?.rows[rowIndex] || colIndex >= table.columnCount) return null;
          const page = pageFor(table);
          const href = link?.dataset.href;
          const preview = link?.closest(".cm-table-cell-preview");
          const index =
            link && preview
              ? Array.from(preview.querySelectorAll("[data-href]")).indexOf(link)
              : -1;
          if (link && (!href || index < 0)) return null;
          const selection = captureCellSelection(input);
          const gridSelection: TableGridSelection | undefined = cellSelection
            ? { kind: "cells", selection: cellSelection }
            : selectedRow === null
              ? undefined
              : { kind: "row", row: selectedRow };
          return () => {
            const latest = view.state.doc;
            if (
              retiredEditors.has(view) ||
              view.compositionStarted ||
              composing ||
              (latest !== document && !link && cellDocuments.get(input) !== latest)
            )
              return null;
            const updated = currentTable();
            if (!updated?.rows[rowIndex] || colIndex >= updated.columnCount) return null;
            if (
              link &&
              latest !== document &&
              (updated.rows.length !== table.rows.length ||
                updated.columnCount !== table.columnCount ||
                updated.sourceRows[rowIndex]?.[colIndex] !== table.sourceRows[rowIndex]?.[colIndex])
            )
              return null;
            const range = selectionInCommittedCell(
              selection,
              updated.rows[rowIndex][colIndex] ?? "",
            );
            return {
              sourceOffset:
                updated.rowRanges[rowIndex]?.[colIndex]?.from ??
                updated.rowLineRanges[rowIndex]?.from ??
                start,
              tableStart: start,
              row: rowIndex,
              col: colIndex,
              page,
              gridSelection,
              focus: href
                ? { kind: "link", href, index }
                : { kind: "cell", from: range.start, to: range.end, direction: range.direction },
            };
          };
        },
        prepareResize(afterBlur = false) {
          if (!editableCellOrigin(afterBlur) || cellDocuments.get(input) !== view.state.doc)
            return null;
          const { doc } = view.state;
          const selection = captureCellSelection(input);
          return () => view.state.doc === doc && resizeAt(rowIndex, colIndex, selection);
        },
      });
      const pasteGrid = (grid: TableClipboardGrid) => {
        if (!canEdit() || view.compositionStarted || retiredEditors.has(view)) {
          pasteStatus.textContent = "请完成当前编辑后再粘贴表格";
          return;
        }
        if (!("rows" in grid)) {
          pasteStatus.textContent = "粘贴超出表格尺寸限制，请分批粘贴";
          return;
        }
        const region = selectedRegion();
        const fill =
          region &&
          (region.top !== region.bottom || region.left !== region.right) &&
          grid.rows.length === 1 &&
          grid.rows[0]?.length === 1
            ? region
            : null;
        const selection = cellSelection;
        const row = region?.top ?? rowIndex;
        const col = region?.left ?? colIndex;
        const plan = () => {
          const table = currentTable();
          if (!table) return null;
          return fill
            ? fillTableRegion(table, view.state, fill, grid.rows[0]![0]!)
            : pasteTableCells(table, view.state.doc, row, col, grid.rows);
        };
        const { doc } = view.state;
        const changes = plan();
        if (!changes) {
          pasteStatus.textContent = "粘贴超出表格尺寸限制，请分批粘贴";
          return;
        }

        // Do not lose a draft still in the textarea, or combine it with the grid's undo step.
        if (!flushActiveTableEdit(fill ? view : undefined)) {
          pasteStatus.textContent = "请完成当前编辑后再粘贴表格";
          return;
        }
        const next = view.state.doc === doc ? changes : plan();
        if (!next) {
          pasteStatus.textContent = "表格已变化，请重新选择单元格";
          return;
        }
        pasteStatus.textContent = "";
        const { state } = view;
        const transaction = state.update({
          changes: next,
          annotations: isolateHistory.of("full"),
          userEvent: "input.paste.table",
        });
        if (transaction.docChanged) {
          if (fill) {
            if (
              view.state !== state ||
              !transaction.newDoc.eq(state.changes(next).apply(state.doc))
            )
              return;
            setTablePendingFocus({
              start,
              row: rowIndex,
              col: colIndex,
              caret: input.selectionStart,
              cellSelection: selection,
              sourceElement: input,
              preventScroll: true,
            });
          } else {
            clearCellSelection();
            if (row > 0) pageByTable.set(start, pageAtRow(row));
            setTablePendingFocus({ start, row, col, caret: grid.rows[0]![0]!.length });
          }
          view.dispatch(transaction);
        }
      };
      function pasteStructure(clip: TableStructureClipboard) {
        if (!canEdit() || view.compositionStarted || retiredEditors.has(view)) {
          pasteStatus.textContent = "请完成当前编辑后再粘贴表格";
          return;
        }
        const target = { row: rowIndex, col: colIndex };
        const replace =
          clip.axis === "row"
            ? rowIndex > 0 && selectedRow === rowIndex
            : cellSelection?.wholeColumn === true && cellSelection.anchor.col === colIndex;
        const plan = () => {
          const table = currentTable();
          return table && pasteTableStructure(table, view.state, target, clip, replace);
        };
        const { doc } = view.state;
        const first = plan();
        if (!first) {
          pasteStatus.textContent = "无法在此处粘贴复制的行列，请检查表格大小或重新复制";
          return;
        }
        if (!flushActiveTableEdit(view)) {
          pasteStatus.textContent = "请完成当前编辑后再粘贴表格";
          return;
        }
        const next = view.state.doc === doc ? first : plan();
        if (!next) {
          pasteStatus.textContent = "表格已变化，请重新选择粘贴位置";
          return;
        }
        const { state } = view;
        const transaction = state.update({
          changes: next.changes,
          annotations: isolateHistory.of("full"),
          userEvent: "input.paste.table",
        });
        if (
          view.state !== state ||
          !transaction.newDoc.eq(state.changes(next.changes).apply(state.doc))
        )
          return;
        pasteStatus.textContent = "";
        if (!transaction.docChanged) return;
        const { top, bottom, left, right } = next.region;
        const pastedRow = clip.axis === "row";
        const row = pastedRow ? top : rowIndex;
        const col = pastedRow ? Math.min(colIndex, right) : left;
        if (row > 0) pageByTable.set(start, pageAtRow(row));
        setTablePendingFocus({
          start,
          row,
          col,
          caret: 0,
          rowSelected: pastedRow,
          cellSelection: pastedRow
            ? undefined
            : {
                anchor: { row: top, col: left },
                head: { row: bottom, col: right },
                wholeColumn: true,
              },
          sourceElement: input,
          preventScroll: true,
        });
        view.dispatch(transaction);
      }
      cellPasteProviders.set(input, (data) => {
        const target = view.state.facet(clipboardDocument);
        const clip = readTableStructureClipboard(data, input.ownerDocument, target);
        if (clip) {
          if ("invalid" in clip) pasteStatus.textContent = "复制的行列内容无效，请重新复制";
          else pasteStructure(clip);
          return true;
        }
        clearRowSelection();
        const grid = readTableClipboardGrid(
          data,
          input.ownerDocument,
          cellSelection !== undefined,
          target,
        );
        if (!grid) return false;
        pasteGrid(grid);
        return true;
      });

      cellPlainPasteProviders.set(input, (text) => {
        if (
          !text ||
          input.readOnly ||
          view.root.activeElement !== input ||
          cellDocuments.get(input) !== view.state.doc
        )
          return false;
        const original = resolveTableControl();
        if (!original) return false;
        const selection = captureCellSelection(input);
        const { state: before } = view;
        const draft =
          selection.draft === cellBaselines.get(input)
            ? null
            : editedCellChange(original, rowIndex, colIndex, selection.draft);
        const expected = before.changes(draft ?? []).apply(before.doc);
        if (commitPending(null) === "blocked" || !view.state.doc.eq(expected)) return false;
        const table = currentTable();
        if (!table) return false;

        const raw = table.sourceRows[rowIndex]?.[colIndex] ?? "";
        const native = table.rows[rowIndex]?.[colIndex] ?? "";
        const editing = selectionInCommittedCell(selection, native);
        const { from, to } = tableCellSourceRange(raw, { from: editing.start, to: editing.end });
        const literal = tableCellLiteralSpans(raw).find(
          (span) => span.from <= from && to <= span.to,
        );
        const insert = literal ? text.replace(/\r\n?|\n/g, " ") : encodeInlineLiteralText(text);
        const beforeInsertion = raw.slice(0, from);
        // An unmatched preceding backslash must not consume the escape of the first pasted glyph.
        const precedingSlashes = beforeInsertion.match(/\\+$/)?.[0].length ?? 0;
        const prefix = beforeInsertion + (!literal && precedingSlashes % 2 ? "\\" : "") + insert;
        const merged = encodeTableCellBreaks(encodeTablePipes(prefix + raw.slice(to)));
        if (literal) {
          const body =
            decodeTablePipes(raw.slice(literal.from, from)) +
            insert +
            decodeTablePipes(raw.slice(to, literal.to));
          const end = literal.to + merged.length - raw.length;
          if (
            !tableCellLiteralSpans(merged).some(
              (span) => span.from === literal.from && span.to === end,
            ) ||
            decodeTablePipes(merged.slice(literal.from, end)) !== body
          ) {
            pasteStatus.textContent = "请先退出代码或公式选区，再粘贴这段文字";
            return true;
          }
        }
        return applyCellSourceEdit(
          table,
          input,
          merged,
          unescapeCellText(encodeTableCellBreaks(encodeTablePipes(prefix))).length,
          "input.paste.table",
        );
      });

      input.addEventListener("paste", (event) => {
        const plain = plainPasteUntil >= Date.now();
        plainPasteUntil = 0;
        if (plain) {
          event.preventDefault();
          if (event.clipboardData) {
            pastePlainTextAtTableCell(input, event.clipboardData.getData("text/plain"));
          }
          return;
        }
        if (!event.clipboardData) {
          clearCellSelection();
          return;
        }
        if (!pasteTableClipboardAt(input, event.clipboardData)) {
          clearCellSelection();
          return;
        }
        event.preventDefault();
      });
      function copyRegion(event: ClipboardEvent, region: TableCellRegion, axis?: TableMoveAxis) {
        event.preventDefault();
        if (!event.clipboardData || composing || view.compositionStarted) return false;
        const values = regionValues(region);
        if (!values) return false;
        const { text, html } = tableClipboardPayload(
          values,
          region.top === 0,
          tableLinkReferences(view.state.doc),
          currentTable()?.alignments.slice(region.left, region.right + 1),
          axis,
          view.state.facet(clipboardDocument),
        );
        try {
          event.clipboardData.setData("text/plain", text);
          event.clipboardData.setData("text/html", html);
          return true;
        } catch {
          return false;
        }
      }

      function prepareAxisCut(axis: TableMoveAxis) {
        if (pendingAxisCuts.has(view)) {
          pasteStatus.textContent = "正在写入剪贴板，请稍后再剪切";
          return null;
        }
        const hasOtherDraft = () =>
          [...blockedFlushes].some(([flush, owner]) => owner === view && flush !== flushInput);
        if (hasOtherDraft()) {
          pasteStatus.textContent = "请先完成其他单元格的编辑，再剪切整行或整列";
          return null;
        }
        if (view.root.activeElement !== input) return null;
        const table = resolveTableControl();
        if (!table) return null;
        const cutRow = axis === "row";
        if (cutRow ? rowIndex === 0 : table.columnCount === 1) {
          pasteStatus.textContent = cutRow ? "表头不能整行剪切" : "表格至少保留一列";
          return null;
        }
        const region = cutRow
          ? { top: rowIndex, bottom: rowIndex, left: 0, right: table.columnCount - 1 }
          : selectedRegion();
        const { doc, selection } = view.state;
        const draft = input.value;
        if (!region || (draft !== cellBaselines.get(input) && cellDocuments.get(input) !== doc))
          return null;
        const values = regionValues(region);
        if (!values) return null;
        const payload = tableClipboardPayload(
          values,
          region.top === 0,
          tableLinkReferences(doc),
          table.alignments.slice(region.left, region.right + 1),
          axis,
          view.state.facet(clipboardDocument),
        );
        if (!payload.structured) {
          pasteStatus.textContent = "当前行列无法以完整表格格式写入剪贴板，可先复制";
          return null;
        }
        const scope = cellSelection;
        return {
          payload,
          apply() {
            if (
              view.state.doc !== doc ||
              !view.state.selection.eq(selection) ||
              view.root.activeElement !== input ||
              input.value !== draft ||
              selectedAxisAt(rowIndex, colIndex) !== axis ||
              cellSelection !== scope ||
              hasOtherDraft() ||
              !resolveTableControl()
            ) {
              pasteStatus.textContent = "编辑位置已变化，请重新选择后剪切";
              return;
            }
            pasteStatus.textContent = "";
            if (
              !applyMutation(cutRow ? "delete-row" : "delete-column", {
                row: rowIndex,
                col: colIndex,
              })
            ) {
              pasteStatus.textContent = "无法剪切当前行列，请检查编辑位置";
            }
          },
        };
      }

      cellAxisCutProviders.set(input, () => {
        const axis = selectedAxisAt(rowIndex, colIndex);
        if (!axis) return false;
        const cut = prepareAxisCut(axis);
        if (!cut) return true;
        pendingAxisCuts.add(view);
        void writeStructuredTableClipboard(
          cut.payload,
          view.dom.ownerDocument.defaultView?.navigator.clipboard,
        )
          .then(cut.apply)
          .catch(() => {
            pasteStatus.textContent = "无法完成整行或整列剪切，请检查剪贴板";
          })
          .finally(() => pendingAxisCuts.delete(view));
        return true;
      });

      input.addEventListener("copy", (event) => {
        const region = selectedRegion();
        if (region) {
          copyRegion(event, region, cellSelection?.wholeColumn ? "column" : undefined);
          return;
        }
        if (
          selectedRow !== rowIndex ||
          !event.clipboardData ||
          composing ||
          view.compositionStarted
        )
          return;
        const values = rowValues(rowIndex);
        if (!values) return;
        const { text, html } = tableClipboardPayload(
          [values],
          rowIndex === 0,
          tableLinkReferences(view.state.doc),
          currentTable()?.alignments,
          "row",
          view.state.facet(clipboardDocument),
        );
        event.clipboardData.setData("text/plain", text);
        event.clipboardData.setData("text/html", html);
        event.preventDefault();
      });
      input.addEventListener("cut", (event) => {
        if (event.defaultPrevented) return;
        const axis = selectedAxisAt(rowIndex, colIndex);
        if (axis) {
          event.preventDefault();
          const cut = prepareAxisCut(axis);
          if (!cut) return;
          if (!event.clipboardData) {
            pasteStatus.textContent = "无法写入整行或整列到剪贴板";
            return;
          }
          try {
            event.clipboardData.setData("text/html", cut.payload.html);
            event.clipboardData.setData("text/plain", cut.payload.text);
          } catch {
            pasteStatus.textContent = "无法写入整行或整列到剪贴板";
            return;
          }
          cut.apply();
          return;
        }
        const region = selectedRegion();
        if (!region) return;
        event.preventDefault();
        if (canEdit() && copyRegion(event, region))
          clearRegion(region, { row: rowIndex, col: colIndex });
      });

      input.addEventListener("focus", () => {
        const previous = tableEditorState.lastTabCell;
        if (previous?.blurredInput?.deref() === input) previous.blurredInput = undefined;
        activeRow = rowIndex;
        activeCol = colIndex;
        lastFocusedCell = { row: rowIndex, col: colIndex };
        if (cellBaselines.get(input) === input.value) cellDocuments.set(input, view.state.doc);
        activeFlush = { view, flush: flushInput };
        const table = currentTable();
        if (table) updateToolbar(table);
      });

      input.addEventListener("compositionstart", () => {
        clearCellSelection();
        composing = true;
        clearTimer();
      });
      input.addEventListener("compositionend", () => {
        composing = false;
        scheduleCommit();
      });
      const original = table?.sourceRows[rowIndex]?.[colIndex] ?? "";
      let preserveSource: boolean | undefined;
      input.addEventListener("input", () => {
        // Only legacy/noncanonical spellings need tracking between keystrokes.
        // Keep these bytes across multiple edits before the debounced commit.
        preserveSource ??=
          /[\\<]/.test(original) &&
          original !== escapeEditedCellText(table?.rows[rowIndex]?.[colIndex] ?? "");
        if (preserveSource) {
          const key = `${rowIndex}:${colIndex}`;
          const prior = draftSources.get(key)?.source ?? original;
          const value = input.value;
          const source = escapeEditedCellText(value, prior, input.selectionEnd);
          draftSources.set(key, { original, value, source });
        }
        clearRowSelection();
        clearCellSelection();
        if (!composing) scheduleCommit();
      });

      const scheduleCommit = () => {
        clearTimer();
        focusTimer = window.setTimeout(() => {
          focusTimer = null;
          if (reorder.active()) {
            scheduleCommit();
            return;
          }
          flushInput();
        }, COMMIT_DELAY_MS);
      };

      input.addEventListener("blur", (blurEvent) => {
        if (movingRangeFocus) {
          if (activeFlush?.flush === flushInput) activeFlush = null;
          return;
        }
        // The note-list button receives focus before it opens the next note and unmounts the editor.
        const origin = prepareTableReadingPosition(view, input, true);
        if (activeFlush?.flush === flushInput) activeFlush = null;
        const related = blurEvent.relatedTarget;
        const paletteActive =
          related instanceof Element && Boolean(related.closest(".command-palette"));
        const alignmentActive = related instanceof Node && alignmentGroup.contains(related);
        const pagerControl =
          related instanceof HTMLButtonElement && footer.contains(related) ? related : null;
        const pager = pagerControl?.dataset.tablePage;
        const menuActive =
          paletteActive ||
          (related instanceof Element && Boolean(related.closest(".editor-context-menu")));
        if (!menuActive && !alignmentActive) clearRowSelection();
        if (
          !menuActive &&
          !alignmentActive &&
          !pagerControl &&
          (!(related instanceof Node) || !gridHost.contains(related))
        ) {
          clearCellSelection();
          lastFocusedCell = undefined;
        }
        const nextCell =
          related instanceof HTMLElement
            ? related.closest<HTMLTextAreaElement>(".cm-table-cell")
            : null;
        const focus: Omit<PendingFocus, "start"> | null =
          nextCell && nextCell !== input
            ? {
                row: Number(nextCell.dataset.row),
                col: Number(nextCell.dataset.col),
                caret: nextCell.selectionStart ?? 0,
              }
            : pagerControl && (pager === "previous" || pager === "next")
              ? {
                  row: rowIndex,
                  col: colIndex,
                  caret: input.selectionStart,
                  pager,
                  sourceElement: pagerControl,
                  pageAnchor: cellSelection ? undefined : (pageAnchor ?? cellPoint(input)),
                }
              : menuActive && (cellSelection || selectedRow === rowIndex)
                ? {
                    row: rowIndex,
                    col: colIndex,
                    caret: input.selectionStart,
                    rowSelected: selectedRow === rowIndex,
                  }
                : null;
        if (commitPending(focus) !== "blocked") rememberTabCell(origin?.(), true);
      });

      input.addEventListener("keydown", (event) => {
        if (composing || view.compositionStarted || event.isComposing || event.keyCode === 229)
          return;
        const key = event.key.toLowerCase();
        const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
        const structural = structuralEditorShortcut(event);
        if (structural && structural !== "selectStyleScope" && view.root.activeElement === input) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (structural === "selectBlock") {
            prepareTableBlock()?.("select");
            return;
          }
          if (!canEdit() || input.readOnly) return;
          const table = resolveTableControl();
          if (!table) return;
          if (structural === "deleteStyleScope") {
            prepareCellStyleDeletion(input, table)?.();
          } else if (structural === "deleteBlock") {
            prepareTableBlock()?.("delete");
          } else if (rowIndex > 0) {
            applyMutation("delete-row", { row: rowIndex, col: colIndex });
          } else {
            view.dispatch({ effects: EditorView.announce.of("表头不能删除") });
          }
          return;
        }
        const formatShortcut = matchEditorFormatShortcut(
          event,
          view.state.facet(editorFormatShortcutOverrides),
        );
        if (!formatShortcut && matchEditorFormatShortcut(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (
          mod &&
          event.shiftKey &&
          key === "c" &&
          view.root.activeElement === input &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) prepareSourceCopy(input)?.copyMarkdownSelection();
          return;
        }
        if (
          mod &&
          !event.shiftKey &&
          (key === "f" || key === "h") &&
          view.root.activeElement === input &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          openCellSearch(key === "h");
          return;
        }
        if (handleDocumentSearchShortcut(view, event)) return;
        if (
          key === "enter" &&
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          const href = readLink();
          if (!href) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            input.dispatchEvent(
              new CustomEvent(tableLinkActivateEvent, { bubbles: true, detail: href }),
            );
          }
          return;
        }
        if (
          mod &&
          !event.shiftKey &&
          (key === "home" || key === "end") &&
          view.root.activeElement === input &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (flushActiveTableEdit(view, false)) {
            jumpEditorToPosition(view, key === "home" ? 0 : view.state.doc.length, false);
          }
          return;
        }
        if (
          mod &&
          event.shiftKey &&
          key === "enter" &&
          view.root.activeElement === input &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) insertTableParagraph("after");
          return;
        }
        if (formatShortcut === "table") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) resizeAt(rowIndex, colIndex);
          return;
        }
        if (
          event.altKey &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          (key === "arrowup" || key === "arrowdown")
        ) {
          event.preventDefault();
          event.stopPropagation();
          const nextRow = rowIndex + (key === "arrowup" ? -1 : 1);
          applyMove("row", rowIndex, nextRow, rowIndex, colIndex);
          return;
        }
        if (
          event.altKey &&
          event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          ["arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)
        ) {
          const table = currentTable();
          if (!table) return;
          event.preventDefault();
          event.stopPropagation();
          const current = cellPoint(input);
          const anchor = cellSelection?.anchor ?? pageAnchor ?? current;
          const head = cellSelection?.head ?? current;
          const row = head.row + (key === "arrowdown" ? 1 : key === "arrowup" ? -1 : 0);
          const col = head.col + (key === "arrowright" ? 1 : key === "arrowleft" ? -1 : 0);
          if (row < 0 || row >= table.rows.length || col < 0 || col >= table.columnCount) return;
          const endpoint = { row, col };
          const currentPage = pageFor(table);
          const page = row === 0 ? currentPage : pageAtRow(row);
          if (page === currentPage) {
            selectCells(anchor, endpoint);
            gridHost
              .querySelector(`.cm-table-cell[data-row="${row}"][data-col="${col}"]`)
              ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            return;
          }
          const range = samePoint(anchor, endpoint) ? undefined : { anchor, head: endpoint };
          if (
            moveRangeFocus(page, {
              ...endpoint,
              caret: 0,
              cellSelection: range,
              pageAnchor: undefined,
            }) &&
            range
          ) {
            view.dispatch({
              effects: EditorView.announce.of(
                selectionLabel(tableCellRegion(range.anchor, range.head)),
              ),
            });
          }
          return;
        }
        const region = selectedRegion();
        if ((region || pageAnchor) && key === "escape") {
          event.preventDefault();
          event.stopPropagation();
          clearCellSelection();
          return;
        }
        if (
          key === "delete" &&
          !mod &&
          !event.altKey &&
          !event.shiftKey &&
          !event.defaultPrevented &&
          view.root.activeElement === input
        ) {
          if (!event.repeat) tableEditorState.suppressDeleteRepeat = false;
          const axis = selectedAxisAt(rowIndex, colIndex);
          if (axis || tableEditorState.suppressDeleteRepeat) {
            event.preventDefault();
            event.stopPropagation();
            tableEditorState.suppressDeleteRepeat = true;
            if (event.repeat || !canEdit() || !axis) return;
            const rowSelected = axis === "row";
            if (rowSelected ? rowIndex === 0 : currentTable()?.columnCount === 1) {
              view.dispatch({
                effects: EditorView.announce.of(rowSelected ? "表头不能删除" : "表格至少保留一列"),
              });
              return;
            }
            applyMutation(rowSelected ? "delete-row" : "delete-column", {
              row: rowIndex,
              col: colIndex,
            });
            return;
          }
        }
        if (
          region &&
          !mod &&
          !event.altKey &&
          !event.shiftKey &&
          (key === "delete" || key === "backspace")
        ) {
          event.preventDefault();
          clearRegion(region, { row: rowIndex, col: colIndex });
          return;
        }
        if (
          !["control", "meta", "shift", "alt", "f10", "contextmenu"].includes(key) &&
          !(mod && (key === "c" || key === "x" || (key === "v" && !event.shiftKey)))
        ) {
          clearCellSelection();
        }
        if (mod && key === "j" && !event.shiftKey) {
          event.preventDefault();
          input.scrollIntoView({ block: "center", inline: "nearest" });
          return;
        }
        if (
          !["control", "meta", "shift", "alt", "f10", "contextmenu"].includes(key) &&
          !(mod && (key === "c" || (!event.shiftKey && (key === "v" || key === "x"))))
        ) {
          clearRowSelection();
        }
        if (mod && key === "v") {
          plainPasteUntil = event.shiftKey ? Date.now() + 1000 : 0;
          return;
        }
        if (mod && key === "d") {
          event.preventDefault();
          const { selectionStart: from, selectionEnd: to } = input;
          const word = from === to ? wordAt(input.value, from) : { from, to };
          if (!word) return;
          if (!event.shiftKey) {
            if (from === to) input.setSelectionRange(word.from, word.to);
            return;
          }
          if (!canEdit() || input.readOnly) return;
          const deletion = cellWordDeletion(input.value, word);
          if (!deletion) return;
          input.setRangeText("", deletion.from, deletion.to, "start");
          commitPending({ row: rowIndex, col: colIndex, caret: deletion.from });
          return;
        }
        if (formatShortcut) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (
            formatShortcut === "link" &&
            !input.dispatchEvent(
              new CustomEvent(tableLinkPickEvent, { bubbles: true, cancelable: true }),
            )
          )
            return;
          format(formatShortcut);
          return;
        }
        if (mod && !event.shiftKey && (key === "e" || key === "l")) {
          event.preventDefault();
          if (key === "l") selectWholeRow(input, rowIndex);
          else input.select();
          return;
        }
        if (
          mod &&
          ((key === "enter" && !event.shiftKey) || (key === "backspace" && event.shiftKey))
        ) {
          event.preventDefault();
          applyMutation(key === "enter" ? "add-row" : "delete-row", {
            row: rowIndex,
            col: colIndex,
          });
          return;
        }
        if (mod && (key === "z" || key === "y")) {
          if (input.value !== (currentTable()?.rows[rowIndex]?.[colIndex] ?? "")) return;
          event.preventDefault();
          if (!canEdit()) return;
          const hadFocus = view.root.activeElement === input;
          clearTimer();
          const command = key === "y" || event.shiftKey ? redo : undo;
          command({
            state: view.state,
            dispatch(transaction) {
              const table = parseTableAt(transaction.state, start);
              if (table) {
                const recorded = transaction.effects.find((effect) =>
                  effect.is(structureFocus),
                )?.value;
                const restore =
                  recorded?.start === start &&
                  recorded.before.row === rowIndex &&
                  recorded.before.col === colIndex
                    ? recorded.after
                    : {
                        row: rowIndex,
                        col: colIndex,
                        caret: input.selectionStart,
                        selectionEnd: input.selectionEnd,
                        selectionDirection: input.selectionDirection,
                      };
                const row = Math.min(restore.row, table.rows.length - 1);
                const col = Math.min(restore.col, table.columnCount - 1);
                if (row > 0) pageByTable.set(start, pageAtRow(row));
                setTablePendingFocus({ ...restore, start, row, col });
              } else tableEditorState.pendingFocus = null;
              view.dispatch(transaction);
              if (!table && hadFocus && view.dom.isConnected && !retiredEditors.has(view))
                view.focus();
            },
          });
          return;
        }

        if (key === "enter" && !mod && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          commitPending({
            row: rowIndex,
            col: colIndex,
            caret: input.value.length,
          });
          return;
        }

        if (key !== "tab" || event.ctrlKey || event.metaKey || event.altKey) return;
        const table = currentTable();
        if (!table) return;
        const total = table.rows.length * table.columnCount;
        if (total <= 0) return;
        const current = rowIndex * table.columnCount + colIndex;
        const isLastCell = rowIndex === table.rows.length - 1 && colIndex === table.columnCount - 1;
        if (!canEdit() && ((event.shiftKey && current === 0) || (!event.shiftKey && isLastCell))) {
          return;
        }
        event.preventDefault();

        if (!event.shiftKey && isLastCell) {
          applyMutation("add-row", { row: rowIndex, col: colIndex }, 0);
          return;
        }

        const delta = event.shiftKey ? -1 : 1;
        const nextIndex = (current + delta + total) % total;
        const nextRow = Math.floor(nextIndex / table.columnCount);
        const nextCol = nextIndex % table.columnCount;
        const page = pageFor(table);
        const nextPage = nextRow === 0 ? page : pageAtRow(nextRow);
        pageByTable.set(start, nextPage);
        const result = commitPending({
          row: nextRow,
          col: nextCol,
          caret: 0,
        });
        if (result === "blocked") {
          pageByTable.set(start, page);
        } else if (result === "clean") {
          if (nextPage !== page) render();
          focusCell(root, nextRow, nextCol, 0);
        }
      });

      const rendered = renderTableInline(
        input.ownerDocument,
        table?.sourceRows[rowIndex]?.[colIndex] ?? "",
        tableLinkReferences(view.state.doc),
        false,
        notePath,
      );
      if (!rendered.formatted && rendered.fragment.textContent === input.value) return input;
      const host = document.createElement("div");
      host.className = "cm-table-cell-host";
      const preview = document.createElement("div");
      preview.className = "cm-table-cell-preview";
      preview.style.textAlign = input.style.textAlign;
      preview.append(rendered.fragment);
      function activate(link: HTMLElement) {
        if (composing || retiredEditors.has(view)) return;
        link.dispatchEvent(
          new CustomEvent(tableLinkActivateEvent, { bubbles: true, detail: link.dataset.href }),
        );
      }
      preview.addEventListener("click", (event) => {
        const link = previewTableLink(event.target);
        if (!link?.dataset.href) return;
        event.preventDefault();
        // The editor's capture handler already activates Ctrl+mousedown on a preview link.
        if (event.ctrlKey || event.metaKey) return;
        if (view.state.readOnly) activate(link);
        else input.focus();
      });
      preview.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        const link = previewTableLink(event.target);
        if (!link?.dataset.href) return;
        event.preventDefault();
        activate(link);
      });
      host.append(input, preview);
      return host;
    }

    function turnPage(page: number, direction: NonNullable<PendingFocus["pager"]>) {
      const table = currentTable();
      if (!table || page === pageFor(table)) return;
      const firstRow = page * PAGE_SIZE + 1;
      const lastRow = Math.min(firstRow + PAGE_SIZE, table.rows.length) - 1;
      if (firstRow > lastRow) return;
      const active = view.root.activeElement;
      const cell = tableCellAt(active);
      const original = cell && gridHost.contains(cell) ? cellPoint(cell) : lastFocusedCell;
      moveRangeFocus(page, {
        row: direction === "next" ? firstRow : lastRow,
        col: original?.col ?? activeCol,
        caret: 0,
        cellSelection,
        pageAnchor: cellSelection ? undefined : (pageAnchor ?? original),
        pager: active && footer.contains(active) ? direction : undefined,
        sourceElement: active ?? undefined,
      });
    }

    function render() {
      const table = currentTable();
      if (!table) return;
      pageByTable.set(start, pageFor(table));
      const page = pageByTable.get(start) ?? 0;
      const bodyStart = 1 + page * PAGE_SIZE;
      const bodyEnd = Math.min(table.rows.length, bodyStart + PAGE_SIZE);
      updateToolbar(table);

      clearRowSelection();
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
        th.append(buildEdgeControls("column", col), buildInput(0, col, alignment));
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
          td.appendChild(buildInput(row, col, table.alignments[col] ?? "none"));
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tableElement.appendChild(tbody);
      gridHost.appendChild(tableElement);
      if (selectedRow !== null)
        gridHost
          .querySelector(`[data-table-row="${selectedRow}"]`)
          ?.classList.add("cm-table-row-selected");
      paintTableRegion(gridHost, selectedRegion() ?? null);
      syncEditability();

      footer.replaceChildren();
      const bodyRows = Math.max(0, table.rows.length - 1);
      if (bodyRows > PAGE_SIZE) {
        const pageCount = Math.ceil(bodyRows / PAGE_SIZE);
        const previous = document.createElement("button");
        previous.type = "button";
        previous.dataset.tablePage = "previous";
        previous.textContent = "上一页";
        previous.disabled = page <= 0;
        previous.addEventListener("mousedown", (event) => event.preventDefault());
        previous.addEventListener("click", (event) => {
          event.preventDefault();
          if (page > 0) turnPage(page - 1, "previous");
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
          if (page < pageCount - 1) turnPage(page + 1, "next");
        });

        footer.appendChild(previous);
        footer.appendChild(label);
        footer.appendChild(next);
      }
    }

    function resolveTableControl(): TableData | null {
      if (
        !view.contentDOM.contains(root) ||
        !canEdit() ||
        view.compositionStarted ||
        retiredEditors.has(view) ||
        view.posAtDOM(root) !== start
      )
        return null;
      const table = currentTable();
      if (!table || view.state.sliceDoc(table.start, table.end) !== signature) return null;

      const cell = tableCellAt(view.root.activeElement);
      if (!cell || !view.contentDOM.contains(cell) || root.contains(cell)) return table;
      const draft = activeTableStatistics(view);
      if (draft?.composing) return null;
      const change = draft?.change;
      if (change && cellDocuments.get(cell) !== view.state.doc) return null;
      if (change && change.to > table.start && change.from < table.end) return null;

      // A different table's pending cell change can shift this widget. Check
      // the exact expected document before mapping the original source range.
      const { state } = view;
      const changes = state.changes(change ?? []);
      const expected = changes.apply(state.doc);
      if (!flushActiveTableEdit(view, false) || !view.state.doc.eq(expected)) return null;
      if (view.state.doc === state.doc) return table;

      const mappedStart = changes.mapPos(table.start, 1);
      const mappedEnd = changes.mapPos(table.end, -1);
      const mapped = parseTableAt(view.state, mappedStart);
      return mapped?.end === mappedEnd && view.state.sliceDoc(mappedStart, mappedEnd) === signature
        ? mapped
        : null;
    }

    function selectGrip(axis: TableMoveAxis, index: number) {
      const table = resolveTableControl();
      if (!table) return;
      if (axis === "row") selectTableAxis("row", index, activeCol, table.start);
      else selectTableAxis("column", 0, index, table.start);
    }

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
        if (!event.detail) selectGrip(axis, index);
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
        if (event.button === 0 && view.contentDOM.contains(view.root.activeElement))
          event.preventDefault();
      });
      add.addEventListener("click", (event) => {
        event.preventDefault();
        if (!add.isConnected) return;
        const table = resolveTableControl();
        if (!table) return;
        const target = column ? { row: 0, col: index } : { row: index, col: activeCol };
        if (table.start === start) applyMutation(action, target);
        else applyTableMutation(table, action, target);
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

    function showPage(page: number, table: TableData) {
      const pages = Math.max(1, Math.ceil((table.rows.length - 1) / PAGE_SIZE));
      if (!Number.isInteger(page) || page < 0 || page >= pages) return false;
      if (page !== pageFor(table)) {
        pageByTable.set(start, page);
        render();
      }
      return true;
    }
    readingProviders.set(root, {
      showPage(page) {
        const table = currentTable();
        return table !== null && showPage(page, table);
      },
      restoreGridSelection(selection, page) {
        const table = currentTable();
        if (!table || pageFor(table) !== page) return;
        if (selection.kind === "row") {
          const row = gridHost.querySelector(`[data-table-row="${selection.row}"]`);
          if (!row) return;
          clearRowSelection();
          clearCellSelection();
          selectedRow = selection.row;
          row.classList.add("cm-table-row-selected");
          return;
        }
        const { anchor, head } = selection.selection;
        const region = tableCellRegion(anchor, head);
        if (region.bottom >= table.rows.length || region.right >= table.columnCount) return;
        clearRowSelection();
        cellSelection = selection.selection;
        paintTableRegion(gridHost, region);
        updateToolbar(table);
      },
    });
    root.addEventListener(revealTableRowEvent, (event) => {
      const row = (event as CustomEvent<number>).detail;
      const table = currentTable();
      if (!table || !Number.isInteger(row) || row <= 0 || row >= table.rows.length) return;
      if (gridHost.contains(view.root.activeElement)) return;
      const page = pageAtRow(row);
      if (page === pageFor(table)) return;
      if (!commitActiveInput()) return;
      showPage(page, table);
    });
    render();

    const observer = new MutationObserver(syncEditability);
    observer.observe(view.contentDOM, { attributes: true, attributeFilter: ["contenteditable"] });
    editabilityObservers.set(root, observer);

    const focus = pendingSelection;
    if (focus && tableEditorState.pendingFocus === focus) {
      tableEditorState.pendingFocus = null;
      requestAnimationFrame(() => {
        if (!root.isConnected) return;
        const active = view.root.activeElement;
        // Recreating a cell can send focus to the document body. A move back to the
        // editor content or a different control has a higher priority than restoring it.
        if (
          active?.closest(".qn-find, .editor-context-menu, [aria-modal='true']") ||
          (focus.sourceElement &&
            active &&
            active !== focus.sourceElement &&
            active !== root.ownerDocument.body)
        ) {
          return;
        }
        if (focusPageControl(focus.pager)) return;
        const target = focusCell(
          root,
          focus.row,
          focus.col,
          focus.caret,
          focus.selectionEnd,
          focus.selectionDirection,
          focus.preventScroll,
        );
        if (target && focus.rowSelected) {
          selectedRow = focus.row;
          target.closest("tr")?.classList.add("cm-table-row-selected");
        }
      });
    }

    return root;
  }

  destroy(dom: HTMLElement) {
    readingProviders.delete(dom);
    reorderControllers.get(dom)?.destroy();
    reorderControllers.delete(dom);
    editabilityObservers.get(dom)?.disconnect();
    editabilityObservers.delete(dom);
  }

  ignoreEvent(event: Event): boolean {
    // 单元格自行处理编辑键。其他键继续冒泡到窗口，例如 Ctrl+Tab 切换笔记。
    return (
      tableCellAt(event.target) !== null ||
      (event.target instanceof Element &&
        Boolean(event.target.closest(".cm-table-grip, .cm-table-insert-edge")))
    );
  }
}

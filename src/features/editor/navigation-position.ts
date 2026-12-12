import { EditorSelection, Facet, Transaction, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { EditorLineTarget } from "./editor-line-jump";
import type { TableReadingPosition } from "./markdown/table-widget";

const maxRetainedDocumentLength = 64 * 1024;
const maxSavedRanges = 64;
const contextLength = 64;
const contextSearchLines = 48;
const lineCharacters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface LinePosition {
  line: number;
  column: number;
  length: number;
  start: string;
  end: string;
}

/** A reading position only. Undo history and the note's edited buffer stay in their own session. */
export interface EditorNavigationPosition {
  readonly document: Text | WeakRef<Text>;
  readonly selection: EditorSelection;
  readonly ranges: readonly { anchor: LinePosition; head: LinePosition }[];
  readonly scroll: ReturnType<EditorView["scrollSnapshot"]>;
  readonly scrollPosition: LinePosition;
  readonly tableCell?: TableReadingPosition;
}

// Explicit reading mode permits navigation. A temporary save/switch lock does not.
export const readingNavigation = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
});

type NavigationObserver = (origin: EditorNavigationPosition) => void;

export const editorNavigationObserver = Facet.define<NavigationObserver, NavigationObserver | null>(
  {
    combine: (observers) => observers[0] ?? null,
  },
);

/** One-based source coordinates. Oversize columns go to the end of the selected line. */
export function editorPositionAtLine(doc: Text, target: EditorLineTarget): number | null {
  const { line, column = 1 } = target;
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    line > doc.lines ||
    !Number.isSafeInteger(column) ||
    column < 1
  )
    return null;
  const source = doc.line(line);
  if (column === 1) return source.from;
  if (column > source.length) return source.to;
  let current = 1;
  for (const { index } of lineCharacters.segment(source.text)) {
    if (current === column) return source.from + index;
    current += 1;
  }
  return source.to;
}

function linePosition(doc: Text, pos: number): LinePosition {
  const line = doc.lineAt(pos);
  const length = line.to - line.from;
  return {
    line: line.number,
    column: pos - line.from,
    length,
    start: line.text.slice(0, contextLength),
    end: length > contextLength ? line.text.slice(-contextLength) : "",
  };
}

function resolveLinePosition(doc: Text, saved: LinePosition): number {
  const closest = Math.min(saved.line, doc.lines);
  const candidates = [closest];
  if (saved.length > 0) {
    // When the note changed, prefer the nearest matching context to the old line number.
    for (let offset = 1; offset <= contextSearchLines; offset++) {
      if (closest - offset > 0) candidates.push(closest - offset);
      if (closest + offset <= doc.lines) candidates.push(closest + offset);
    }
  }
  for (const number of candidates) {
    const line = doc.line(number);
    if (
      line.to - line.from === saved.length &&
      line.text.startsWith(saved.start) &&
      line.text.endsWith(saved.end)
    ) {
      return line.from + Math.min(saved.column, line.to - line.from);
    }
  }
  const line = doc.line(closest);
  return line.from + Math.min(saved.column, line.to - line.from);
}

/** Caller completes any native textarea draft before taking a snapshot. */
export function captureEditorNavigationPosition(
  view: EditorView,
  tableCell?: TableReadingPosition | null,
  scroll = view.scrollSnapshot(),
): EditorNavigationPosition {
  const { doc, selection } = view.state;
  const savedSelection = tableCell
    ? EditorSelection.single(tableCell.sourceOffset)
    : selection.ranges.length <= maxSavedRanges
      ? selection
      : selection.asSingle();
  return {
    document: doc.length <= maxRetainedDocumentLength ? doc : new WeakRef(doc),
    selection: savedSelection,
    ranges: savedSelection.ranges.map((range) => {
      const anchor = linePosition(doc, range.anchor);
      return { anchor, head: range.empty ? anchor : linePosition(doc, range.head) };
    }),
    scroll,
    scrollPosition: linePosition(doc, Math.min(doc.length, scroll.value.range.head)),
    ...(tableCell ? { tableCell } : {}),
  };
}

export function restoreEditorNavigationPosition(view: EditorView, saved: EditorNavigationPosition) {
  const { doc } = view.state;
  const original = saved.document instanceof WeakRef ? saved.document.deref() : saved.document;
  const intact = original?.eq(doc) ?? false;
  const selection = intact
    ? saved.selection
    : EditorSelection.create(
        saved.ranges.map(({ anchor, head }) =>
          EditorSelection.range(resolveLinePosition(doc, anchor), resolveLinePosition(doc, head)),
        ),
        saved.selection.mainIndex,
      );
  view.dispatch({
    selection,
    effects: intact
      ? saved.scroll
      : EditorView.scrollIntoView(resolveLinePosition(doc, saved.scrollPosition), { y: "start" }),
    annotations: Transaction.addToHistory.of(false),
  });
  view.focus();
  return intact;
}

/** Shared by links, the inline contents widget, and the outline's user jump command. */
export function jumpEditorToPosition(
  view: EditorView,
  position: number,
  notify: boolean,
  source?: EditorNavigationPosition,
): boolean {
  return jumpEditorToRange(view, position, position, notify, source);
}

export function jumpEditorToRange(
  view: EditorView,
  from: number,
  to: number,
  notify: boolean,
  source?: EditorNavigationPosition,
): boolean {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < from ||
    to > view.state.doc.length
  )
    return false;
  const observer = notify ? view.state.facet(editorNavigationObserver) : null;
  // The main editor deliberately locks while switching notes. Explicit actions in the old
  // view must wait, while a saved position can still be restored into the newly mounted view.
  if (observer && view.state.readOnly && !view.state.facet(readingNavigation)) return false;
  const selection = EditorSelection.single(from, to);
  // A repeated jump can still move the viewport if the reader scrolled away from the target.
  const origin = observer && (source ?? captureEditorNavigationPosition(view));
  const scroller = view.scrollDOM;
  const alreadyAtTarget =
    origin &&
    !origin.tableCell &&
    selection.eq(origin.selection) &&
    (origin.scrollPosition.line === view.state.doc.lineAt(from).number ||
      scroller.scrollHeight <= scroller.clientHeight);
  view.dispatch({
    selection,
    effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 24 }),
    annotations: Transaction.addToHistory.of(false),
  });
  view.focus();
  if (origin && !alreadyAtTarget) observer?.(origin);
  return true;
}

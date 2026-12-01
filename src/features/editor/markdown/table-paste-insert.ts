import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState, Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { clipboardDocument } from "./clipboard-origin";
import { frontMatterSource } from "./front-matter";
import { previewSources } from "./structured-preview";
import { readStandaloneTableClipboardGrid } from "./table-clipboard";
import { alignmentMarker, encodeTablePipes, serializeRow } from "./table-model";
import { focusInsertedTable } from "./table-widget";

export type StandaloneTablePasteResult =
  "inserted" | "not-table" | "invalid-position" | "too-large";

function isTopLevelBlank(state: EditorState, line: Line): boolean {
  // An incomplete tree may stop inside an open block that owns this blank line.
  const tree = ensureSyntaxTree(state, state.doc.length, 25);
  if (
    !tree ||
    tree.resolveInner(line.from, -1).name !== "Document" ||
    tree.resolveInner(line.to, 1).name !== "Document"
  )
    return false;

  const header = frontMatterSource(state);
  if (header && line.from <= header.to) return false;
  return !previewSources(state).blocks.some(({ from, to }) => from <= line.from && line.to <= to);
}

export function pasteStandaloneTable(
  view: EditorView,
  data: Pick<DataTransfer, "getData">,
  explicit = false,
): StandaloneTablePasteResult {
  const { state } = view;
  const caret = state.selection.main;
  const line = state.doc.lineAt(caret.from);
  if (
    !view.dom.isConnected ||
    state.readOnly ||
    view.compositionStarted ||
    state.selection.ranges.length !== 1 ||
    !caret.empty ||
    line.text.trim()
  )
    return "invalid-position";

  const grid = readStandaloneTableClipboardGrid(
    data,
    view.dom.ownerDocument,
    explicit,
    state.facet(clipboardDocument),
  );
  if (!grid) return "not-table";
  if ("tooLarge" in grid) return "too-large";
  if (view.state !== state || !isTopLevelBlank(state, line)) return "invalid-position";

  const [first, ...body] = grid.rows;
  const header = serializeRow(first!.map(encodeTablePipes));
  const divider = serializeRow(
    first!.map((_, column) => alignmentMarker(grid.alignments?.[column] ?? "none")),
  );
  const bodyRows = (body.length ? body : [first!.map(() => "")]).map((row) =>
    serializeRow(row.map(encodeTablePipes)),
  );
  const prefix = line.number > 1 && state.doc.line(line.number - 1).text.trim() ? "\n" : "";
  const suffix =
    line.number === state.doc.lines || state.doc.line(line.number + 1).text.trim() ? "\n" : "";
  const tableStart = line.from + prefix.length;
  focusInsertedTable(view, tableStart, 1);
  view.dispatch({
    changes: {
      from: line.from,
      to: line.to,
      insert: prefix + [header, divider, ...bodyRows].join("\n") + suffix,
    },
    selection: { anchor: tableStart + header.length + divider.length + 4 },
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste.table",
    scrollIntoView: true,
  });
  return "inserted";
}

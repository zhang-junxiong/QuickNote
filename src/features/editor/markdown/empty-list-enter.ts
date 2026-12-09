import { isolateHistory } from "@codemirror/commands";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Line, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const emptyMarker = /^([> \t]*)([-+*]|\d{1,9}[.)])[ \t]*$/;
const leaveListItem = insertNewlineContinueMarkupCommand({ nonTightLists: false });

function separateParagraph(state: EditorState, line: Line, prefix: string) {
  const blank = prefix.includes(">") ? /^[> \t]*$/ : /^[ \t]*$/;
  const separator = prefix.trimEnd();
  const before =
    line.number > 1 && !blank.test(state.doc.line(line.number - 1).text) ? separator + "\n" : "";
  const after =
    line.number < state.doc.lines && !blank.test(state.doc.line(line.number + 1).text)
      ? "\n" + separator
      : "";
  return {
    changes: state.changes({ from: line.from, to: line.to, insert: before + prefix + after }),
    cursor: line.from + before.length + prefix.length,
  };
}

export function exitEmptyListOnEnter(view: EditorView, event: KeyboardEvent): boolean {
  if (
    event.key !== "Enter" ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    event.target !== view.contentDOM
  )
    return false;

  const { state } = view;
  const { main, ranges } = state.selection;
  if (ranges.length !== 1 || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  const candidate = emptyMarker.exec(line.text);
  if (!candidate) return false;
  const prefix = candidate[1]!;
  const markerFrom = line.from + prefix.length;
  const markerTo = markerFrom + candidate[2]!.length;
  if (main.head < markerTo) return false;

  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    event.isComposing ||
    event.keyCode === 229
  )
    return true;
  const inspectTo = state.doc.line(Math.min(line.number + 1, state.doc.lines)).to;
  const tree = ensureSyntaxTree(state, inspectTo, 40);
  const marker = tree?.resolveInner(markerFrom, 1);
  if (marker?.name !== "ListMark" || marker.from !== markerFrom || marker.to !== markerTo)
    return false;
  const item = marker.parent;
  if (item?.name !== "ListItem" || marker.nextSibling) return true;

  const container = item.parent?.parent;
  const commit = (changes: ReturnType<EditorState["changes"]>, cursor: number) => {
    view.dispatch({
      changes,
      selection: EditorSelection.cursor(cursor),
      annotations: isolateHistory.of("full"),
      userEvent: "input",
      scrollIntoView: true,
    });
    return true;
  };

  if (container?.name === "ListItem" && container.to > line.to) {
    // A new marker at the parent's depth would adopt its remaining children.
    const paragraph = separateParagraph(state, line, prefix);
    return commit(paragraph.changes, paragraph.cursor);
  }

  // CodeMirror's bullet context requires a space. Normalize the disposable
  // padding first so a hand-typed bare marker exits in the same step.
  const padded = state.changes({ from: markerTo, to: line.to, insert: " " });
  const working = state.update({ changes: padded, selection: { anchor: markerTo + 1 } }).state;
  if (!ensureSyntaxTree(working, padded.mapPos(inspectTo, 1), 40)) return true;
  let exit: Transaction | undefined;
  leaveListItem({ state: working, dispatch: (transaction) => (exit = transaction) });
  if (!exit) return false;
  let changes = padded.compose(exit.changes);
  let cursor = exit.newSelection.main.head;
  let exitedState = exit.state;
  let markerWidthChanged = false;
  changes.iterChanges((from, to, newFrom, newTo) => {
    if (from > line.to && to - from !== newTo - newFrom) markerWidthChanged = true;
  });
  if (markerWidthChanged) {
    // Stock renumbering leaves the old indentation on continuation lines.
    // Keep existing marker widths when changing them could detach that content.
    const result = exitedState.doc.lineAt(cursor);
    changes = state.changes({ from: line.from, to: line.to, insert: result.text });
    cursor = line.from + cursor - result.from;
    exitedState = state.update({ changes }).state;
  }
  if (container?.name === "ListItem") return commit(changes, cursor);

  const exitLine = exitedState.doc.lineAt(cursor);
  const paragraph = separateParagraph(exitedState, exitLine, exitLine.text);
  return commit(changes.compose(paragraph.changes), paragraph.cursor);
}

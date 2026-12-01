import { insertNewlineAndIndent, isolateHistory } from "@codemirror/commands";
import {
  insertNewlineContinueMarkup,
  insertNewlineContinueMarkupCommand,
} from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import type { Command } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

const taskLine = /\d+[.)][ \t]+\[[ xX]\]/;
const endListItem = insertNewlineContinueMarkupCommand({ nonTightLists: false });

function checkbox(item: SyntaxNode) {
  return item.getChild("Task")?.getChild("TaskMarker");
}

function orderedTaskAt(state: EditorState, position: number) {
  const line = state.doc.lineAt(position);
  if (!taskLine.test(line.text)) return null;
  const tree = ensureSyntaxTree(state, line.to, 40);
  let item = tree?.resolveInner(position, -1);
  while (item?.parent && item.name !== "ListItem") item = item.parent;
  if (item?.name !== "ListItem" || item.parent?.name !== "OrderedList" || item.from < line.from) {
    return null;
  }
  const marker = checkbox(item);
  if (!marker || position < marker.to) return null;
  const empty = item.to <= line.to && !state.sliceDoc(marker.to, line.to).trim();
  return { item, marker, empty, line };
}

function plan(command: StateCommand, state: EditorState) {
  let transaction: Transaction | undefined;
  command({ state, dispatch: (result) => (transaction = result) });
  return transaction;
}

function orderedTaskEdit(state: EditorState, task: NonNullable<ReturnType<typeof orderedTaskAt>>) {
  const { item, marker, empty, line } = task;
  const hidden: { from: number; to: number; restore?: string }[] = [];
  if (empty) hidden.push({ from: marker.from, to: line.to });

  let parentIsTask: boolean | undefined;
  for (let ancestor = item.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.name !== "ListItem") continue;
    const parentMarker = checkbox(ancestor);
    parentIsTask ??= Boolean(parentMarker);
    if (!parentMarker || ancestor.parent?.name !== "BulletList") continue;
    // The stock command counts bullet checkboxes as indentation. Use the list
    // marker's real width when continuing or leaving an ordered child item.
    const parentLine = state.doc.lineAt(parentMarker.to);
    const padding = /^[ \t]*/.exec(state.sliceDoc(parentMarker.to, parentLine.to))![0];
    const to = parentMarker.to + padding.length;
    hidden.push({ from: parentMarker.from, to, restore: state.sliceDoc(parentMarker.from, to) });
  }

  const masked = state.changes(hidden.map(({ from, to }) => ({ from, to })));
  const working = masked.empty ? state : state.update({ changes: masked }).state;
  if (!ensureSyntaxTree(working, working.doc.lineAt(working.selection.main.head).to, 40)) return;
  const native = plan(empty ? endListItem : insertNewlineContinueMarkup, working);
  if (!native) return;
  const changes = masked.compose(native.changes);
  const additions: ChangeSpec[] = [];
  for (const { from, restore } of hidden) {
    if (restore) additions.push({ from: changes.mapPos(from, -1), insert: restore });
  }

  const head = native.newSelection.main.head;
  const nextLine = native.newDoc.lineAt(head);
  const prefix = native.newDoc.sliceString(nextLine.from, head);
  if ((!empty || parentIsTask) && /^[ \t>]*(?:\d+[.)]|[-+*])[ \t]*$/.test(prefix)) {
    additions.push({ from: head, insert: /\s$/.test(prefix) ? "[ ] " : " [ ] " });
  }
  if (!empty) {
    // Splitting directly after the checkbox must leave it a valid Markdown task.
    const end = changes.mapPos(marker.to, -1);
    if (native.newDoc.lineAt(end).to === end) additions.push({ from: end, insert: " " });
  }

  const after = native.state.changes(additions);
  return {
    changes: changes.compose(after),
    cursor: after.mapPos(head, 1),
  };
}

export const continueOrderedTask: Command = (view) => {
  const { state } = view;
  const { ranges, mainIndex } = state.selection;
  if (ranges.some((range) => !range.empty)) return false;
  if (!ranges.some(({ head }) => taskLine.test(state.doc.lineAt(head).text))) return false;
  if (state.readOnly || view.compositionStarted) return true;
  if (!ranges.some(({ head }) => orderedTaskAt(state, head))) return false;

  let working = state;
  let changes = state.changes([]);
  let cursors: number[] = [];
  for (const { head } of ranges) {
    const position = changes.mapPos(head, 1);
    const current = working.update({ selection: EditorSelection.cursor(position) }).state;
    const task = orderedTaskAt(current, position);
    let step = task ? orderedTaskEdit(current, task) : undefined;
    if (!step) {
      const fallback =
        (task ? undefined : plan(insertNewlineContinueMarkup, current)) ??
        plan(insertNewlineAndIndent, current);
      if (!fallback) return true;
      step = { changes: fallback.changes, cursor: fallback.newSelection.main.head };
    }

    // Resolve multiple carets sequentially so shared ordered siblings are renumbered once per insertion.
    cursors = [...cursors.map((cursor) => step.changes.mapPos(cursor, -1)), step.cursor];
    changes = changes.compose(step.changes);
    working = working.update({ changes: step.changes }).state;
  }

  view.dispatch({
    changes,
    selection: EditorSelection.create(
      cursors.map((head) => EditorSelection.cursor(head)),
      mainIndex,
    ),
    annotations: isolateHistory.of("full"),
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
};

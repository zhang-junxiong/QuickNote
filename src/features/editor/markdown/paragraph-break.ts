import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import { handwrittenTableWidth, serializeRow } from "./table-model";
import { focusInsertedTable } from "./table-widget";

const completeCodeFence: Command = (view) => {
  const { state } = view;
  if (state.readOnly || view.compositionStarted || state.selection.ranges.length !== 1) {
    return false;
  }
  const selection = state.selection.main;
  const line = state.doc.lineAt(selection.from);
  if (!selection.empty || selection.from !== line.to) return false;
  const opening = /^( {0,3})(`{3,}|~{3,})/.exec(line.text);
  if (!opening) return false;
  const [, indent = "", marker = ""] = opening;
  const tree = ensureSyntaxTree(state, state.doc.length, 25);
  if (!tree) return false;
  const markerStart = line.from + indent.length;
  let fence = tree.resolveInner(markerStart, 1);
  while (fence.parent && fence.name !== "FencedCode") fence = fence.parent;
  if (fence.name !== "FencedCode" || fence.parent?.name !== "Document") return false;

  const marks = fence.getChildren("CodeMark");
  if (marks.length !== 1 || marks[0]?.from !== markerStart) return false;

  view.dispatch({
    changes: { from: line.to, insert: `\n${indent}\n${indent}${marker}` },
    selection: EditorSelection.cursor(line.to + 1 + indent.length),
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "input.codeFence",
  });
  return true;
};

const completeTableHeader: Command = (view) => {
  const { state } = view;
  if (state.readOnly || view.compositionStarted || state.selection.ranges.length !== 1) {
    return false;
  }
  const selection = state.selection.main;
  const line = state.doc.lineAt(selection.from);
  if (!selection.empty || selection.from !== line.to) return false;
  const width = handwrittenTableWidth(line.text);
  if (!width) return false;

  let node = syntaxTree(state).resolveInner(line.from + line.text.indexOf("|"), 1);
  while (node.parent && node.name !== "Paragraph") node = node.parent;
  if (
    node.name !== "Paragraph" ||
    node.parent?.name !== "Document" ||
    node.from < line.from ||
    node.to > line.to
  )
    return false;

  const delimiter = serializeRow(Array.from({ length: width }, () => "---"));
  const row = serializeRow(Array.from({ length: width }, () => ""));
  const nextLine = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const ending = nextLine?.text.trim() ? "\n" : "";
  focusInsertedTable(view, line.from, 1);
  view.dispatch({
    changes: { from: line.to, insert: "\n" + delimiter + "\n" + row + ending },
    selection: EditorSelection.cursor(line.to + delimiter.length + 4),
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "input.table",
  });
  return true;
};

function breakProse(separator: string): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly || view.compositionStarted) return false;
    const tree = syntaxTree(state);
    const inParagraph = state.selection.ranges.every((range) =>
      ([1, -1] as const).some((side) => {
        let node = tree.resolveInner(range.from, side);
        while (node.parent && node.name !== "Paragraph") node = node.parent;
        return node.name === "Paragraph" && range.to <= node.to && node.parent?.name === "Document";
      }),
    );
    if (!inParagraph) return false;
    view.dispatch({
      ...state.changeByRange((range) => ({
        changes: { from: range.from, to: range.to, insert: separator },
        range: EditorSelection.cursor(range.from + separator.length),
      })),
      scrollIntoView: true,
      userEvent: "input",
    });
    return true;
  };
}

export const inlineParagraphKeys: readonly KeyBinding[] = [
  { key: "Enter", run: completeCodeFence },
  { key: "Enter", run: completeTableHeader },
  { key: "Enter", run: breakProse("\n\n"), shift: breakProse("\n") },
];

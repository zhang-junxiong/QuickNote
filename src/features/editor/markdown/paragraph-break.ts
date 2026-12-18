import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import { EditorView, type Command, type KeyBinding } from "@codemirror/view";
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

function breakProse(separator: string, listParagraphsOnly = false): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly || view.compositionStarted) return false;
    const tree = syntaxTree(state);
    const breaks = new Map<number, string>();
    for (const range of state.selection.ranges) {
      const line = state.doc.lineAt(range.from);
      // Pasted or handwritten Chinese enumeration stays compact without changing its text.
      const lineBreak = /^[ \t]*\d+、/.test(line.text) ? "\n" : separator;
      for (const side of [1, -1] as const) {
        let node = tree.resolveInner(range.from, side);
        while (node.parent && node.name !== "Paragraph") node = node.parent;
        if (node.name !== "Paragraph" || range.to > node.to) continue;
        if (!listParagraphsOnly && node.parent?.name === "Document") {
          breaks.set(range.from, lineBreak);
          break;
        }
        // Enter in a separate paragraph within an item must keep its content
        // column. Continuing a list marker here would renumber later siblings.
        const first = state.doc.lineAt(node.from);
        if (
          node.parent?.name === "ListItem" &&
          state.doc.lineAt(node.parent.from).number < first.number
        ) {
          const indent = state.sliceDoc(first.from, node.from);
          if (/^[ \t]+$/.test(indent)) {
            breaks.set(range.from, lineBreak + indent);
            break;
          }
        }
      }
      if (!breaks.has(range.from)) return false;
    }
    view.dispatch({
      ...state.changeByRange((range) => {
        const insert = breaks.get(range.from)!;
        return {
          changes: { from: range.from, to: range.to, insert },
          range: EditorSelection.cursor(range.from + insert.length),
        };
      }),
      scrollIntoView: true,
      userEvent: "input",
    });
    return true;
  };
}

export const sourceListParagraphBreak: KeyBinding = { key: "Enter", run: breakProse("\n", true) };

export function continueChineseNumberOnEnter(view: EditorView, event: KeyboardEvent): boolean {
  if (
    event.key !== "Enter" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.target !== view.contentDOM
  )
    return false;
  const { state } = view;
  const { ranges } = state.selection;
  if (ranges.some((range) => !range.empty)) return false;
  const lines = ranges.map(({ head }) => state.doc.lineAt(head));
  if (new Set(lines.map((line) => line.number)).size !== lines.length) return false;
  const markers = lines.map((line) => /^([ \t>]*)(\d+)、([ \t]*)/.exec(line.text));
  if (markers.some((marker) => !marker)) return false;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    event.isComposing ||
    event.keyCode === 229
  )
    return true;
  const tree = ensureSyntaxTree(state, Math.max(...lines.map((line) => line.to)), 40);
  if (!tree) return true;
  for (const [index, range] of ranges.entries()) {
    const line = lines[index]!;
    const marker = markers[index]!;
    const start = line.from + marker[1]!.length;
    if (range.from < start + marker[2]!.length + 1) return false;
    let node = tree.resolveInner(start, 1);
    while (node.parent && node.name !== "Paragraph") node = node.parent;
    if (
      node.name !== "Paragraph" ||
      !["Document", "Blockquote", "ListItem"].includes(node.parent?.name ?? "")
    )
      return false;
  }
  view.dispatch({
    ...state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      const marker = /^([ \t>]*)(\d+)、([ \t]*)/.exec(line.text)!;
      const prefix = marker[1]!;
      if (!line.text.slice(marker[0].length).trim()) {
        return {
          changes: { from: line.from + prefix.length, to: line.to },
          range: EditorSelection.cursor(line.from + prefix.length),
        };
      }
      const next = (BigInt(marker[2]!) + 1n).toString().padStart(marker[2]!.length, "0");
      const insert = "\n" + prefix + next + "、" + marker[3]!;
      return {
        changes: { from: range.from, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    }),
    annotations: isolateHistory.of("full"),
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}

/** Indent or lift a newly continued Chinese number without changing its Markdown spelling. */
export function indentEmptyChineseNumber(view: EditorView, event: KeyboardEvent): boolean {
  if (
    event.key !== "Tab" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.target !== view.contentDOM
  )
    return false;

  const { state } = view;
  const { main, ranges } = state.selection;
  if (ranges.length !== 1 || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  const marker = /^( *)(\d+)、([ \t]*)$/.exec(line.text);
  if (!marker || main.head < line.from + marker[1]!.length + marker[2]!.length + 1) return false;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    event.isComposing ||
    event.keyCode === 229
  )
    return true;

  const tree = ensureSyntaxTree(state, line.to, 40);
  if (!tree) return true;
  let node = tree.resolveInner(line.from + marker[1]!.length, 1);
  while (node.parent && node.name !== "Paragraph") node = node.parent;
  if (node.name !== "Paragraph") return false;

  const column = marker[1]!.length;
  const parse = /^( *)(\d+)、(.*)$/;
  const following =
    line.number < state.doc.lines && parse.exec(state.doc.line(line.number + 1).text);
  if (following && following[1]!.length > column) return true;

  let previousChild: string | undefined;
  for (let number = line.number - 1; number > 0; number--) {
    const previous = parse.exec(state.doc.line(number).text);
    if (!previous) break;
    const previousColumn = previous[1]!.length;
    if (event.shiftKey ? previousColumn >= column : previousColumn > column) {
      if (!event.shiftKey && previousColumn === column + 2) previousChild ??= previous[2]!;
      continue;
    }
    if (!previous[3]!.trim() || (!event.shiftKey && previousColumn !== column)) break;
    const ordinal = event.shiftKey ? previous[2]! : previousChild;
    const next =
      ordinal === undefined ? "1" : (BigInt(ordinal) + 1n).toString().padStart(ordinal.length, "0");
    const targetColumn = event.shiftKey ? previousColumn : column + 2;
    const insert = " ".repeat(targetColumn) + next + "、" + marker[3]!;
    let destination = line;
    if (event.shiftKey) {
      // Put the new parent-level item after the old parent's remaining
      // children, so lifting a blank item doesn't give it new children.
      for (let index = line.number + 1; index <= state.doc.lines; index++) {
        const sibling = state.doc.line(index);
        if (!sibling.text.trim()) break;
        const entry = parse.exec(sibling.text);
        if (!entry) {
          // If a following child has continuation text, don't split its block.
          if (destination !== line || /^ +/.test(sibling.text)) return true;
          break;
        }
        if (entry[1]!.length <= targetColumn) break;
        destination = sibling;
      }
    }
    const changes: ChangeSpec[] =
      destination === line
        ? [{ from: line.from, to: line.to, insert }]
        : [
            { from: line.from, to: line.to + 1 },
            { from: destination.to, insert: "\n" + insert },
          ];
    if (event.shiftKey) {
      // Shift only the colliding sequential siblings; keep deliberate gaps,
      // descendant numbers and the text of all following items unchanged.
      let occupied = BigInt(next);
      for (let index = destination.number + 1; index <= state.doc.lines; index++) {
        const sibling = state.doc.line(index);
        const entry = parse.exec(sibling.text);
        if (!entry || entry[1]!.length < targetColumn) break;
        if (entry[1]!.length > targetColumn) continue;
        const digits = entry[2]!;
        if (BigInt(digits) !== occupied) break;
        occupied += 1n;
        const from = sibling.from + targetColumn;
        changes.push({
          from,
          to: from + digits.length,
          insert: occupied.toString().padStart(digits.length, "0"),
        });
      }
    }
    const changeSet = state.changes(changes);
    view.dispatch({
      changes: changeSet,
      selection: EditorSelection.cursor(changeSet.mapPos(destination.to, 1)),
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
      userEvent: "input.format",
    });
    return true;
  }
  return false;
}

export const inlineParagraphKeys: readonly KeyBinding[] = [
  { key: "Enter", run: completeCodeFence },
  { key: "Enter", run: completeTableHeader },
  { key: "Enter", run: breakProse("\n\n"), shift: breakProse("\n") },
];

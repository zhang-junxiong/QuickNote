import { indentLess, indentMore, isolateHistory, selectLine } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  countColumn,
  type ChangeSpec,
  type SelectionRange,
} from "@codemirror/state";
import type { Command, EditorView, KeyBinding } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { openTableInsertDialog } from "./table-insert";
import { serializeRow } from "./table-model";
import { inlineClipboardMode } from "./inline-clipboard";
import { focusInsertedTable } from "./table-widget";
import { quicknoteMarkdownExtensions } from "./markdown-extensions";
import { scriptSpanAt } from "./typographic-syntax";
import { clearFormattingChanges, scriptEscapeChanges, scriptEscapePattern } from "./clear-format";
import { adjustHeadingLevels, type HeadingAdjustment } from "./heading-level";
import { documentFootnotes } from "./footnote-editor";
import { frontMatterSource } from "./front-matter";
import { previewSources } from "./structured-preview";
import { toggleTaskStatus } from "./task-status";

type RangeEdit = Parameters<EditorState["changeByRange"]>[0];
type InlineEdit = (state: EditorState, range: SelectionRange) => ReturnType<RangeEdit>;

function editRanges(edit: InlineEdit): Command {
  return (view) => {
    if (view.state.readOnly || view.compositionStarted) return false;
    const { state } = view;
    const touched: { from: number; to: number }[] = [];
    const transaction = state.changeByRange((range) => {
      const result = edit(state, range);
      if (!result.changes || state.selection.ranges.length === 1) return result;
      const spans: typeof touched = [];
      state.changes(result.changes).iterChangedRanges((from, to) => spans.push({ from, to }));
      // Distinct cursors can target the same formatting token or fenced line.
      if (spans.some(({ from, to }) => touched.some((span) => from <= span.to && to >= span.from)))
        return { range };
      touched.push(...spans);
      return result;
    });
    view.dispatch({
      ...transaction,
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
      scrollIntoView: true,
    });
    return true;
  };
}

function enclosingNode(
  state: EditorState,
  range: SelectionRange,
  names: readonly string[],
  tree = syntaxTree(state),
) {
  for (const side of [1, -1] as const) {
    let node = tree.resolveInner(range.from, side);
    while (node.parent && (!names.includes(node.name) || node.to < range.to)) node = node.parent;
    if (
      names.includes(node.name) &&
      node.from <= range.from &&
      range.to <= node.to &&
      (!range.empty || (node.from < range.from && range.from < node.to))
    ) {
      return node;
    }
  }
  return null;
}

function selectInOrder(range: SelectionRange, from: number, to: number) {
  return range.anchor <= range.head
    ? EditorSelection.range(from, to)
    : EditorSelection.range(to, from);
}

function backtickFence(text: string, minimum: number) {
  const lengths = [...text.matchAll(/`+/g)].map((run) => run[0].length);
  return "`".repeat(lengths.reduce((size, length) => Math.max(size, length + 1), minimum));
}

function inlineFormat(
  nodeName: string,
  marker: string,
  markName = "EmphasisMark",
  closingMarker = marker,
): InlineEdit {
  const typographic = markName === "TypographicMark";
  const scriptEscapes = scriptEscapePattern(marker);

  return (state, range) => {
    if (enclosingNode(state, range, ["FencedCode", "CodeBlock"])) return { range };

    const node = enclosingNode(state, range, [nodeName]);
    const marks = node?.getChildren(markName);
    const [opening, closing] = marks ?? [];
    if (marks?.length === 2 && opening && closing) {
      const body = state.sliceDoc(opening.to, closing.from);
      const padding =
        nodeName === "InlineCode" && /^ .* $/s.test(body) && /[^ ]/.test(body) ? 1 : 0;
      const start = opening.to + padding;
      const end = closing.from - padding;
      const changes: ChangeSpec[] = [{ from: opening.from, to: start }];
      if (
        scriptEscapes &&
        state.sliceDoc(opening.from, opening.to) === marker &&
        state.sliceDoc(closing.from, closing.to) === closingMarker
      ) {
        changes.push(...scriptEscapeChanges(body, start, scriptEscapes));
      }
      changes.push({ from: end, to: closing.to });
      const mapped = state.changes(changes);
      return {
        changes: mapped,
        range: EditorSelection.range(mapped.mapPos(range.anchor), mapped.mapPos(range.head)),
      };
    }
    if (nodeName !== "InlineCode" && enclosingNode(state, range, ["InlineCode"])) return { range };

    const selected = state.sliceDoc(range.from, range.to);
    if (/\n[ \t]*\n/.test(selected) || (!range.empty && !selected.trim())) return { range };
    if (typographic && selected.includes("\n")) return { range };
    if (range.empty && range.from >= marker.length) {
      const from = range.from - marker.length;
      const to = range.to + closingMarker.length;
      if (
        state.sliceDoc(from, to) === marker + closingMarker &&
        (marker !== closingMarker ||
          (state.sliceDoc(Math.max(0, from - 1), from) !== marker[0] &&
            state.sliceDoc(to, to + 1) !== marker[0]))
      ) {
        return { changes: { from, to }, range: EditorSelection.cursor(from) };
      }
    }

    const from = range.from + (selected.match(/^[\t\p{Zs}]+/u)?.[0].length ?? 0);
    const to = range.to - (selected.match(/[\t\p{Zs}]+$/u)?.[0].length ?? 0);
    const line = state.doc.lineAt(from);
    const before = typographic ? state.sliceDoc(line.from, from) : "";
    if ((before.match(/\\+$/)?.[0].length ?? 0) % 2 === 1) return { range };
    let body = state.sliceDoc(from, to);
    if (scriptEscapes) {
      // An odd run makes the following marker or space literal. Doubling any
      // existing slashes lets removing the format recover the selected source.
      body = body.replace(
        scriptEscapes,
        (_match, slashes: string, character: string) =>
          "\\".repeat(slashes.length * 2 + 1) + character,
      );
    }
    const delimiter = nodeName === "InlineCode" ? backtickFence(body, 1) : marker;
    const closingDelimiter = nodeName === "InlineCode" ? delimiter : closingMarker;
    const padding = nodeName === "InlineCode" && /(^`|`$)/.test(body) ? " " : "";
    const start = from + delimiter.length + padding.length;
    const insert = delimiter + padding + body + padding + closingDelimiter;
    if (scriptEscapes && body) {
      const offset = from - line.from;
      const authored = before + insert + state.sliceDoc(to, line.to);
      if (scriptSpanAt(authored, offset)?.to !== offset + insert.length) return { range };
    }
    return {
      changes: { from, to, insert },
      range: selectInOrder(range, start, start + body.length),
    };
  };
}

const linkEdit: InlineEdit = (state, range) => {
  if (enclosingNode(state, range, ["FencedCode", "CodeBlock", "InlineCode", "Image"]))
    return { range };
  const link = enclosingNode(state, range, ["Link"]);
  const url = link?.getChild("URL");
  if (url) return { range: EditorSelection.range(url.from, url.to) };
  if (link) {
    return state.sliceDoc(link.to - 2, link.to) === "()"
      ? { range: EditorSelection.cursor(link.to - 1) }
      : { range };
  }

  const label = state.sliceDoc(range.from, range.to);
  if (label.includes("\n")) return { range };
  const escaped = label.replace(/(?<!\\)(?:\[|\])/g, "\\$&");
  return {
    changes: { from: range.from, to: range.to, insert: "[" + escaped + "]()" },
    range: EditorSelection.cursor(range.from + (escaped ? escaped.length + 3 : 1)),
  };
};

const clearFormat: Command = (view) => {
  if (view.state.readOnly || view.compositionStarted) return false;
  const { state } = view;
  const changes = clearFormattingChanges(state, state.selection.ranges);
  if (!changes.empty) {
    view.dispatch({
      changes,
      selection: state.selection.map(changes),
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
      scrollIntoView: true,
    });
  }
  return true;
};

const inlineEdits = {
  bold: inlineFormat("StrongEmphasis", "**"),
  italic: inlineFormat("Emphasis", "*"),
  strike: inlineFormat("Strikethrough", "~~", "StrikethroughMark"),
  highlight: inlineFormat("Highlight", "==", "TypographicMark"),
  subscript: inlineFormat("Subscript", "~", "TypographicMark"),
  superscript: inlineFormat("Superscript", "^", "TypographicMark"),
  underline: inlineFormat("Underline", "<u>", "TypographicMark", "</u>"),
  clearFormat: (state: EditorState, range: SelectionRange) => {
    const changes = clearFormattingChanges(state, [range]);
    return { changes, range: range.map(changes) };
  },
  code: inlineFormat("InlineCode", "`", "CodeMark"),
  link: linkEdit,
};

export type InlineTextCommand = keyof typeof inlineEdits;

const inlineLanguage = markdown({ extensions: quicknoteMarkdownExtensions });

/** Reuse the normal Markdown commands without touching the main editor selection. */
export function editInlineText(
  value: string,
  anchor: number,
  head: number,
  command: InlineTextCommand,
) {
  const prefix = "x ";
  const state = EditorState.create({ doc: prefix + value, extensions: inlineLanguage });
  const range = EditorSelection.range(anchor + prefix.length, head + prefix.length);
  const update = inlineEdits[command](state, range);
  const text = state
    .changes(update.changes ?? [])
    .apply(state.doc)
    .sliceString(prefix.length);
  return {
    value: text,
    from: update.range.from - prefix.length,
    to: update.range.to - prefix.length,
    backward: update.range.anchor > update.range.head,
  };
}

function selectedLines(state: EditorState, range: SelectionRange) {
  const first = state.doc.lineAt(range.from);
  const last = state.doc.lineAt(range.empty ? range.to : range.to - 1);
  return { first, last };
}

export function selectedLineNumbers(state: EditorState) {
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const { first, last } = selectedLines(state, range);
    for (let number = first.number; number <= last.number; number += 1) lines.add(number);
  }
  return [...lines].sort((left, right) => left - right);
}

function dispatchLineChanges(view: Parameters<Command>[0], changes: ChangeSpec[]) {
  if (!changes.length) return;
  const changeSet = view.state.changes(changes);
  view.dispatch({
    changes: changeSet,
    selection: view.state.selection.map(changeSet, 1),
    annotations: isolateHistory.of("full"),
    userEvent: "input.format",
    scrollIntoView: true,
  });
}

function changeHeadings(adjustment: HeadingAdjustment): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly || view.compositionStarted) return false;
    dispatchLineChanges(view, adjustHeadingLevels(state, selectedLineNumbers(state), adjustment));
    return true;
  };
}

export const setHeading = (level: number): Command => changeHeadings({ level });

const insertCodeFence = editRanges((state, range) => {
  const { first, last } = selectedLines(state, range);
  const lineRange = EditorSelection.range(first.from, last.to);
  if (enclosingNode(state, lineRange, ["FencedCode", "CodeBlock", "Table"])) return { range };

  const body = state.sliceDoc(first.from, last.to);
  const delimiter = backtickFence(body, 3);
  const start = first.from + delimiter.length + 1;
  const end = last.to + delimiter.length + 1;
  return {
    changes: { from: first.from, to: last.to, insert: delimiter + "\n" + body + "\n" + delimiter },
    range: selectInOrder(range, start, range.empty ? start : end),
  };
});

const structuralBlocks = [
  "FencedCode",
  "CodeBlock",
  "Table",
  "Blockquote",
  "HTMLBlock",
  "LinkReference",
  "SetextHeading1",
  "SetextHeading2",
  "HorizontalRule",
];

function getListLine(state: EditorState, number: number, tree = syntaxTree(state)) {
  const line = state.doc.line(number);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const start = line.from + indent.length;
  const range = EditorSelection.range(start, line.to);
  const item = enclosingNode(state, range, ["ListItem"], tree);
  const token = item?.getChild("ListMark");
  const marker = token?.from === start ? state.sliceDoc(token.from, token.to) : "";
  const bodyStart = marker
    ? token!.to + (/^[ \t]*/.exec(state.sliceDoc(token!.to, line.to))?.[0].length ?? 0)
    : start;
  return { line, indent, range, item, marker, bodyStart };
}

function removeListMarkers(state: EditorState, entries: ReturnType<typeof getListLine>[]) {
  const selected = new Set(entries.map(({ line }) => line.number));
  const changes: ChangeSpec[] = [];
  const separators = new Set<number>();
  for (const { line, range, bodyStart, item } of entries) {
    changes.push({ from: range.from, to: bodyStart });
    if (!item) continue;
    // Without a blank line, the new paragraph can become the preceding item's
    // lazy continuation, or swallow a following item whose number is not 1.
    if (
      line.number > 1 &&
      !selected.has(line.number - 1) &&
      state.doc.line(line.number - 1).text.trim()
    ) {
      separators.add(line.number);
    }
    const following = item.nextSibling ?? item.parent?.nextSibling;
    if (following) {
      const next = state.doc.lineAt(following.from).number;
      if (!selected.has(next) && state.doc.line(next - 1).text.trim()) separators.add(next);
    }
  }
  // Insert the leading separator before an edit at the same position.
  return [
    ...Array.from(separators, (n) => ({ from: state.doc.line(n).from, insert: "\n" })),
    ...changes,
  ];
}

export function listStyleChanges(state: EditorState, ordered: boolean): ChangeSpec[] {
  const cursorLines = new Set(
    state.selection.ranges
      .filter((range) => range.empty)
      .map((range) => state.doc.lineAt(range.from).number),
  );
  const entries = selectedLineNumbers(state)
    .map((number) => {
      const entry = getListLine(state, number);
      // Chinese enumeration is plain Markdown text, not a native ListMark.
      // For an explicit switch to bullets, replace its prefix instead of stacking markers.
      const chinese = !ordered && !entry.marker && cursorLines.has(number)
        ? /^\d+、[ \t]*/.exec(entry.line.text.slice(entry.indent.length))?.[0]
        : undefined;
      return chinese
        ? { ...entry, marker: chinese.trimEnd(), bodyStart: entry.range.from + chinese.length }
        : entry;
    })
    .filter(
      ({ line, range, item, marker }) =>
        (line.text.trim() || cursorLines.has(line.number)) &&
        (!item || marker) &&
        !enclosingNode(state, range, structuralBlocks),
    );
  const isOrdered = (marker: string) => /^[0-9]/.test(marker);
  const remove = entries.every(({ marker }) => Boolean(marker) && isOrdered(marker) === ordered);
  if (remove) return removeListMarkers(state, entries);
  const changes: ChangeSpec[] = [];
  const indentShifts = new Map<number, number>();
  const entryLines = new Set(entries.map(({ line }) => line.number));
  const numbering = new Map<number, { next: number; delimiter: string }>();
  let previous = 0;
  for (const { line, indent, range, item, marker, bodyStart } of entries) {
    if (marker && isOrdered(marker) === ordered) {
      if (ordered) {
        numbering.set(indent.length, {
          next: Number.parseInt(marker, 10) + 1,
          delimiter: marker.at(-1) ?? ".",
        });
      }
      previous = line.number;
      continue;
    }
    if (previous && line.number > previous + 1) numbering.clear();
    for (const depth of numbering.keys()) {
      if (depth > indent.length) numbering.delete(depth);
    }
    let nextMarker = "-";
    if (ordered) {
      const preceding = line.number > 1 ? getListLine(state, line.number - 1) : null;
      const sibling =
        preceding?.indent === indent && isOrdered(preceding.marker) ? preceding.marker : "";
      const count = numbering.get(indent.length) ?? {
        next: sibling ? Number.parseInt(sibling, 10) + 1 : 1,
        delimiter: sibling.at(-1) ?? ".",
      };
      nextMarker = `${count.next > 999_999_999 ? 1 : count.next}${count.delimiter}`;
      numbering.set(indent.length, { ...count, next: count.next + 1 });
    }
    previous = line.number;
    // Preserve a multiline item's content column when replacing its marker.
    const hasChildren = Boolean(item && item.to > line.to);
    const previousWidth = bodyStart - range.from;
    const spacing = hasChildren ? Math.min(4, Math.max(1, previousWidth - nextMarker.length)) : 1;
    const prefix = nextMarker + " ".repeat(spacing);
    if (hasChildren && prefix.length > previousWidth && item) {
      const end = state.doc.lineAt(item.to).number;
      for (let number = line.number + 1; number <= end; number += 1) {
        const child = state.doc.line(number);
        if (
          child.text.trim() &&
          /^[ \t]*/.exec(child.text)![0].length >= indent.length + previousWidth
        ) {
          indentShifts.set(number, (indentShifts.get(number) ?? 0) + prefix.length - previousWidth);
        }
      }
    }
    // An empty bullet cannot interrupt the paragraph of the preceding item.
    // Separate it when converting just this marker, before the user types its body.
    if (
      !ordered &&
      marker &&
      bodyStart === line.to &&
      !hasChildren &&
      line.number > 1 &&
      !entryLines.has(line.number - 1) &&
      state.doc.line(line.number - 1).text.trim()
    ) {
      changes.push({ from: line.from, insert: "\n" });
    }
    changes.push({ from: range.from, to: bodyStart, insert: prefix });
    if (!ordered && marker.endsWith("、")) {
      // Chinese numbers are plain text in CommonMark. Without a separator,
      // the first following plain item becomes a lazy continuation of the bullet.
      for (let number = line.number + 1; number <= state.doc.lines; number++) {
        const following = state.doc.line(number);
        const chinese = /^([ \t]*)\d+、/.exec(following.text);
        if (!chinese || entryLines.has(number)) break;
        if (countColumn(chinese[1]!, markdownTabSize) > countColumn(indent, markdownTabSize))
          continue;
        changes.push({ from: following.from, insert: "\n" });
        break;
      }
    }
  }
  for (const [number, width] of indentShifts) {
    changes.push({ from: state.doc.line(number).from, insert: " ".repeat(width) });
  }
  return changes;
}

function toggleList(ordered: boolean): Command {
  return (view) => {
    if (view.state.readOnly || view.compositionStarted) return false;
    dispatchLineChanges(view, listStyleChanges(view.state, ordered));
    return true;
  };
}

const markdownTabSize = 4;
const listParseBudgetMs = 40;

function toggleTaskList(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly || view.compositionStarted) return false;
  const lines = selectedLineNumbers(state);
  const tree = ensureSyntaxTree(state, state.doc.line(lines.at(-1)!).to, listParseBudgetMs);
  if (!tree) return false;

  const carets = new Set(
    state.selection.ranges
      .filter((range) => range.empty)
      .map((range) => state.doc.lineAt(range.from).number),
  );
  const protectedRanges = [
    frontMatterSource(state),
    ...previewSources(state).blocks,
    ...documentFootnotes(state).definitionList,
  ];
  const entries: { from: number; insert: string; taskEnd: number | null }[] = [];
  for (const number of lines) {
    const { line, indent, range, item, marker, bodyStart } = getListLine(state, number, tree);
    if (protectedRanges.some((entry) => entry && entry.from <= line.to && line.from < entry.to))
      continue;
    if (item && !marker) continue;
    if (marker) {
      const firstBlock = item?.getChild("ListMark")?.nextSibling;
      if (bodyStart < line.to && firstBlock?.name !== "Paragraph" && firstBlock?.name !== "Task")
        continue;
      if (bodyStart === line.to && bodyStart - range.from - marker.length > 4) continue;
    } else if (line.text.trim()) {
      if (line.text.trim().toLowerCase() === "[toc]") continue;
      if (enclosingNode(state, range, ["Paragraph"], tree)?.parent?.name !== "Document") continue;
    } else if (
      !carets.has(number) ||
      !/^ {0,3}$/.test(indent) ||
      tree.resolveInner(line.from, -1).name !== "Document"
    ) {
      continue;
    }

    const task = item?.getChild("Task")?.getChild("TaskMarker");
    const taskEnd =
      task?.from === bodyStart
        ? task.to + (/^[ \t]*/.exec(state.sliceDoc(task.to, line.to))?.[0].length ?? 0)
        : null;
    const prefix = !marker ? "- " : bodyStart === range.from + marker.length ? " " : "";
    entries.push({ from: bodyStart, insert: prefix + "[ ] ", taskEnd });
  }
  if (!entries.length) return false;

  const remove = entries.every(({ taskEnd }) => taskEnd !== null);
  const changes = entries.flatMap<ChangeSpec>(({ from, insert, taskEnd }) => {
    if (taskEnd === null) return [{ from, insert }];
    return remove ? [{ from, to: taskEnd }] : [];
  });
  dispatchLineChanges(view, changes);
  return true;
}

function listItemAtLine(state: EditorState, tree: Tree, number: number) {
  const line = state.doc.line(number);
  const offset = line.text.search(/[^ \t]/);
  if (offset < 0) return null;

  // Resolve at the start of the content, including the marker of an empty item.
  let node: SyntaxNode | null = tree.resolveInner(line.from + offset, 1);
  while (node) {
    if (node.name === "ListItem") return node;
    if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "Table") break;
    node = node.parent;
  }
  return null;
}

function readListItem(state: EditorState, item: SyntaxNode) {
  const mark = item.getChild("ListMark");
  if (!mark) return null;
  const line = state.doc.lineAt(mark.from);
  const before = state.sliceDoc(line.from, mark.from);
  if (/[^ \t]/.test(before)) return null;
  const marker = state.sliceDoc(mark.from, mark.to);
  const column = countColumn(before, markdownTabSize);
  const spacing = /^[ \t]*/.exec(state.sliceDoc(mark.to, line.to))![0];
  const spacingWidth =
    countColumn(before + marker + spacing, markdownTabSize) - column - marker.length;
  // No content or five or more spaces after a marker means a one-column separator.
  const bodyIndent = spacingWidth > 4 || mark.to + spacing.length === line.to ? 1 : spacingWidth;
  return { item, line, mark, marker, column, spacing, spacingWidth, bodyIndent };
}

type ListItem = NonNullable<ReturnType<typeof readListItem>>;

function selectedListItems(state: EditorState, tree: Tree, lines: readonly number[]) {
  const selected = new Map<number, ListItem>();
  for (const number of lines) {
    const item = listItemAtLine(state, tree, number);
    const entry = item && readListItem(state, item);
    if (entry) selected.set(entry.mark.from, entry);
  }
  return selected;
}

function listSibling(node: SyntaxNode, direction: "previous" | "next") {
  const side = direction === "previous" ? "prevSibling" : "nextSibling";
  let sibling = node[side];
  while (sibling && sibling.name !== "ListItem") sibling = sibling[side];
  return sibling;
}

function orderedValue(marker: string) {
  return Number.parseInt(marker, 10);
}

function markerWithNumber(marker: string, number: number) {
  return Number.isNaN(orderedValue(marker))
    ? marker
    : `${number > 999_999_999 ? 1 : number}${marker.at(-1)}`;
}

function shiftListItem(
  state: EditorState,
  entry: ListItem,
  column: number,
  marker: string,
  changes: ChangeSpec[],
) {
  const { line, mark, item, spacing, spacingWidth } = entry;
  if (column !== entry.column) {
    changes.push({ from: line.from, to: mark.from, insert: " ".repeat(column) });
  }
  if (marker !== entry.marker) {
    changes.push({ from: mark.from, to: mark.to, insert: marker });
  }
  if (spacing.includes("\t") && column + marker.length !== entry.column + entry.marker.length) {
    changes.push({ from: mark.to, to: mark.to + spacing.length, insert: " ".repeat(spacingWidth) });
  }

  const previousBody = entry.column + entry.marker.length + entry.bodyIndent;
  const nextBody = column + marker.length + entry.bodyIndent;
  if (previousBody === nextBody) return;
  for (let position = line.to + 1; position < item.to;) {
    const continuation = state.doc.lineAt(position);
    position = continuation.to + 1;
    if (!continuation.text.trim()) continue;
    const indent = /^[ \t]*/.exec(continuation.text)![0];
    const extra = Math.max(0, countColumn(indent, markdownTabSize) - previousBody);
    changes.push({
      from: continuation.from,
      to: continuation.from + indent.length,
      insert: " ".repeat(nextBody + extra),
    });
  }
}

function changeListIndent(view: Parameters<Command>[0], increase: boolean) {
  const { state } = view;
  if (state.readOnly || view.compositionStarted) return false;
  const lines = selectedLineNumbers(state);
  const end = state.doc.line(lines.at(-1)!).to;
  const started = performance.now();
  let tree = syntaxTree(state);
  if (tree.length < end) {
    const parsed = ensureSyntaxTree(state, Math.max(end, view.viewport.to), listParseBudgetMs);
    // Indentation without list structure could only move whitespace, leaving the wrong marker.
    if (!parsed) return true;
    tree = parsed;
  }
  let selected = selectedListItems(state, tree, lines);
  if (!selected.size) return false;

  if (tree.length < state.doc.length) {
    const lastItemEnd = [...selected.values()].reduce((end, { item }) => Math.max(end, item.to), 0);
    if (!state.sliceDoc(lastItemEnd, tree.length).trim()) {
      // The partial tree may have ended inside an item that has unparsed continuation lines.
      const remaining = listParseBudgetMs - (performance.now() - started);
      const parsed = remaining > 0 && ensureSyntaxTree(state, state.doc.length, remaining);
      if (!parsed) return true;
      selected = selectedListItems(state, parsed, lines);
      if (!selected.size) return false;
    }
  }

  const selectedItems = new Set([...selected.values()].map(({ item }) => item.from));
  // Moving a parent already moves its children, even if they are also selected.
  const entries = [...selected.values()].filter(({ item }) => {
    for (let parent = item.parent; parent; parent = parent.parent) {
      if (parent.name === "ListItem" && selectedItems.has(parent.from)) return false;
    }
    return true;
  });
  const changes: ChangeSpec[] = [];
  for (let index = 0; index < entries.length;) {
    const first = entries[index++]!;
    const group = [first];
    // A contiguous selection becomes siblings at its new level.
    while (
      index < entries.length &&
      listSibling(group.at(-1)!.item, "next")?.from === entries[index]!.item.from
    ) {
      group.push(entries[index++]!);
    }

    const target = increase ? listSibling(first.item, "previous") : first.item.parent?.parent;
    const parent = target?.name === "ListItem" ? readListItem(state, target) : null;
    if (!parent) continue;

    if (increase) {
      const nested = parent.item.lastChild;
      const lastChild =
        nested?.name === first.item.parent?.name ? nested?.getChild("ListItem") : null;
      let previous = lastChild;
      for (
        let next = previous && listSibling(previous, "next");
        next;
        next = listSibling(next, "next")
      ) {
        previous = next;
      }
      const previousEntry = previous && readListItem(state, previous);
      const compatible =
        previousEntry?.marker.at(-1) === first.marker.at(-1) ? previousEntry : null;
      const column = compatible?.column ?? parent.column + parent.marker.length + parent.bodyIndent;
      const start = compatible ? orderedValue(compatible.marker) + 1 : 1;
      group.forEach((entry, offset) => {
        shiftListItem(
          state,
          entry,
          column,
          markerWithNumber(entry.marker, start + offset),
          changes,
        );
      });
    } else {
      const parentNumber = orderedValue(parent.marker);
      group.forEach((entry, offset) => {
        const marker =
          Number.isNaN(parentNumber) || Number.isNaN(orderedValue(entry.marker))
            ? markerWithNumber(entry.marker, offset + 1)
            : markerWithNumber(parent.marker, parentNumber + offset + 1);
        shiftListItem(state, entry, parent.column, marker, changes);
      });
    }
  }
  dispatchLineChanges(view, changes);
  return true;
}

export const toggleQuote: Command = (view) => {
  const { state } = view;
  if (state.readOnly || view.compositionStarted) return false;

  const lines = selectedLineNumbers(state)
    .map((number) => state.doc.line(number))
    .filter(
      (line) =>
        !enclosingNode(state, EditorSelection.range(line.from, line.to), [
          "FencedCode",
          "CodeBlock",
          "Table",
        ]),
    );
  const quoteMark = /^( {0,3})>[ \t]?/;
  const remove = lines.every((line) => quoteMark.test(line.text));
  const changes: ChangeSpec[] = [];
  for (const line of lines) {
    const marker = quoteMark.exec(line.text);
    if (remove && marker) {
      changes.push({
        from: line.from + (marker[1]?.length ?? 0),
        to: line.from + marker[0].length,
      });
    } else if (!marker) {
      changes.push({ from: line.from, insert: "> " });
    }
  }
  dispatchLineChanges(view, changes);
  return true;
};

const insertTable = (view: EditorView, columns: number, rows: number) =>
  editRanges((state, range) => {
    if (!range.empty || enclosingNode(state, range, [...structuralBlocks, "ListItem"]))
      return { range };
    const line = state.doc.lineAt(range.from);
    const empty = !line.text.trim();
    const previousBlank = line.number === 1 || !state.doc.line(line.number - 1).text.trim();
    const nextBlank =
      line.number === state.doc.lines || !state.doc.line(line.number + 1).text.trim();
    const prefix = empty ? (previousBlank ? "" : "\n") : "\n\n";
    const suffix = nextBlank ? "\n" : "\n\n";
    const from = empty ? line.from : line.to;
    const to = line.to;
    const headers = Array.from({ length: columns }, (_, index) => "列 " + (index + 1));
    const header = headers[0]!;
    if (state.selection.ranges.length === 1 && state.facet(inlineClipboardMode)) {
      focusInsertedTable(view, from + prefix.length, 0, header.length);
    }
    const table = [
      serializeRow(headers),
      serializeRow(Array.from({ length: columns }, () => "---")),
      ...Array.from({ length: rows }, () =>
        serializeRow(Array.from({ length: columns }, () => "")),
      ),
    ].join("\n");
    return {
      changes: {
        from,
        to,
        insert: prefix + table + suffix,
      },
      range: EditorSelection.range(
        from + prefix.length + 2,
        from + prefix.length + 2 + header.length,
      ),
    };
  });

export const markdownEditorCommands = {
  bold: editRanges(inlineEdits.bold),
  italic: editRanges(inlineEdits.italic),
  strike: editRanges(inlineEdits.strike),
  highlight: editRanges(inlineEdits.highlight),
  subscript: editRanges(inlineEdits.subscript),
  superscript: editRanges(inlineEdits.superscript),
  underline: editRanges(inlineEdits.underline),
  clearFormat,
  code: editRanges(inlineEdits.code),
  orderedList: toggleList(true),
  bulletList: toggleList(false),
  taskList: toggleTaskList,
  taskStatus: toggleTaskStatus,
  link: editRanges(inlineEdits.link),
  codeBlock: insertCodeFence,
  table(view: EditorView) {
    const { state } = view;
    if (
      state.selection.ranges.some(
        (range) => !range.empty || enclosingNode(state, range, [...structuralBlocks, "ListItem"]),
      )
    )
      return false;
    return openTableInsertDialog(view, (columns, rows) => insertTable(view, columns, rows)(view));
  },
} satisfies Record<string, Command>;

export const markdownEditingShortcuts: readonly KeyBinding[] = [
  { key: "Mod-Shift-k", run: markdownEditorCommands.codeBlock },
  { key: "Mod-Shift-[", run: markdownEditorCommands.orderedList },
  { key: "Mod-Shift-]", run: markdownEditorCommands.bulletList },
  { key: "Mod-Shift-x", run: markdownEditorCommands.taskList },
  { key: "Mod-[", run: (view) => changeListIndent(view, true) || indentMore(view) },
  { key: "Mod-]", run: (view) => changeListIndent(view, false) || indentLess(view) },
  {
    key: "Tab",
    run: (view) => changeListIndent(view, true),
    shift: (view) => changeListIndent(view, false),
  },
  { key: "Mod-l", run: selectLine },
  { key: "Mod-Shift-q", run: toggleQuote },
  { key: "Mod-=", run: changeHeadings({ step: 1 }) },
  { key: "Mod--", run: changeHeadings({ step: -1 }) },
  ...Array.from({ length: 7 }, (_, level) => ({ key: "Mod-" + level, run: setHeading(level) })),
];

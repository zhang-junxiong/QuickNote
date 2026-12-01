import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  ChangeSet,
  EditorSelection,
  Prec,
  Text,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { keepsUneditedStyles, styledDeletionRange } from "./clear-format";
import { quicknoteMarkdownParser } from "./markdown-extensions";

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export function isSelectBlockShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.ctrlKey &&
    event.altKey &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.getModifierState("AltGraph") &&
    event.key.toLowerCase() === "p"
  );
}

export function wordAt(text: string, caret: number, tree?: Tree, offset = 0) {
  const words = wordSegmenter.segment(text);
  for (const position of [caret, caret - 1]) {
    const word = words.containing(position);
    if (!word?.isWordLike) continue;
    let from = offset + word.index;
    let to = from + word.segment.length;
    if (word.segment.startsWith("_") || word.segment.endsWith("_")) {
      // Underscores inside identifiers are part of the word. Only exclude parsed style marks.
      (tree ?? quicknoteMarkdownParser.parse(text)).iterate({
        from,
        to,
        enter({ name, from: start, to: end }) {
          if (name !== "EmphasisMark") return;
          if (start <= from && from < end) from = end;
          if (start < to && to <= end) to = start;
        },
      });
    }
    if (from < to && from <= caret + offset && caret + offset <= to)
      return { from: from - offset, to: to - offset };
  }
  return null;
}

export function cellWordDeletion(value: string, word: { from: number; to: number }) {
  const doc = Text.of(value.split("\n"));
  const tree = quicknoteMarkdownParser.parse(value);
  const deletion = styledDeletionRange(value, tree, word);
  const changes = ChangeSet.of(deletion, doc.length);
  return keepsUneditedStyles(doc, tree, changes) ? deletion : null;
}

function selectedWord(state: EditorState, range: SelectionRange, tree: Tree): SelectionRange {
  if (!range.empty) return range;
  const line = state.doc.lineAt(range.head);
  const word = wordAt(line.text, range.head - line.from, tree, line.from);
  return word ? EditorSelection.range(line.from + word.from, line.from + word.to) : range;
}

function selectWord(view: EditorView) {
  const { state } = view;
  const tree = syntaxTree(state);
  const selection = EditorSelection.create(
    state.selection.ranges.map((range) => selectedWord(state, range, tree)),
    state.selection.mainIndex,
  );
  view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
}

function deleteWord(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return;
  const source = state.doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  const transaction = state.changeByRange((range) => {
    const word = selectedWord(state, range, tree);
    if (word.empty) return { range };
    const { from, to } = styledDeletionRange(source, tree, word);
    return { changes: { from, to }, range: EditorSelection.cursor(from) };
  });
  if (transaction.changes.empty || !keepsUneditedStyles(state.doc, tree, transaction.changes))
    return;
  view.dispatch({
    ...transaction,
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "delete",
  });
}

export const selectionShortcuts = Prec.high(
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (
        event.target !== view.contentDOM ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        view.compositionStarted ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey)
      )
        return false;

      const key = event.key.toLowerCase();
      if (key === "d") {
        // Use the Shift modifier even when Caps Lock produces a lowercase key.
        if (event.shiftKey) deleteWord(view);
        else selectWord(view);
        return true;
      }
      if (key !== "j" || event.shiftKey) return false;
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }),
        userEvent: "select",
      });
      return true;
    },
  }),
);

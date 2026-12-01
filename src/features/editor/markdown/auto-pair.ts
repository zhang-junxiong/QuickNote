import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { scriptEscapePattern } from "./clear-format";
import { frontMatterSource } from "./front-matter";
import { previewSources } from "./structured-preview";

export interface EditorAutoPair {
  brackets: boolean;
  markdown: boolean;
}

interface Markers {
  open: string;
  close: string;
  markdown: boolean;
  selectionOnly?: boolean;
}

interface Pair extends Markers {
  from: number;
  closingFrom: number;
}

const brackets: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
  "'": "'",
};
const markdownMarks: Readonly<Record<string, string>> = {
  "*": "*",
  _: "_",
  "`": "`",
  $: "$",
  "~": "~~",
  "=": "==",
  "^": "^",
};
const selectionOnly = new Set(["~", "=", "^"]);
const repeatable = new Set(["*", "_", "`"]);
const literalNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "Autolink",
  "URL",
  "LinkTitle",
  "LinkReference",
  "Table",
]);
const afterOpening = /^[\s)\]}:;>,.!?，。！？；：、）】]/u;
const wordEnd = /[\p{L}\p{N}\p{M}]$/u;
const blockPrefix = /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?$/;
const maxTrackedPairs = 128;

function mapPair(pair: Pair, changes: ChangeDesc): Pair | undefined {
  let touched = false;
  changes.iterChangedRanges((from, to) => {
    touched ||=
      (from < pair.from + pair.open.length && to > pair.from) ||
      (from < pair.closingFrom + pair.close.length && to > pair.closingFrom);
  });
  if (touched) return undefined;
  return {
    ...pair,
    from: changes.mapPos(pair.from, 1),
    closingFrom: changes.mapPos(pair.closingFrom, 1),
  };
}

const addPair = StateEffect.define<Pair>({ map: mapPair });
const trackedPairs = StateField.define<readonly Pair[]>({
  create: () => [],
  update(pairs, transaction) {
    const added = transaction.effects.filter((effect) => effect.is(addPair));
    if (!transaction.docChanged && !added.length) return pairs;
    const next = transaction.docChanged
      ? pairs.flatMap((pair) => mapPair(pair, transaction.changes) ?? [])
      : [...pairs];
    for (const effect of added) next.push(effect.value);
    return next.slice(-maxTrackedPairs);
  },
});

function markersFor(character: string, settings: EditorAutoPair): Markers | undefined {
  const close = settings.brackets ? brackets[character] : undefined;
  if (close) return { open: character, close, markdown: false };
  const marker = settings.markdown ? markdownMarks[character] : undefined;
  return marker
    ? { open: marker, close: marker, markdown: true, selectionOnly: selectionOnly.has(character) }
    : undefined;
}

function insideLiteralNode(tree: Tree, position: number, bias: -1 | 1) {
  for (let node = tree.resolve(position, bias); node.parent; node = node.parent) {
    if (
      literalNodes.has(node.name) &&
      (position < node.to ||
        node.name === "CodeBlock" ||
        (node.name === "FencedCode" && node.getChildren("CodeMark").length < 2))
    )
      return true;
  }
  return false;
}

function markdownLiteral(state: EditorState, tree: Tree, position: number, pairs: readonly Pair[]) {
  const header = frontMatterSource(state);
  if ((header && position <= header.to) || insideLiteralNode(tree, position, -1)) return true;
  if (
    pairs.some(
      (pair) =>
        (pair.open.startsWith("`") || pair.open === "$") &&
        pair.from + pair.open.length <= position &&
        position <= pair.closingFrom,
    )
  )
    return true;
  const { inline, blocks } = previewSources(state);
  if (
    inline.some((range) => range.from < position && position < range.to) ||
    blocks.some((range) => range.from <= position && position <= range.to)
  )
    return true;
  // A newly typed display-math opener has no preview range until its closing line exists.
  const currentLine = state.doc.lineAt(position).number;
  const earliestLine = Math.max(1, currentLine - 64);
  for (let number = currentLine - 1; number >= earliestLine; number -= 1) {
    const line = state.doc.line(number);
    if (!line.text.trim()) break;
    if (/^ {0,3}\$\$[ \t]*$/u.test(line.text) && !insideLiteralNode(tree, line.from, 1)) {
      return !blocks.some((range) => range.kind === "math" && range.to === line.to);
    }
  }
  return false;
}

type RangeEdit = ReturnType<Parameters<EditorState["changeByRange"]>[0]>;

function wrapRange(
  state: EditorState,
  range: SelectionRange,
  markers: Markers,
): RangeEdit | undefined {
  let { from, to } = range;
  let { open, close } = markers;
  let body = state.sliceDoc(from, to);
  if (markers.markdown && !range.empty) {
    if (!body.trim() || body.includes("\n")) return undefined;
    if (open !== "`") {
      from += body.length - body.trimStart().length;
      to -= body.length - body.trimEnd().length;
      body = state.sliceDoc(from, to);
    }
    const escapes = scriptEscapePattern(open);
    if (escapes) {
      body = body.replace(
        escapes,
        (_match, slashes: string, character: string) =>
          "\\".repeat(slashes.length * 2 + 1) + character,
      );
    }
    if (open === "`") {
      const size = [...body.matchAll(/`+/g)].reduce(
        (max, match) => Math.max(max, match[0].length + 1),
        1,
      );
      open = close = "`".repeat(size);
    }
  }
  const padding = open.startsWith("`") && /(^`|`$|^ .* $)/u.test(body) ? " " : "";
  const inner = from + open.length + padding.length;
  const end = inner + body.length;
  return {
    changes: { from, to, insert: open + padding + body + padding + close },
    range:
      range.anchor <= range.head
        ? EditorSelection.range(inner, end)
        : EditorSelection.range(end, inner),
    effects: addPair.of({ ...markers, open, close, from, closingFrom: end + padding.length }),
  };
}

function editRange(
  state: EditorState,
  range: SelectionRange,
  character: string,
  markers: Markers | undefined,
  enabledPairs: readonly Pair[],
  tree: Tree | null,
): RangeEdit | undefined {
  const { from, to } = range;
  const line = state.doc.lineAt(from);
  const prefix = state.sliceDoc(line.from, from);
  if ((prefix.match(/\\+$/u)?.[0].length ?? 0) % 2) return undefined;

  const surrounded = enabledPairs.find(
    (pair) => pair.from + pair.open.length === from && pair.closingFrom === to,
  );
  if (surrounded?.open === character && repeatable.has(character)) {
    const open = character.repeat(2);
    return {
      changes: [
        { from: surrounded.from, to: from, insert: open },
        { from: to, to: to + surrounded.close.length, insert: open },
      ],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
      effects: addPair.of({ ...surrounded, open, close: open, closingFrom: to + 1 }),
    };
  }
  if (range.empty) {
    const closer = enabledPairs.find(
      (pair) => pair.closingFrom <= from && pair.close[from - pair.closingFrom] === character,
    );
    if (closer) return { range: EditorSelection.cursor(from + 1) };
    if (surrounded?.open === "$" && /^[0-9]$/u.test(character)) {
      return {
        changes: { from, to: from + surrounded.close.length, insert: character },
        range: EditorSelection.cursor(from + 1),
      };
    }
  }

  if (!markers) return undefined;
  if (markers.markdown && (!tree || markdownLiteral(state, tree, from, enabledPairs))) {
    return undefined;
  }
  if (range.empty) {
    if (markers.selectionOnly || prefix.endsWith(character)) return undefined;
    const next = state.sliceDoc(to, to + 1);
    if (next && !afterOpening.test(next)) return undefined;
    if ((markers.markdown || character === "'" || character === '"') && wordEnd.test(prefix)) {
      return undefined;
    }
    if (markers.markdown && blockPrefix.test(prefix)) return undefined;
  }
  return wrapRange(state, range, markers);
}

export function editorAutoPair(settings: EditorAutoPair): Extension {
  if (!settings.brackets && !settings.markdown) return [];
  const enabledPairs = (state: EditorState) =>
    state
      .field(trackedPairs)
      .filter((pair) => (pair.markdown ? settings.markdown : settings.brackets));
  return [
    trackedPairs,
    EditorView.inputHandler.of((view, from, to, character, defaultInsert) => {
      const { state } = view;
      const main = state.selection.main;
      if (
        state.readOnly ||
        view.compositionStarted ||
        character.length !== 1 ||
        from !== main.from ||
        to !== main.to
      )
        return false;
      const markers = markersFor(character, settings);
      const pairs = enabledPairs(state);
      if (
        !markers &&
        !pairs.some(
          (pair) =>
            pair.close.includes(character) || (pair.open === "$" && /^[0-9]$/u.test(character)),
        )
      )
        return false;
      const incoming = defaultInsert();
      if (!incoming.isUserEvent("input.type") || incoming.isUserEvent("input.type.compose"))
        return false;
      let tree: Tree | null = null;
      if (markers?.markdown) {
        const lastPosition = state.selection.ranges.at(-1)!.to;
        const syntax = syntaxTree(state);
        tree = syntax.length >= lastPosition ? syntax : ensureSyntaxTree(state, lastPosition, 8);
      }
      let handled = false;
      const edits = state.changeByRange((range) => {
        const edit = editRange(state, range, character, markers, pairs, tree);
        handled ||= Boolean(edit);
        return (
          edit ?? {
            changes: { from: range.from, to: range.to, insert: character },
            range: EditorSelection.cursor(range.from + 1),
          }
        );
      });
      if (!handled) return false;
      view.dispatch({
        ...edits,
        annotations: edits.changes.empty
          ? Transaction.addToHistory.of(false)
          : isolateHistory.of("full"),
        userEvent: "input.type",
        scrollIntoView: true,
      });
      return true;
    }),
    Prec.high(
      keymap.of([
        {
          key: "Backspace",
          run(view) {
            const { state } = view;
            if (state.readOnly || view.compositionStarted) return false;
            const pairs = enabledPairs(state);
            let unpaired = false;
            const edits = state.changeByRange((range) => {
              const pair = pairs.find(
                (item) =>
                  range.empty &&
                  item.from + item.open.length === range.from &&
                  item.closingFrom === range.from,
              );
              if (!pair) {
                unpaired = true;
                return { range };
              }
              return {
                changes: { from: pair.from, to: pair.closingFrom + pair.close.length },
                range: EditorSelection.cursor(pair.from),
              };
            });
            if (unpaired) return false;
            view.dispatch({
              ...edits,
              annotations: isolateHistory.of("full"),
              userEvent: "delete.backward",
              scrollIntoView: true,
            });
            return true;
          },
        },
      ]),
    ),
  ];
}

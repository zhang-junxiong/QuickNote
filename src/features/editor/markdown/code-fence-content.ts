import { syntaxTree } from "@codemirror/language";
import { ChangeSet, EditorState, type ChangeSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { frontMatterSource } from "./front-matter";

export function fencedCodeAt(state: EditorState, position: number): SyntaxNode | null {
  if (position < (frontMatterSource(state)?.nextLineFrom ?? 0) || position > state.doc.length)
    return null;
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolve(position, side);
    while (node && node.name !== "FencedCode") node = node.parent;
    if (!node || position < node.from || position > node.to) continue;
    const [open, close] = node.getChildren("CodeMark");
    if (open && (close || node.to < tree.length || tree.length === state.doc.length)) return node;
  }
  return null;
}

function selectedFenceBody(state: EditorState) {
  if (state.selection.ranges.length !== 1) return null;
  const { from, to } = state.selection.main;
  const fence = fencedCodeAt(state, from);
  const segments = fence?.getChildren("CodeText") ?? [];
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last || from < first.from || to > last.to) return null;
  return { segments, from: first.from, to: last.to };
}

export function selectFencedCodeBody(view: EditorView, repeat: boolean): boolean {
  const body = selectedFenceBody(view.state);
  if (!body) return false;
  const { from, to } = view.state.selection.main;
  // Holding the key keeps the code selected. A second distinct press selects the document.
  if (from === body.from && to === body.to) return repeat;
  view.dispatch({ selection: { anchor: body.from, head: body.to }, userEvent: "select" });
  return true;
}

function codeText(state: EditorState, segments: readonly SyntaxNode[]): string {
  return segments.map(({ from, to }) => state.sliceDoc(from, to)).join("");
}

function wholeSelectedFenceBody(state: EditorState) {
  const body = selectedFenceBody(state);
  const { from, to } = state.selection.main;
  return body?.from === from && body.to === to ? body : null;
}

export function selectedFencedCodeText(state: EditorState): string | null {
  const body = wholeSelectedFenceBody(state);
  return body ? codeText(state, body.segments) : null;
}

export const keepFencedCodeContainerOnPaste = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged || !transaction.isUserEvent("input.paste")) return transaction;
  const state = transaction.startState;
  const body = wholeSelectedFenceBody(state);
  if (!body) return transaction;
  const prefix = state.sliceDoc(state.doc.lineAt(body.from).from, body.from);
  if (!/^[>\t ]+$/.test(prefix)) return transaction;

  // The source range includes intervening container markers. Restore the prefix
  // on new lines so the replacement remains inside the same quote or list item.
  const prefixes: ChangeSpec[] = [];
  let count = 0;
  transaction.changes.iterChanges((from, to, insertedFrom, _insertedTo, inserted) => {
    count += 1;
    if (from !== body.from || to !== body.to) return;
    for (let line = 2; line <= inserted.lines; line += 1) {
      prefixes.push({ from: insertedFrom + inserted.line(line).from, insert: prefix });
    }
  });
  if (count !== 1 || !prefixes.length) return transaction;
  const changes = ChangeSet.of(prefixes, transaction.newDoc.length);
  return [
    transaction,
    { changes, selection: transaction.newSelection.map(changes, 1), sequential: true },
  ];
});

export async function copyFencedCode(view: EditorView, fence: SyntaxNode): Promise<void> {
  const clipboard = view.dom.ownerDocument.defaultView?.navigator.clipboard;
  if (!clipboard) throw new Error("Clipboard unavailable");
  await clipboard.writeText(codeText(view.state, fence.getChildren("CodeText")));
}

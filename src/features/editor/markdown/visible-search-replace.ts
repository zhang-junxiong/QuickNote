import { ChangeSet, type EditorState, type Text } from "@codemirror/state";
import type { SyntaxNode, Tree, TreeCursor } from "@lezer/common";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { encodePlainMarkdownText } from "./plain-text-paste";
import { encodeTablePipes } from "./table-model";
import { visibleSearchDocument, type VisibleMatch } from "./visible-search-text";

const matchLimit = 10_000;
const insertionLimit = 1024 * 1024;
const protectedInlineNodes = new Set(["InlineCode", "Autolink", "URL"]);

type Edit = { from: number; to: number; insert: string };

function splitsSurrogate(text: Text, pos: number) {
  return (
    pos > 0 &&
    pos < text.length &&
    (text.sliceString(pos - 1, pos + 1).codePointAt(0) ?? 0) > 0xffff
  );
}

function nextStructure(cursor: TreeCursor) {
  while (cursor.next()) {
    // Literal escaping can introduce or remove these leaves. Delimiters and
    // block/inline structures around the affected text must still match.
    if (cursor.name !== "Escape" && cursor.name !== "Entity") return true;
  }
  return false;
}

function canReplaceSource(tree: Tree, from: number) {
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (protectedInlineNodes.has(node.name)) return false;
  }
  return true;
}

function keepsStructure(before: Tree, after: Text, changes: ChangeSet) {
  const edits: { from: number; to: number; start: number; end: number }[] = [];
  changes.iterChangedRanges((from, to, start, end) => edits.push({ from, to, start, end }), true);
  const mapped = (previous: number, current: number) => {
    // Node boundaries need not arrive in source order, since enclosing nodes
    // are visited first. Avoid scanning the whole changeset for each boundary.
    let lower = 0;
    let upper = edits.length;
    while (lower < upper) {
      const middle = (lower + upper) >>> 1;
      if (edits[middle]!.from <= previous) lower = middle + 1;
      else upper = middle;
    }
    const edit = edits[lower - 1];
    if (!edit) return current === previous;
    if (previous === edit.from) return current === edit.start;
    if (previous < edit.to) return false;
    return current === previous + edit.end - edit.to;
  };
  const original = before.cursor();
  const replaced = quicknoteMarkdownParser.parse(after.toString()).cursor();
  while (nextStructure(original)) {
    if (
      !nextStructure(replaced) ||
      original.name !== replaced.name ||
      !mapped(original.from, replaced.from) ||
      !mapped(original.to, replaced.to)
    ) {
      return false;
    }
  }
  return !nextStructure(replaced);
}

/** Validate every visible hit before planning a single atomic source transaction. */
export function prepareVisibleSearchReplacements(
  state: EditorState,
  matches: readonly VisibleMatch[],
  replacementText: string,
) {
  if (
    state.readOnly ||
    !matches.length ||
    matches.length > matchLimit ||
    replacementText.length > insertionLimit ||
    /[\r\n\0\uD800-\uDFFF]/u.test(replacementText)
  ) {
    return null;
  }

  const projection = visibleSearchDocument(state);
  const original = quicknoteMarkdownParser.parse(state.doc.toString());
  const body = encodePlainMarkdownText(replacementText);
  const table = encodeTablePipes(body);
  const edits: Edit[] = [];
  const visibleEdits: Edit[] = [];
  let inserted = 0;
  let previousSource = 0;
  let previousVisible = 0;
  for (const match of matches) {
    const { visibleFrom, visibleTo } = match;
    if (visibleFrom < previousVisible || visibleTo <= visibleFrom) return null;
    const current = projection.mapMatch(visibleFrom, visibleTo);
    if (
      !current?.replaceable ||
      current.context === "literal" ||
      current.context !== match.context ||
      current.from !== match.from ||
      current.to !== match.to ||
      current.parts.length !== 1 ||
      current.parts[0]?.from !== current.from ||
      current.parts[0]?.to !== current.to ||
      current.from < previousSource ||
      !canReplaceSource(original, current.from) ||
      splitsSurrogate(projection.text, visibleFrom) ||
      splitsSurrogate(projection.text, visibleTo)
    ) {
      return null;
    }
    previousSource = current.to;
    previousVisible = visibleTo;
    if (projection.text.sliceString(visibleFrom, visibleTo) === replacementText) continue;

    const insert = current.context === "table" ? table : body;
    inserted += insert.length;
    if (inserted > insertionLimit) return null;
    edits.push({ from: current.from, to: current.to, insert });
    visibleEdits.push({ from: visibleFrom, to: visibleTo, insert: replacementText });
  }
  if (!edits.length) {
    return {
      changes: state.changes([]),
      nextState: state,
      count: 0,
      resume: previousVisible,
      wrapBefore: matches[0]!.visibleFrom,
    };
  }

  const changes = state.changes(edits);
  const nextState = state.update({ changes }).state;
  if (!nextState.doc.eq(changes.apply(state.doc))) return null;
  const visibleChanges = ChangeSet.of(visibleEdits, projection.text.length);
  const expected = visibleChanges.apply(projection.text);
  if (
    !visibleSearchDocument(nextState).text.eq(expected) ||
    !keepsStructure(original, nextState.doc, changes)
  ) {
    return null;
  }

  const first = visibleEdits[0]!;
  const last = visibleEdits[visibleEdits.length - 1]!;
  return {
    changes,
    nextState,
    count: edits.length,
    resume: visibleChanges.mapPos(last.to, 1),
    wrapBefore: visibleChanges.mapPos(first.from, -1),
  };
}

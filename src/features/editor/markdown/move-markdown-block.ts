import { isolateHistory } from "@codemirror/commands";
import { DocInput } from "@codemirror/language";
import {
  ChangeSet,
  EditorSelection,
  Text,
  countColumn,
  type ChangeSpec,
  type EditorState,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { TreeFragment, type SyntaxNode, type Tree } from "@lezer/common";
import { scanFootnotes } from "./footnote-syntax";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath } from "./math-syntax";
import {
  isOpenDisplayMathBefore,
  isParagraphMetadataAt,
  planBlockParagraph,
} from "./paragraph-placement";

type Direction = -1 | 1;
const parsedDocuments = new WeakMap<Text, Tree>();

function parsedDocument(doc: Text) {
  const tree = parsedDocuments.get(doc) ?? quicknoteMarkdownParser.parse(new DocInput(doc));
  parsedDocuments.set(doc, tree);
  return tree;
}

function enclosingBlock(tree: Tree, position: number, side: -1 | 1): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(position, side); node; node = node.parent) {
    if (node.name === "ListItem" || node.parent?.name === "Document") return node;
  }
  return null;
}

function blockAt(doc: Text, tree: Tree, position: number): SyntaxNode | null {
  const line = doc.lineAt(position);
  const first = line.text.search(/[^ \t]/);
  const end = line.text.trimEnd().length;
  const offset =
    first < 0 ? position - line.from : Math.max(first, Math.min(end, position - line.from));
  const side = first < 0 || offset === end ? -1 : 1;
  return enclosingBlock(tree, line.from + offset, side);
}

function children(parent: SyntaxNode) {
  const result = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) result.push(node);
  return result;
}

function units(parent: SyntaxNode) {
  return parent.name === "Document" ? children(parent) : parent.getChildren("ListItem");
}

function lineSpan(doc: Text, node: SyntaxNode) {
  let from = doc.lineAt(node.from).from;
  // A UTF-8 BOM belongs to the file rather than to the first block.
  if (!from && doc.sliceString(0, 1) === "\uFEFF") from = 1;
  return { from, to: doc.lineAt(node.to - 1).to };
}

function sameNode(left: SyntaxNode, right: SyntaxNode | null) {
  return (
    right !== null && left.type === right.type && left.from === right.from && left.to === right.to
  );
}

function markerOf(doc: Text, node: SyntaxNode) {
  const mark = node.getChild("ListMark");
  return mark ? doc.sliceString(mark.from, mark.to) : "";
}

function movePart(doc: Text, node: SyntaxNode, marker: string) {
  const { from, to } = lineSpan(doc, node);
  const original = doc.slice(from, to);
  const mark = marker ? node.getChild("ListMark") : null;
  const changes: ChangeSpec[] = [];
  if (mark && marker !== markerOf(doc, node)) {
    const originalWidth = mark.to - mark.from;
    const shift = marker.length - originalWidth;
    changes.push({ from: mark.from - from, to: mark.to - from, insert: marker });
    const prefix = doc.sliceString(from, mark.from);
    if (shift && /^[ \t]*$/.test(prefix)) {
      const firstLineEnd = doc.lineAt(mark.from).to;
      const spacing = /^[ \t]*/.exec(doc.sliceString(mark.to, firstLineEnd))![0];
      const markEnd = countColumn(prefix, 4) + originalWidth;
      const spacingWidth = countColumn(prefix + markerOf(doc, node) + spacing, 4) - markEnd;
      if (spacing.includes("\t")) {
        changes.push({
          from: mark.to - from,
          to: mark.to + spacing.length - from,
          insert: " ".repeat(spacingWidth),
        });
      }
      const bodyColumn =
        markEnd +
        (spacingWidth > 4 || mark.to + spacing.length === firstLineEnd ? 1 : spacingWidth);
      for (let position = firstLineEnd + 1; position < to;) {
        const line = doc.lineAt(position);
        position = line.to + 1;
        if (!line.text.trim()) continue;
        const indent = /^[ \t]*/.exec(line.text)![0];
        const width = countColumn(indent, 4);
        if (width >= bodyColumn) {
          changes.push({
            from: line.from - from,
            to: line.from + indent.length - from,
            insert: " ".repeat(width + shift),
          });
        }
      }
    }
  }
  const edits = ChangeSet.of(changes, original.length);
  return { node, from, to, edits, text: edits.apply(original) };
}

function treePath(node: SyntaxNode): SyntaxNode[] {
  const path = [node];
  for (let parent = node.parent; parent; parent = parent.parent) path.unshift(parent);
  return path;
}

function agreesWithOrder(
  before: Text,
  after: Text,
  tree: Tree,
  parent: SyntaxNode,
  expected: readonly { node: SyntaxNode; text?: Text }[],
  collect = units,
  verifySyntax = false,
) {
  const unchanged = (node: SyntaxNode, next: SyntaxNode) =>
    before.sliceString(node.from, node.to) === after.sliceString(next.from, next.to) &&
    (!verifySyntax || node.toTree().toString() === next.toTree().toString());
  const path = treePath(parent);
  let current = tree.topNode;
  for (let index = 0; index + 1 < path.length; index += 1) {
    const source = children(path[index]!);
    const target = children(current);
    if (source.length !== target.length) return false;
    const branch = source.findIndex((node) => sameNode(node, path[index + 1]!));
    if (
      branch < 0 ||
      source.some((node, child) => {
        const next = target[child]!;
        return node.name !== next.name || (child !== branch && !unchanged(node, next));
      })
    )
      return false;
    current = target[branch]!;
  }

  const actual = collect(current).filter(
    (node) =>
      !verifySyntax || node.from !== 0 || after.sliceString(node.from, node.to) !== "\uFEFF",
  );
  return (
    actual.length === expected.length &&
    actual.every((node, index) => {
      const previous = expected[index]!;
      const span = lineSpan(after, node);
      if (node.name !== previous.node.name) return false;
      if (!previous.text) return unchanged(previous.node, node);
      return (
        after.slice(span.from, span.to).eq(previous.text) &&
        node.toTree().toString() === previous.node.toTree().toString()
      );
    })
  );
}

function selectableBlockAt(doc: Text, tree: Tree, position: number, caret: boolean) {
  const block = caret ? blockAt(doc, tree, position) : enclosingBlock(tree, position, 1);
  // Quoted list markers share physical lines with quote syntax. Treat the quote
  // as the unit, even when the caret is in a list or fence contained within it.
  for (let node = block; node; node = node.parent) {
    if (node.name === "Blockquote" && node.parent?.name === "Document") return node;
  }
  return block;
}

function displayMath(doc: Text) {
  const source = doc.toString();
  return source.includes("$$") ? scanMarkdownMath(source).filter((range) => range.display) : [];
}

function blockActionSpan(doc: Text, node: SyntaxNode) {
  const { from, to } = lineSpan(doc, node);
  // Compact nested lists can share a physical line with their parent's marker.
  const prefix = node.from > from ? doc.sliceString(from, node.from) : "";
  return { from: /[^ \t]/.test(prefix) ? node.from : from, to };
}

function touchedContent(doc: Text, from: number, to: number) {
  const text = doc.sliceString(from, to);
  const start = text.search(/[^ \t\n]/);
  if (start < 0) return null;
  let end = text.length;
  while (end > start && /[ \t\n]/.test(text[end - 1]!)) end -= 1;
  return { from: from + start, to: from + end };
}

type BlockSpan = { from: number; to: number };

function paragraphBlockAt(
  doc: Text,
  tree: Tree,
  formulas: readonly BlockSpan[],
  position: number,
  caret: boolean,
): BlockSpan | null {
  const formula = formulas.find(
    ({ from, to }) => from <= position && (caret ? position <= to : position < to),
  );
  if (formula) return formula;
  let node = caret ? blockAt(doc, tree, position) : enclosingBlock(tree, position, 1);
  while (node?.parent && node.parent.name !== "Document") node = node.parent;
  if (!node?.parent || node.to <= node.from) return null;
  const span = lineSpan(doc, node);
  if (position < span.from || position > span.to) return null;
  for (const math of formulas) {
    if (math.from >= span.to || math.to <= span.from) continue;
    // The Markdown parser can place one formula across several source nodes.
    span.from = Math.min(span.from, math.from);
    span.to = Math.max(span.to, math.to);
  }
  return span;
}

const paragraphProbe = Text.of(["x"]);

function startsInUnfinishedMetadata(doc: Text, prefix: string, from: number) {
  const preamble = /^(?:\uFEFF)?---[ \t]*\n(?:[ \t]*(?:#[^\n]*)?\n)*/.exec(prefix);
  if (!preamble || from > preamble[0].length) return false;
  // The opener and leading comments may precede the first YAML entry. Use the
  // same bounded metadata classifier without changing what a blank slash does.
  const firstEntryEnd = prefix.indexOf("\n", preamble[0].length);
  return isParagraphMetadataAt(doc, firstEntryEnd < 0 ? prefix.length : firstEntryEnd);
}

/** Place a writable top-level paragraph beside the current owner block(s). */
export function insertParagraphBesideBlock(view: EditorView, side: "before" | "after"): boolean {
  const state = view.state;
  const { doc, selection, readOnly } = state;
  if (
    readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    selection.ranges.length !== 1
  )
    return false;
  const range = selection.main;
  const touched = range.empty ? range : touchedContent(doc, range.from, range.to);
  if (!touched) return false;
  const tree = parsedDocument(doc);
  const formulas = displayMath(doc);
  const first = paragraphBlockAt(doc, tree, formulas, touched.from, range.empty);
  const last = range.empty ? first : paragraphBlockAt(doc, tree, formulas, touched.to - 1, false);
  if (!first || !last) return false;

  const block = { from: Math.min(first.from, last.from), to: Math.max(first.to, last.to) };
  const prefix = doc.sliceString(0, maxFrontMatterLength + 2);
  const header = scanFrontMatter(prefix);
  if (
    (header && block.from < header.nextLineFrom) ||
    (!header && startsInUnfinishedMetadata(doc, prefix, block.from)) ||
    isParagraphMetadataAt(doc, block.from) ||
    isParagraphMetadataAt(doc, block.to)
  )
    return false;
  const { anchor, changes } = planBlockParagraph(block, doc, side);
  const candidate = changes
    ? doc.replace(changes.from, changes.from, Text.of(changes.insert.split("\n")))
    : doc;
  const line = candidate.lineAt(anchor);
  const bom = line.from === 0 && line.text === "\uFEFF" ? 1 : 0;
  if (line.length !== bom || anchor !== line.from + bom) return false;
  const nextHeader = scanFrontMatter(candidate.sliceString(0, maxFrontMatterLength + 2));
  if (header?.to !== nextHeader?.to || header?.yaml !== nextHeader?.yaml) return false;

  // A blank line is not necessarily writable plaintext: an unclosed fence or
  // HTML block can still claim it. Prove what typing here would actually do.
  const probe = candidate.replace(anchor, anchor, paragraphProbe);
  const probeTree = quicknoteMarkdownParser.parse(new DocInput(probe));
  const paragraph = probeTree.resolveInner(anchor, 1);
  if (
    paragraph.name !== "Paragraph" ||
    paragraph.parent?.name !== "Document" ||
    paragraph.from !== line.from ||
    paragraph.to !== anchor + paragraphProbe.length ||
    isParagraphMetadataAt(candidate, anchor) ||
    isOpenDisplayMathBefore(candidate, probeTree, anchor)
  )
    return false;

  const nextSelection = EditorSelection.single(anchor);
  const transaction = state.update({
    changes,
    selection: nextSelection,
    annotations: changes ? isolateHistory.of("full") : undefined,
    scrollIntoView: true,
    userEvent: "input.block-paragraph",
  });
  if (
    view.state !== state ||
    view.compositionStarted ||
    !transaction.newDoc.eq(candidate) ||
    !transaction.newSelection.eq(nextSelection)
  )
    return false;
  view.dispatch(transaction);
  view.focus();
  return true;
}

function blockSelection(view: EditorView, position?: number) {
  const { doc, selection } = view.state;
  if (view.compositionStarted) return null;
  if (position === undefined && selection.ranges.length !== 1) return null;
  if (
    position !== undefined &&
    (!Number.isInteger(position) || position < 0 || position > doc.length)
  )
    return null;

  const tree = parsedDocument(doc);
  const original = position === undefined ? selection.main : EditorSelection.cursor(position);
  // A user's nonempty selection may touch only indentation or trailing spaces
  // of a neighbor. Those characters do not put that block in scope.
  const touched = original.empty ? original : touchedContent(doc, original.from, original.to);
  if (!touched) return null;
  const formulas = displayMath(doc);
  const formula =
    position === undefined
      ? formulas.find((math) => math.from <= touched.from && touched.to <= math.to)
      : undefined;
  const scope = formula ?? touched;
  const caret = scope.from === scope.to;
  const first = selectableBlockAt(doc, tree, scope.from, caret);
  let last = selectableBlockAt(doc, tree, caret ? scope.to : scope.to - 1, caret);
  const parent = first?.parent;
  if (!first || !last || !parent) return null;

  // An already-expanded selection can end inside the last child of a nested
  // list. Honor the full owner boundary without widening a partial cross-level selection.
  if (!sameNode(parent, last.parent) && original.from <= blockActionSpan(doc, first).from) {
    for (let owner = last.parent; owner; owner = owner.parent) {
      if (!sameNode(parent, owner.parent)) continue;
      const { from, to } = blockActionSpan(doc, owner);
      const finalLine = touchedContent(doc, Math.max(from, doc.lineAt(to).from), to);
      if (scope.to === finalLine?.to) last = owner;
      break;
    }
  }
  if (!sameNode(parent, last.parent)) return null;

  const siblings = units(parent);
  const start = siblings.findIndex((node) => sameNode(node, first));
  const end = siblings.findIndex((node) => sameNode(node, last));
  if (start < 0 || end < start) return null;
  const { from } = blockActionSpan(doc, first);
  const { to } = blockActionSpan(doc, last);
  if (position !== undefined && (first.name !== "Table" || from !== position)) return null;
  if (scope.from < from || scope.to > to) return null;
  if (from >= to) return null;
  // A display formula may span several Markdown nodes. Select it as one unit
  // only if its outer nodes don't also own adjacent prose or other content.
  if (formula && (from !== formula.from || to !== formula.to)) return null;

  const header = scanFrontMatter(doc.sliceString(0, maxFrontMatterLength + 2));
  if (header && from < header.to) return null;
  if (
    formulas.some((math) => math.from < to && from < math.to && (math.from < from || math.to > to))
  )
    return null;

  return {
    doc,
    parent,
    siblings,
    start,
    end,
    from,
    to,
    reversed: original.anchor > original.head,
    header,
    formulas,
  };
}

/** Expand to whole source lines for the current Markdown blocks. A table widget can target its start. */
export function selectMarkdownBlocks(view: EditorView, position?: number): boolean {
  const selected = blockSelection(view, position);
  if (!selected) return false;
  const { from, to, reversed } = selected;
  const selection = EditorSelection.single(reversed ? to : from, reversed ? from : to);
  if (!selection.eq(view.state.selection)) view.dispatch({ selection, scrollIntoView: true });
  return true;
}

/** Remove whole Markdown blocks only when the surrounding parsed structure survives unchanged. */
export function deleteMarkdownBlocks(view: EditorView, position?: number): boolean {
  if (view.state.readOnly) return false;
  const selected = blockSelection(view, position);
  if (!selected) return false;
  const { doc, from, to, header, formulas } = selected;
  let { parent, siblings, start, end } = selected;
  let collect = units;
  if (parent.name !== "Document" && start === 0 && end === siblings.length - 1) {
    const owner = parent.parent;
    if (!owner) return false;
    // Removing the last item also removes its empty list node.
    collect = children;
    siblings = collect(owner);
    start = siblings.findIndex((node) => sameNode(node, parent));
    end = start;
    parent = owner;
    if (start < 0) return false;
  }

  const expected = [...siblings.slice(0, start), ...siblings.slice(end + 1)].map((node) => ({
    node,
  }));
  const before = siblings[start - 1];
  const after = siblings[end + 1];
  const startsAfterBom = doc.sliceString(0, 1) === "\uFEFF" ? 1 : 0;
  const next = after ? lineSpan(doc, after).from : Math.min(to + 1, doc.length);
  const startsOnOwnLine = from === Math.max(doc.lineAt(from).from, startsAfterBom);
  const prev = before ? lineSpan(doc, before).to : Math.max(from - 1, startsAfterBom);
  const tryRanges = [];
  if (startsOnOwnLine) {
    if (next > to && /^[ \t\n]+$/.test(doc.sliceString(to, next)))
      tryRanges.push({ from, to: next });
    if (prev < from && /^[ \t\n]+$/.test(doc.sliceString(prev, from)))
      tryRanges.push({ from: prev, to });
  }
  tryRanges.push({ from, to });

  for (const deletion of tryRanges) {
    const candidate = doc.replace(deletion.from, deletion.to, Text.empty);
    const nextHeader = scanFrontMatter(candidate.sliceString(0, maxFrontMatterLength + 2));
    if (header?.to !== nextHeader?.to || header?.yaml !== nextHeader?.yaml) continue;
    const parsed = quicknoteMarkdownParser.parse(new DocInput(candidate));
    if (!agreesWithOrder(doc, candidate, parsed, parent, expected, collect, true)) continue;

    const remainingMath = formulas.filter((math) => math.to <= from || math.from >= to);
    const nextMath = displayMath(candidate);
    const shift = deletion.to - deletion.from;
    if (
      remainingMath.length !== nextMath.length ||
      remainingMath.some((math, index) => {
        const offset = math.from >= deletion.to ? shift : 0;
        return (
          math.from - offset !== nextMath[index]!.from || math.to - offset !== nextMath[index]!.to
        );
      })
    )
      continue;

    view.dispatch({
      changes: deletion,
      selection: EditorSelection.single(deletion.from),
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
      userEvent: "delete.block",
    });
    if (view.state.doc.eq(candidate)) parsedDocuments.set(view.state.doc, parsed);
    return true;
  }
  return false;
}

/** Move Markdown blocks in inline mode, keeping the selection with their text. */
export function moveMarkdownBlock(view: EditorView, delta: Direction): boolean {
  const { state } = view;
  if (state.readOnly || view.compositionStarted || state.selection.ranges.length !== 1)
    return false;
  const { doc, selection } = state;
  const range = selection.main;
  const tree = parsedDocument(doc);
  const first = blockAt(doc, tree, range.from);
  const last = blockAt(doc, tree, range.empty ? range.to : range.to - 1);
  const parent = first?.parent;
  if (!first || !last || !parent || !sameNode(parent, last.parent)) return false;

  const siblings = units(parent);
  const start = siblings.findIndex((node) => sameNode(node, first));
  const end = siblings.findIndex((node) => sameNode(node, last));
  if (start < 0 || end < start || start + delta < 0 || end + delta >= siblings.length) return false;
  if (range.from < lineSpan(doc, first).from || range.to > lineSpan(doc, last).to + 1) return false;

  const left = delta < 0 ? start - 1 : start;
  const right = delta < 0 ? end : end + 1;
  return moveSiblingRange(view, parent, siblings, start, end, left, right, false);
}

export interface MarkdownDragBlock {
  readonly document: Text;
  readonly from: number;
  readonly to: number;
  readonly marker: number;
  readonly group: string;
  readonly ordinal: number;
  readonly heading: boolean;
}

type BlockDropSide = "before" | "after";
const dragProtection = new WeakMap<
  Text,
  { metadataEnd: number; formulas: readonly BlockSpan[]; definitions: readonly BlockSpan[] }
>();

function protectedDragRanges(doc: Text) {
  const cached = dragProtection.get(doc);
  if (cached) return cached;
  const prefix = doc.sliceString(0, maxFrontMatterLength + 2);
  const header = scanFrontMatter(prefix);
  const unfinished =
    !header && isParagraphMetadataAt(doc, Math.min(doc.length, maxFrontMatterLength));
  const result = {
    metadataEnd: header?.to ?? (unfinished ? doc.length : 0),
    formulas: displayMath(doc),
    definitions: scanFootnotes(doc.toString()).definitionList,
  };
  dragProtection.set(doc, result);
  return result;
}

function safeDragSpan(doc: Text, node: SyntaxNode): BlockSpan | null {
  if (node.to <= node.from || node.name === "LinkReference") return null;
  if (node.name === "FencedCode" && node.getChildren("CodeMark").length < 2) return null;
  const span = lineSpan(doc, node);
  // A compact nested item may share its physical line with its parent's marker.
  if (/[^ \t]/.test(doc.sliceString(span.from, node.from) + doc.sliceString(node.to, span.to)))
    return null;
  const { metadataEnd, formulas, definitions } = protectedDragRanges(doc);
  if (span.from < metadataEnd) return null;
  const intersects = ({ from, to }: BlockSpan) => span.from < to && from < span.to;
  if (definitions.some(intersects)) return null;
  if (
    formulas.some(
      (formula) =>
        intersects(formula) &&
        (span.from !== doc.lineAt(formula.from).from || span.to !== doc.lineAt(formula.to).to),
    )
  )
    return null;
  return span;
}

/** Identify a whole root block or nearest independently addressable list item. */
export function dragBlockAt(
  state: EditorState,
  position: number,
  role: "source" | "target" = "source",
): MarkdownDragBlock | null {
  const { doc } = state;
  if (
    state.readOnly ||
    !Number.isInteger(position) ||
    position < 0 ||
    position > doc.length ||
    !doc.lineAt(position).text.trim()
  )
    return null;
  const node = selectableBlockAt(doc, parsedDocument(doc), position, true);
  const parent = node?.parent;
  if (!node || !parent || (parent.name !== "Document" && node.name !== "ListItem")) return null;
  const heading = /^(?:ATX|Setext)Heading/.test(node.name);
  if (role === "source" && (heading || node.name === "Table")) return null;
  const span = safeDragSpan(doc, node);
  if (!span || position < span.from || position > span.to) return null;
  const siblings = units(parent);
  const ordinal = siblings.findIndex((sibling) => sameNode(sibling, node));
  if (
    ordinal < 0 ||
    !siblings.some((sibling, index) => index !== ordinal && safeDragSpan(doc, sibling))
  )
    return null;
  return {
    document: doc,
    ...span,
    marker: node.from,
    group: `${parent.name}:${parent.from}:${parent.to}`,
    ordinal,
    heading,
  };
}

export function canDropMarkdownBlock(
  source: MarkdownDragBlock,
  target: MarkdownDragBlock,
  side: BlockDropSide,
): boolean {
  return (
    !source.heading &&
    source.document === target.document &&
    source.group === target.group &&
    source.ordinal !== target.ordinal &&
    (side === "before"
      ? source.ordinal + 1 !== target.ordinal
      : source.ordinal - 1 !== target.ordinal)
  );
}

export function moveMarkdownBlockTo(
  view: EditorView,
  source: MarkdownDragBlock,
  target: MarkdownDragBlock,
  side: BlockDropSide,
): boolean {
  const { state } = view;
  if (
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    state.selection.ranges.length !== 1 ||
    source.document !== state.doc ||
    !canDropMarkdownBlock(source, target, side)
  )
    return false;
  const sameAddress = (block: MarkdownDragBlock, actual: MarkdownDragBlock | null) =>
    actual?.from === block.from &&
    actual.to === block.to &&
    actual.marker === block.marker &&
    actual.group === block.group &&
    actual.ordinal === block.ordinal;
  if (
    !sameAddress(source, dragBlockAt(state, source.marker)) ||
    !sameAddress(target, dragBlockAt(state, target.marker, "target"))
  )
    return false;
  const parent = selectableBlockAt(
    state.doc,
    parsedDocument(state.doc),
    source.marker,
    true,
  )?.parent;
  if (!parent) return false;
  const forward = source.ordinal < target.ordinal;
  const left = forward ? source.ordinal : target.ordinal + Number(side === "after");
  const right = forward ? target.ordinal - Number(side === "before") : source.ordinal;
  return moveSiblingRange(
    view,
    parent,
    units(parent),
    source.ordinal,
    source.ordinal,
    left,
    right,
    true,
  );
}

function moveSiblingRange(
  view: EditorView,
  parent: SyntaxNode,
  siblings: SyntaxNode[],
  start: number,
  end: number,
  left: number,
  right: number,
  drag: boolean,
): boolean {
  const { state } = view;
  const { doc, selection } = state;
  const range = selection.main;
  const tree = parsedDocument(doc);
  const movedFrom = lineSpan(doc, siblings[start]!).from;
  const movedTo = lineSpan(doc, siblings[end]!).to;
  const original = siblings.slice(left, right + 1);
  const forward = left === start;
  const movedCount = end - start + 1;
  const split = forward ? movedCount : original.length - movedCount;
  const ordered = [...original.slice(split), ...original.slice(0, split)];
  const parts = ordered.map((node, index) =>
    movePart(doc, node, parent.name === "OrderedList" ? markerOf(doc, original[index]!) : ""),
  );
  const outerFrom = lineSpan(doc, original[0]!).from;
  const outerTo = lineSpan(doc, original.at(-1)!).to;
  const gap = (from: SyntaxNode, to: SyntaxNode) =>
    doc.sliceString(lineSpan(doc, from).to, lineSpan(doc, to).from);
  const crossGap = gap(original[split - 1]!, original[split]!);
  const before = siblings[left - 1];
  const after = siblings[right + 1];
  const header = scanFrontMatter(doc.sliceString(0, maxFrontMatterLength + 2));
  const expected = siblings.map((node, index) =>
    index >= left && index <= right ? parts[index - left]! : { node },
  );
  const fragments = TreeFragment.addTree(tree);

  // Preserve separators when possible. At most three newly adjacent pairs can
  // need a blank line. Try the smallest repair before rejecting a structural change.
  const tightBefore = before && gap(before, original[0]!) === "\n" ? 1 : 0;
  const tightBetween = crossGap === "\n" ? 2 : 0;
  const tightAfter = after && gap(original.at(-1)!, after) === "\n" ? 4 : 0;
  const tight = parent.name === "Document" ? tightBefore | tightBetween | tightAfter : 0;
  for (const spacing of [0, 1, 2, 4, 3, 5, 6, 7]) {
    if ((spacing & tight) !== spacing) continue;
    let insert = spacing & 1 ? "\n" : "";
    const offsets: number[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      if (index) {
        const crossed = index === parts.length - split;
        const separator = crossed ? crossGap : gap(parts[index - 1]!.node, part.node);
        if (!separator.startsWith("\n")) return false;
        insert += separator;
        if (crossed && spacing & 2) insert += "\n";
      }
      offsets.push(insert.length);
      insert += part.text.toString();
    }
    if (spacing & 4) insert += "\n";

    const content = Text.of(insert.split("\n"));
    const candidate = doc.replace(outerFrom, outerTo, content);
    const nextHeader = scanFrontMatter(candidate.sliceString(0, maxFrontMatterLength + 2));
    if (header?.to !== nextHeader?.to || header?.yaml !== nextHeader?.yaml) continue;
    const parsed = quicknoteMarkdownParser.parse(
      new DocInput(candidate),
      TreeFragment.applyChanges(fragments, [
        {
          fromA: outerFrom,
          toA: outerTo,
          fromB: outerFrom,
          toB: outerFrom + content.length,
        },
      ]),
    );
    if (!agreesWithOrder(doc, candidate, parsed, parent, expected, units, drag)) continue;

    const change = { from: outerFrom, to: outerTo, insert: content };
    const map = (position: number) => {
      const index = parts.findIndex(
        ({ from, to }) =>
          (drag || (from >= movedFrom && to <= movedTo)) && from <= position && position <= to,
      );
      if (index >= 0) {
        const part = parts[index]!;
        return outerFrom + offsets[index]! + part.edits.mapPos(position - part.from);
      }
      if (drag) {
        let previous = -1;
        for (const [index, part] of parts.entries()) {
          if (part.to < position && (previous === -1 || parts[previous]!.to < part.to))
            previous = index;
        }
        if (previous >= 0 && position < outerTo) {
          const part = parts[previous]!;
          const stop = offsets[previous]! + part.text.length;
          const limit = offsets[previous + 1] ?? content.length;
          return outerFrom + Math.min(stop + position - part.to, limit);
        }
        return state.changes(change).mapPos(position);
      }
      // Selection may end on the following line when it includes the block's newline.
      const finalIndex = forward ? parts.length - 1 : movedCount - 1;
      const finalPosition = outerFrom + offsets[finalIndex]! + parts[finalIndex]!.text.length;
      return Math.min(candidate.length, finalPosition + Math.max(0, position - movedTo));
    };
    if (drag) {
      const formulas = protectedDragRanges(doc).formulas;
      const rebuilt = displayMath(candidate);
      const rebuiltEnds = new Map(rebuilt.map(({ from, to }) => [from, to]));
      if (
        formulas.length !== rebuilt.length ||
        formulas.some(({ from, to }) => rebuiltEnds.get(map(from)) !== map(to))
      )
        continue;
    }
    const operation = {
      changes: change,
      selection: EditorSelection.single(map(range.anchor), map(range.head)),
      annotations: isolateHistory.of("full"),
      scrollIntoView: !drag,
      userEvent: "move.block",
    };
    if (drag) {
      const transaction = state.update(operation);
      if (
        candidate.eq(doc) ||
        view.state !== state ||
        !transaction.newDoc.eq(candidate) ||
        !transaction.newSelection.eq(operation.selection)
      )
        return false;
      view.dispatch(transaction);
      if (!view.state.doc.eq(candidate)) return false;
    } else view.dispatch(operation);
    if (view.state.doc.eq(candidate)) parsedDocuments.set(view.state.doc, parsed);
    return true;
  }
  return false;
}

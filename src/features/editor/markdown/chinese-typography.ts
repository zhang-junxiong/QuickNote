import { isolateHistory } from "@codemirror/commands";
import { ChangeSet, EditorSelection, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import {
  chineseTypographyEdits,
  hasTypedSpacingBoundary,
  typedChineseTypographyEdits,
  type ChineseTypographyAction,
} from "./chinese-typography-rules";
import { scanFootnotes } from "./footnote-syntax";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath } from "./math-syntax";
import { isParagraphMetadataAt } from "./paragraph-placement";

export type { ChineseTypographyAction } from "./chinese-typography-rules";

type Span = { from: number; to: number };
type NamedSpan = Span & { name: string };

const opaque = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "Table",
  "Link",
  "LinkReference",
  "LinkLabel",
  "LinkTitle",
  "Autolink",
  "URL",
  "Image",
  "QuickNoteImage",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "Subscript",
  "Superscript",
  "TypographicLiteral",
  "Escape",
  "Entity",
  "HardBreak",
  "TaskMarker",
  "PrintPageBreak",
]);
const heading = /^(?:ATX|Setext)Heading[1-6]$/u;
const rawHtmlTag = /^<(\/?)([a-z][\w:-]*)(?=[\s/>])/iu;
const voidHtml = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const plainToken = /[^\s<>`"“”‘’'。，、！？；：…《》（）【】,;!()[\]{}]+/gu;
const pathLike = /[/\\]|(?:mailto|file|data):|\bwww\.|[\p{L}\p{N}_.%-]+\.[a-z][a-z\d]*(?=$|[?#])/iu;

function paragraphAt(tree: Tree, position: number): Span | null {
  for (const side of [1, -1] as const) {
    for (
      let node: SyntaxNode | null = tree.resolveInner(position, side);
      node;
      node = node.parent
    ) {
      if (node.name === "Paragraph") return node;
    }
  }
  return null;
}

function mathSpans(source: string, tree: Tree): NamedSpan[] {
  const formulas = scanMarkdownMath(source);
  const spans: NamedSpan[] = formulas.map(({ from, to, display }) => ({
    from,
    to,
    name: display ? "display-math" : "inline-math",
  }));
  let index = 0;
  let opening: number | null = null;
  for (const marker of source.matchAll(/^( {0,3})\$\$[ \t]*$/gm)) {
    const at = marker.index + marker[1]!.length;
    while (formulas[index] && formulas[index]!.to <= at) index += 1;
    if (formulas[index] && formulas[index]!.from <= at) continue;
    let node = tree.resolveInner(at, 1);
    while (node.parent && node.parent.name !== "Document") node = node.parent;
    if (node.name !== "Paragraph" || node.parent?.name !== "Document") continue;
    // Preserve a still-being-edited display formula even before its syntax
    // is complete enough for the math renderer to recognize it.
    if (opening === null) opening = marker.index;
    else {
      spans.push({ from: opening, to: marker.index + marker[0].length, name: "draft-math" });
      opening = null;
    }
  }
  if (opening !== null) spans.push({ from: opening, to: source.length, name: "draft-math" });
  return spans;
}

function semanticSpans(source: string, tree: Tree): NamedSpan[] {
  const spans = mathSpans(source, tree);
  const yaml = scanFrontMatter(source);
  if (yaml) spans.push({ from: yaml.from, to: yaml.to, name: "front-matter" });
  for (const { from, to, kind } of scanFootnotes(source).markers)
    spans.push({ from, to, name: kind });
  return spans.sort((left, right) => left.from - right.from || left.to - right.to);
}

function proseRanges(source: string, tree: Tree, region: Span, literals: readonly Span[]): Span[] {
  const paragraphs: Span[] = [];
  const excluded = [...literals];
  const openTags: Array<{ name: string; from: number }> = [];
  tree.iterate({
    enter({ node, name, from, to }) {
      if (name === "HTMLTag" || name === "HTMLBlock") {
        const text = source.slice(from, to);
        const tag = rawHtmlTag.exec(text);
        if (tag) {
          const tagName = tag[2]!.toLowerCase();
          if (tag[1]) {
            let opening = openTags.length - 1;
            while (opening >= 0 && openTags[opening]!.name !== tagName) opening -= 1;
            if (opening >= 0) {
              excluded.push({ from: openTags[opening]!.from, to });
              openTags.length = opening;
            }
          } else if (name === "HTMLTag" && !voidHtml.has(tagName) && !/\/[ \t]*>$/.test(text)) {
            openTags.push({ name: tagName, from });
          }
        }
        excluded.push({ from, to });
        return false;
      }
      if (
        opaque.has(name) ||
        heading.test(name) ||
        (node.firstChild?.name === "TypographicMark" && source[node.firstChild.from] === "<")
      ) {
        excluded.push({ from, to });
        return false;
      }
      if (name.endsWith("Mark")) excluded.push({ from, to });
      if (name === "Paragraph" && from < region.to && region.from < to) {
        paragraphs.push({ from: Math.max(from, region.from), to: Math.min(to, region.to) });
      }
      return undefined;
    },
  });
  const unclosed = openTags[0];
  if (unclosed) excluded.push({ from: unclosed.from, to: source.length });
  for (const token of source.matchAll(plainToken)) {
    if (pathLike.test(token[0]))
      excluded.push({ from: token.index, to: token.index + token[0].length });
  }
  excluded.sort((left, right) => left.from - right.from || left.to - right.to);

  const writable: Span[] = [];
  let index = 0;
  for (const paragraph of paragraphs) {
    let cursor = paragraph.from;
    while (excluded[index] && excluded[index]!.to <= cursor) index += 1;
    for (let stop = index; excluded[stop] && excluded[stop]!.from < paragraph.to; stop += 1) {
      const literal = excluded[stop]!;
      if (cursor < literal.from) writable.push({ from: cursor, to: literal.from });
      cursor = Math.max(cursor, literal.to);
      if (cursor >= paragraph.to) break;
    }
    if (cursor < paragraph.to) writable.push({ from: cursor, to: paragraph.to });
  }
  return writable;
}

function mappedSyntaxMatches(before: Tree, after: Tree, changes: ChangeSet) {
  if (before.toString() !== after.toString()) return false;
  const positions: Span[] = [];
  before.iterate({
    enter({ from, to }) {
      positions.push({ from, to });
    },
  });
  let index = 0;
  let stable = true;
  const boundary = (original: number, next: number) =>
    changes.mapPos(original, -1) <= next && next <= changes.mapPos(original, 1);
  after.iterate({
    enter({ from, to }) {
      const expected = positions[index++];
      if (!expected || !boundary(expected.from, from) || !boundary(expected.to, to)) stable = false;
    },
  });
  return stable && index === positions.length;
}

type TypographyEdits = ReturnType<typeof chineseTypographyEdits>;

function guardedTypographyChanges(
  doc: Text,
  source: string,
  tree: Tree,
  region: Span,
  editsFor: (ranges: readonly Span[]) => TypographyEdits,
): ChangeSet | null {
  const semantic = semanticSpans(source, tree);
  const unfinishedLimit = Math.min(source.length, maxFrontMatterLength);
  const unfinishedYaml =
    !semantic.some((span) => span.name === "front-matter") &&
    isParagraphMetadataAt(doc, unfinishedLimit);
  if (unfinishedYaml) return null;
  const edits = editsFor(proseRanges(source, tree, region, semantic));
  if (!edits.length) return null;

  const changes = ChangeSet.of(edits, doc.length);
  const next = changes.apply(doc).toString();
  const nextTree = quicknoteMarkdownParser.parse(next);
  if (!mappedSyntaxMatches(tree, nextTree, changes)) return null;
  const nextSemantic = semanticSpans(next, nextTree);
  if (
    semantic.length !== nextSemantic.length ||
    semantic.some(({ name, from, to }, index) => {
      const span = nextSemantic[index]!;
      return (
        span.name !== name ||
        span.from !== changes.mapPos(from, 1) ||
        span.to !== changes.mapPos(to, -1)
      );
    })
  )
    return null;
  return changes;
}

function insideDraftInline(line: string, lineStart: number, position: number, tree: Tree): boolean {
  let ticks = 0;
  let brackets = 0;
  let targetDepth = 0;
  for (let index = 0; index < position; index += 1) {
    const character = line[index];
    if (character === "<" && !ticks && !targetDepth) {
      const node = tree.resolveInner(lineStart + index, 1);
      if (node.name === "HTMLTag" || node.name === "Autolink") {
        index = node.to - lineStart - 1;
        continue;
      }
    }
    if (character === "`" && !targetDepth) {
      let end = index + 1;
      while (end < position && line[end] === "`") end += 1;
      const width = end - index;
      if (!ticks) ticks = width;
      else if (ticks === width) ticks = 0;
      index = end - 1;
      continue;
    }
    if (ticks) continue;
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (targetDepth) {
      if (character === "(") targetDepth += 1;
      if (character === ")") targetDepth -= 1;
    } else if (character === "[") {
      brackets += 1;
    } else if (character === "]" && brackets) {
      brackets -= 1;
      if (index + 1 < position && line[index + 1] === "(") {
        targetDepth = 1;
        index += 1;
      }
    }
  }
  return ticks > 0 || targetDepth > 0;
}

/** Restrict automatic edits to the newly typed boundaries and closing quotes. */
export function planTypedChineseTypography(
  doc: Text,
  typed: Span,
  settings: { spacing: boolean; cornerQuotes: boolean },
): ChangeSet | null {
  const line = doc.lineAt(typed.from);
  // A line break is an editing action; automatic typography never rewrites it.
  if (typed.to > line.to) return null;
  const from = typed.from - line.from;
  const to = typed.to - line.from;
  const spacing = settings.spacing && hasTypedSpacingBoundary(line.text, from, to);
  const quotes = settings.cornerQuotes && /[”’]/.test(line.text.slice(from, to));
  if (!spacing && !quotes) return null;
  const source = doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  if (
    insideDraftInline(line.text, line.from, from, tree) ||
    insideDraftInline(line.text, line.from, to, tree)
  )
    return null;
  return guardedTypographyChanges(doc, source, tree, line, (ranges) =>
    typedChineseTypographyEdits(source, ranges, typed, spacing, quotes),
  );
}

/** Format only the selected prose, or the current paragraph when there is no selection. */
export function formatChineseTypography(
  view: EditorView,
  action: ChineseTypographyAction,
): boolean {
  const state = view.state;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    state.selection.ranges.length !== 1
  )
    return false;
  const source = state.doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  const range = state.selection.main;
  const region = range.empty ? paragraphAt(tree, range.head) : range;
  if (!region) return false;

  const changes = guardedTypographyChanges(state.doc, source, tree, region, (ranges) =>
    chineseTypographyEdits(source, ranges, action),
  );
  if (!changes) return false;
  const candidate = changes.apply(state.doc);

  const from = changes.mapPos(range.from, range.empty ? 1 : -1);
  const to = changes.mapPos(range.to, 1);
  const reversed = range.anchor > range.head;
  const selection = EditorSelection.single(reversed ? to : from, reversed ? from : to);
  const transaction = state.update({
    changes,
    selection,
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "input.chinese-typography",
  });
  if (
    view.state !== state ||
    view.compositionStarted ||
    !transaction.newDoc.eq(candidate) ||
    !transaction.newSelection.eq(selection)
  )
    return false;
  view.dispatch(transaction);
  return true;
}

import type { ChangeSet, EditorState, SelectionRange } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath } from "./math-syntax";
import { scanFootnotes } from "./footnote-syntax";
import { scanFrontMatter } from "./front-matter-syntax";

type Span = { from: number; to: number };
type NamedSpan = Span & { name: string };

const styles = new Map([
  ["StrongEmphasis", "EmphasisMark"],
  ["Emphasis", "EmphasisMark"],
  ["Strikethrough", "StrikethroughMark"],
  ["Highlight", "TypographicMark"],
  ["Subscript", "TypographicMark"],
  ["Superscript", "TypographicMark"],
  ["Underline", "TypographicMark"],
]);

const opaqueNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "Image",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "Autolink",
  "URL",
  "LinkReference",
  "LinkLabel",
  "LinkTitle",
]);

export function styleMarkers(node: SyntaxNode) {
  const name = styles.get(node.name) ?? (node.name === "InlineCode" ? "CodeMark" : null);
  if (!name) return null;
  const marks = node.getChildren(name);
  return marks.length === 2 ? (marks as [SyntaxNode, SyntaxNode]) : null;
}

export function styledDeletionRange(source: string, tree: Tree, selection: Span): Span {
  let { from, to } = selection;
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    const marks = styleMarkers(node);
    if (!marks) continue;
    const [start, end] = marks;
    if (from < start.to || end.from < to) continue;
    if (node.name !== "InlineCode") {
      // Deleting the first or last word must not strand whitespace against a delimiter.
      if (from === start.to) to += source.slice(to, end.from).match(/^[ \t]+/)?.[0].length ?? 0;
      if (to === end.from) from -= source.slice(start.to, from).match(/[ \t]+$/)?.[0].length ?? 0;
    }
    if (start.to === from && end.from === to) {
      from = start.from;
      to = end.to;
    }
  }
  return { from, to };
}

export function keepsUneditedStyles(source: EditorState["doc"], tree: Tree, changes: ChangeSet) {
  const removed: Span[] = [];
  changes.iterChangedRanges((from, to) => removed.push({ from, to }));
  const untouched: NamedSpan[] = [];
  tree.iterate({
    enter({ node, name, from, to }) {
      const marks = styleMarkers(node);
      if (
        marks?.every((mark) => !removed.some((span) => span.from < mark.to && mark.from < span.to))
      )
        untouched.push({ name, from, to });
    },
  });
  if (untouched.length === 0) return true;
  const next = quicknoteMarkdownParser.parse(changes.apply(source).toString());
  const retained = new Set<string>();
  next.iterate({
    enter({ name, from, to }) {
      if (styles.has(name) || name === "InlineCode") retained.add(`${name}:${from}:${to}`);
    },
  });
  return untouched.every(({ name, from, to }) => {
    return retained.has(`${name}:${changes.mapPos(from, 1)}:${changes.mapPos(to, -1)}`);
  });
}

const structureNodes = new Set([
  ...opaqueNodes,
  "Link",
  "Blockquote",
  "QuoteMark",
  "ListItem",
  "BulletList",
  "OrderedList",
  "ListMark",
  "TaskMarker",
  "HeaderMark",
  "HorizontalRule",
  "Table",
  "TableHeader",
  "TableRow",
  "TableCell",
  "TableDelimiter",
]);

export function scriptEscapePattern(marker: string) {
  if (marker === "~") return /(\\*)([\t\p{Zs}~])/gu;
  if (marker === "^") return /(\\*)([\t\p{Zs}^])/gu;
  return null;
}

export function scriptEscapeChanges(source: string, offset: number, pattern: RegExp): Span[] {
  const changes: Span[] = [];
  for (const escaped of source.matchAll(pattern)) {
    const width = escaped[1]!.length;
    if (width % 2 === 0) continue;
    const from = offset + escaped.index;
    changes.push({ from: from + Math.floor(width / 2), to: from + width });
  }
  return changes;
}

function protectedSpans(source: string): NamedSpan[] {
  const spans: NamedSpan[] = scanMarkdownMath(source).map(({ from, to }) => ({
    name: "Math",
    from,
    to,
  }));
  const frontMatter = scanFrontMatter(source);
  if (frontMatter) spans.push({ name: "FrontMatter", from: 0, to: frontMatter.to });
  if (source.includes("[^")) {
    for (const { kind, from, to } of scanFootnotes(source).markers) {
      spans.push({ name: kind, from, to });
    }
  }
  return spans;
}

function retainedSyntax(
  tree: Tree,
  protectedRanges: readonly NamedSpan[],
  clearedStarts?: ReadonlySet<number>,
) {
  const spans = [...protectedRanges];
  tree.iterate({
    enter({ name, from, to }) {
      if (
        structureNodes.has(name) ||
        /^(ATX|Setext)Heading[1-6]$/.test(name) ||
        (styles.has(name) && !clearedStarts?.has(from))
      ) {
        spans.push({ name, from, to });
      }
    },
  });
  return spans;
}

function protectsLinkTarget(node: SyntaxNode, source: string) {
  if (node.name !== "Link") return false;
  if (node.getChildren("LinkMark").some((mark) => source[mark.from] === "(")) return false;
  // A shortcut or collapsed reference uses its visible label as the lookup key.
  const target = node.getChild("LinkLabel");
  return !target || target.to - target.from <= 2;
}

function styleBodyBoundary(marker: SyntaxNode, start: boolean): number {
  while (true) {
    const boundary = start ? marker.to : marker.from;
    const sibling = start ? marker.nextSibling : marker.prevSibling;
    if (!sibling || (start ? sibling.from : sibling.to) !== boundary) return boundary;
    const name = styles.get(sibling.name);
    if (!name) return boundary;
    const nested = sibling.getChildren(name);
    if (nested.length !== 2) return boundary;
    marker = nested[start ? 0 : 1]!;
  }
}

export function clearFormattingChanges(
  state: EditorState,
  selections: readonly SelectionRange[],
): ChangeSet {
  const source = state.doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  const protectedRanges = protectedSpans(source);
  const replacements: Span[] = [];
  const clearedStarts = new Set<number>();
  tree.iterate({
    enter({ name, node, from, to }): false | void {
      if (opaqueNodes.has(name) || protectsLinkTarget(node, source)) return false;
      const mark = styles.get(name);
      if (!mark) return;
      const marks = node.getChildren(mark);
      const [opening, closing] = marks;
      if (marks.length !== 2 || !opening || !closing) return;
      // Inline selections can end at visible text before hidden style marks.
      // Clip only contiguous style delimiters, leaving crossing text unselected.
      const bodyFrom = styleBodyBoundary(opening, true);
      const bodyTo = styleBodyBoundary(closing, false);
      if (
        !selections.some((range) =>
          range.empty
            ? from < range.from && range.from < to
            : (range.from <= bodyFrom && bodyTo <= range.to) ||
              (from <= range.from && range.to <= to),
        )
      )
        return;
      const spans: Span[] = [
        { from: opening.from, to: opening.to },
        { from: closing.from, to: closing.to },
      ];
      const delimiter = source.slice(opening.from, opening.to);
      const script = scriptEscapePattern(delimiter);
      if (script && source.slice(closing.from, closing.to) === delimiter) {
        spans.push(
          ...scriptEscapeChanges(source.slice(opening.to, closing.from), opening.to, script),
        );
      }
      if (
        spans.some(({ from, to }) =>
          protectedRanges.some(
            (protectedRange) => from < protectedRange.to && protectedRange.from < to,
          ),
        )
      )
        return;
      replacements.push(...spans);
      clearedStarts.add(from);
    },
  });
  if (!replacements.length) return state.changes([]);
  const changes = state.changes(replacements.sort((left, right) => left.from - right.from));
  const next = changes.apply(state.doc).toString();
  const before = retainedSyntax(tree, protectedRanges, clearedStarts);
  const after = retainedSyntax(quicknoteMarkdownParser.parse(next), protectedSpans(next));
  // A marker can affect adjacent parsing. Preserve Markdown structure and
  // any formatting outside the requested changes.
  const stable =
    before.length === after.length &&
    before.every(
      ({ name, from, to }, index) =>
        after[index]!.name === name &&
        after[index]!.from === changes.mapPos(from, 1) &&
        after[index]!.to === changes.mapPos(to, -1),
    );
  return stable ? changes : state.changes([]);
}

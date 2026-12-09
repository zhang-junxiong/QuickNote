import type { ChangeSpec, EditorState, Line } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { scanFootnotes } from "./footnote-syntax";
import { scanFrontMatter } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath } from "./math-syntax";

interface Heading {
  node: SyntaxNode;
  level: number;
  setext: boolean;
}

interface DemotedHeading {
  node: SyntaxNode;
  line: Line;
  prefix: string;
  body: string;
  changes: ChangeSpec[];
}

const headingType = /^(ATX|Setext)Heading([1-6])$/;
const protectedMarker = /^[ \t]*(?:\[toc\]|\$\$)[ \t]*$/i;

function headingsByLine(state: EditorState, tree: Tree) {
  const headings = new Map<number, Heading>();
  tree.iterate({
    enter({ name, node, from, to }): false | void {
      const type = headingType.exec(name);
      if (!type) return;
      const heading = { node, level: Number(type[2]), setext: type[1] === "Setext" };
      const first = state.doc.lineAt(from).number;
      const last = state.doc.lineAt(to).number;
      for (let number = first; number <= last; number += 1) headings.set(number, heading);
      return false;
    },
  });
  return headings;
}

function remainsParagraph(text: string) {
  if (!text.trim()) return true;
  if (protectedMarker.test(text)) return false;
  const block = quicknoteMarkdownParser.parse(text).topNode.firstChild;
  return block?.name === "Paragraph" && !block.nextSibling;
}

function createAtx(state: EditorState, from: number, level: number): ChangeSpec[] {
  const changes: ChangeSpec[] = [{ from, insert: "#".repeat(level) + " " }];
  const body = state.sliceDoc(from, state.doc.lineAt(from).to);
  const trailingHashes = /[ \t]#+[ \t]*$/.exec(body);
  if (trailingHashes) {
    // A paragraph or Setext title can end in literal hashes. Keep them
    // visible when the line acquires ATX's optional closing delimiter.
    changes.push({ from: from + trailingHashes.index + 1, insert: "\\" });
  }
  return changes;
}

function adjustAtx(node: SyntaxNode, level: number): ChangeSpec[] {
  const opening = node.getChild("HeaderMark");
  return opening ? [{ from: opening.from, to: opening.to, insert: "#".repeat(level) }] : [];
}

function demoteAtx(state: EditorState, node: SyntaxNode): DemotedHeading | null {
  const [opening, closing] = node.getChildren("HeaderMark");
  if (!opening) return null;
  const line = state.doc.lineAt(opening.from);
  const prefix = state.sliceDoc(line.from, opening.from);
  const rest = state.sliceDoc(opening.to, line.to);
  const start = /^[ \t]*/.exec(rest)![0].length;
  const body = rest.slice(start, closing && closing.from - opening.to);
  if (!remainsParagraph(body)) return null;
  if (!body.trim() && closing)
    return { node, line, prefix, body, changes: [{ from: opening.from, to: line.to }] };

  const changes: ChangeSpec[] = [{ from: opening.from, to: opening.to + start }];
  if (closing) changes.push({ from: opening.to + start + body.trimEnd().length, to: line.to });
  return { node, line, prefix, body, changes };
}

function blockSibling(node: SyntaxNode, after: boolean) {
  let sibling = after ? node.nextSibling : node.prevSibling;
  while (sibling?.name === "QuoteMark" || sibling?.name === "ListMark") {
    sibling = after ? sibling.nextSibling : sibling.prevSibling;
  }
  return sibling;
}

function joinsFollowingLine(prefix: string, body: string, following: Line, separateProse: boolean) {
  const text = prefix + body;
  const joined = quicknoteMarkdownParser.parse(text + "\n" + following.text);
  let node: SyntaxNode | null = joined.resolveInner(prefix.length, 1);
  while (node) {
    if (
      (separateProse && node.name === "Paragraph") ||
      node.name === "Table" ||
      node.name.startsWith("SetextHeading")
    )
      return node.to > text.length;
    node = node.parent;
  }
  return false;
}

function paragraphSeparators(
  state: EditorState,
  demoted: ReadonlyMap<number, DemotedHeading>,
  separateProse: boolean,
): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  for (const { node, line, prefix, body } of demoted.values()) {
    // Keep enclosing quote markers and replace list markers with continuation
    // whitespace. Plain list separators can be entirely blank.
    const separator = prefix.replace(/[^> \t]/g, " ").trimEnd() + "\n";
    const before = blockSibling(node, false);
    if (
      separateProse &&
      before?.name === "Paragraph" &&
      state.doc.lineAt(before.to).number === line.number - 1
    ) {
      changes.push({ from: line.from, insert: separator });
    }
    if (line.number >= state.doc.lines) continue;
    const following = state.doc.line(line.number + 1);
    const after = blockSibling(node, true);
    const adjacentParagraph =
      after &&
      state.doc.lineAt(after.from).number === following.number &&
      (after.name === "Paragraph" || demoted.has(after.from));
    if (
      (separateProse && adjacentParagraph) ||
      joinsFollowingLine(prefix, body, following, separateProse)
    )
      changes.push({ from: following.from, insert: separator });
  }
  return changes;
}

function adjustSetext(state: EditorState, node: SyntaxNode, level: number): ChangeSpec[] {
  const marker = node.getChild("HeaderMark");
  if (!marker) return [];
  if (level === 1 || level === 2) {
    return [
      {
        from: marker.from,
        to: marker.to,
        insert: (level === 1 ? "=" : "-").repeat(marker.to - marker.from),
      },
    ];
  }
  if (node.parent?.name !== "Document") return [];

  const underline = state.doc.lineAt(marker.from);
  const first = state.doc.lineAt(node.from);
  const last = state.doc.line(underline.number - 1);
  if (level && first.number !== last.number) return [];
  const erase = { from: last.to, to: underline.to };
  if (level) return [...createAtx(state, node.from, level), erase];

  if (!remainsParagraph(state.sliceDoc(node.from, last.to))) return [];
  // Preserve a separate ordinary paragraph when the heading's underline was
  // the only separator from the next block.
  const next = underline.number < state.doc.lines && state.doc.line(underline.number + 1);
  if (next && next.text.trim()) erase.from = underline.from;
  return [erase];
}

function paragraphStart(state: EditorState, tree: Tree, line: Line, caret: boolean) {
  const indent = /^[ \t]*/.exec(line.text)![0];
  const from = line.from + indent.length;
  let node: SyntaxNode | null = tree.resolveInner(from, 1);
  if (from === line.to) {
    if (!caret) return null;
    if (node.name === "Document" && /^ {0,3}$/.test(indent)) return from;
    // A blank line has no paragraph node yet. Check where an ATX marker
    // would actually land, including at the content column of a nested item.
    const probe = quicknoteMarkdownParser.parse(
      state.sliceDoc(0, from) + "# " + state.sliceDoc(from),
    );
    const mark = probe.resolveInner(from, 1);
    return mark.name === "HeaderMark" &&
      mark.parent?.name === "ATXHeading1" &&
      ["Document", "ListItem"].includes(mark.parent.parent?.name ?? "")
      ? from
      : null;
  }
  while (node && node.name !== "Paragraph") node = node.parent;
  if (!node) return null;
  if (node.parent?.name === "Document") {
    if (!/^ {0,3}$/.test(indent)) return null;
  } else if (
    node.parent?.name !== "ListItem" ||
    state.doc.lineAt(node.parent.from).number === line.number
  )
    return null;
  if (line.from <= node.from && node.to <= line.to) return from;
  // ATX headings end at the physical newline. Both ends of the line must
  // therefore fall outside any inline construct shared with another line.
  for (const boundary of [tree.resolveInner(line.from, 1), tree.resolveInner(line.to, -1)]) {
    let part: SyntaxNode | null = boundary;
    while (part && !part.type.is("Block")) {
      if (part.from < line.from || part.to > line.to) return null;
      part = part.parent;
    }
  }
  return from;
}

export type HeadingAdjustment = { level: number } | { step: 1 | -1 };

export function adjustHeadingLevels(
  state: EditorState,
  lineNumbers: readonly number[],
  adjustment: HeadingAdjustment,
): ChangeSpec[] {
  const targetLevel = (current: number) =>
    "level" in adjustment ? adjustment.level : current + adjustment.step;
  const paragraphLevel = targetLevel(0);
  const source = state.doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  const protectedRanges = [
    scanFrontMatter(source),
    ...scanMarkdownMath(source).filter(({ display }) => display),
    ...scanFootnotes(source).definitionList,
  ];
  const isProtected = (from: number, to: number) =>
    protectedRanges.some((range) => range && range.from <= to && from <= range.to);
  const headings = headingsByLine(state, tree);
  const carets = new Set(
    state.selection.ranges
      .filter((range) => range.empty)
      .map((range) => state.doc.lineAt(range.from).number),
  );
  const handled = new Set<Heading>();
  const changes: ChangeSpec[] = [];
  const demoted = new Map<number, DemotedHeading>();
  for (const number of lineNumbers) {
    const line = state.doc.line(number);
    if (isProtected(line.from, line.to)) continue;
    const heading = headings.get(number);
    if (heading) {
      if (handled.has(heading)) continue;
      handled.add(heading);
      const level = targetLevel(heading.level);
      if (level === heading.level || level > 6 || isProtected(heading.node.from, heading.node.to))
        continue;
      if (heading.setext) changes.push(...adjustSetext(state, heading.node, level));
      else if (level) changes.push(...adjustAtx(heading.node, level));
      else {
        const edit = demoteAtx(state, heading.node);
        if (!edit) continue;
        changes.push(...edit.changes);
        if (edit.body.trim()) demoted.set(edit.node.from, edit);
      }
    } else if (paragraphLevel > 0 && !protectedMarker.test(line.text)) {
      const from = paragraphStart(state, tree, line, carets.has(number));
      if (from !== null) changes.push(...createAtx(state, from, paragraphLevel));
    }
  }
  // Ctrl+0 restores ordinary adjacent source lines. Stepping H1 down preserves
  // separate paragraphs. Both commands must keep a following rule or table intact.
  return [...changes, ...paragraphSeparators(state, demoted, "step" in adjustment)];
}

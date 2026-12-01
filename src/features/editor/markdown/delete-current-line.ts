import { isolateHistory } from "@codemirror/commands";
import { DocInput } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { scanFootnotes } from "./footnote-syntax";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath, type MathRange } from "./math-syntax";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./paragraph-placement";

type Span = { from: number; to: number };

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
const unescapeMarkdown = new MarkdownIt().utils.unescapeAll;
const headings = /^(?:ATX|Setext)Heading/;
const protectedBlocks = new Set([
  "Blockquote",
  "BulletList",
  "OrderedList",
  "ListItem",
  "Task",
  "Table",
  "FencedCode",
  "CodeBlock",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "HorizontalRule",
  "PrintPageBreak",
  "LinkReference",
]);
const wrappers = new Set([
  "Emphasis",
  "StrongEmphasis",
  "Strikethrough",
  "Highlight",
  "Underline",
  "Subscript",
  "Superscript",
]);
const inlineAtoms = new Set([
  "InlineCode",
  "Link",
  "Autolink",
  "Image",
  "QuickNoteImage",
  "HTMLTag",
  "URL",
]);
const hiddenMarks = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "TypographicMark",
  "TypographicEscape",
]);

function firstSourceOffset(doc: Text) {
  return Number(doc.sliceString(0, 1) === "\uFEFF");
}

function literalLines(doc: Text, first: number, last: number): Span {
  const start = Math.max(firstSourceOffset(doc), doc.line(first).from);
  if (last < doc.lines) return { from: start, to: doc.line(last + 1).from };
  return { from: first === 1 ? start : start - 1, to: doc.length };
}

function nodeLines(doc: Text, node: SyntaxNode): Span {
  return {
    from: Math.max(firstSourceOffset(doc), doc.lineAt(node.from).from),
    to: doc.lineAt(Math.max(node.from, node.to - 1)).to,
  };
}

function intersects(left: Span, right: Span) {
  return left.from < right.to && right.from < left.to;
}

function isProse(node: SyntaxNode) {
  return node.name === "Paragraph" || node.name === "Task" || headings.test(node.name);
}

function proseAt(doc: Text, tree: Tree, position: number) {
  const line = doc.lineAt(position);
  // A caret beside a list or quote marker still addresses the prose on that line.
  for (const offset of [position, Math.max(line.from, line.to - 1)]) {
    for (const side of [1, -1] as const) {
      for (let node = tree.resolveInner(offset, side); node.parent; node = node.parent) {
        if (isProse(node)) return node;
      }
    }
  }
  return null;
}

function proseBounds(doc: Text, node: SyntaxNode): Span {
  const marks = node.getChildren("HeaderMark");
  let from = node.name.startsWith("ATX") ? (marks[0]?.to ?? node.from) : node.from;
  if (node.name === "Task") from = node.getChild("TaskMarker")?.to ?? from;
  from = Math.max(from, firstSourceOffset(doc));
  let to = node.to;
  if (node.name.startsWith("Setext") && marks[0]) to = doc.lineAt(marks[0].from).from - 1;
  else if (marks.length > 1) to = marks.at(-1)!.from;
  const text = doc.sliceString(from, to);
  return {
    from: from + (/^[ \t]*/.exec(text)?.[0].length ?? 0),
    to: Math.max(from, to - (/[ \t]*$/.exec(text)?.[0].length ?? 0)),
  };
}

function visit(node: SyntaxNode, accept: (node: SyntaxNode) => boolean | void) {
  if (accept(node) === false) return;
  for (let child = node.firstChild; child; child = child.nextSibling) visit(child, accept);
}

type ProjectionEdit = Span & { text: string };

function projectProse(doc: Text, node: SyntaxNode, span: Span, formulas: MathRange[]) {
  const edits: ProjectionEdit[] = formulas
    .filter(({ display, from, to }) => !display && from >= span.from && to <= span.to)
    .map(({ from, to }) => ({ from, to, text: "\uFFFC" }));
  const styles: Span[] = [];
  visit(node, (child) => {
    const { from, to, name } = child;
    if (!intersects(child, span)) return false;
    if (inlineAtoms.has(name)) {
      edits.push({ from, to, text: "\uFFFC" });
      return false;
    }
    if (wrappers.has(name)) styles.push(child);
    if (hiddenMarks.has(name) || name === "QuoteMark") {
      edits.push({
        from,
        to: name === "QuoteMark" && doc.sliceString(to, to + 1) === " " ? to + 1 : to,
        text: "",
      });
    } else if (name === "Entity" || name === "Escape") {
      edits.push({ from, to, text: unescapeMarkdown(doc.sliceString(from, to)) });
    }
    return undefined;
  });

  const pieces: (Span & { start: number; end: number; raw: boolean })[] = [];
  const output: string[] = [];
  let length = 0;
  const append = (from: number, to: number, text: string, raw: boolean) => {
    if (from >= to) return;
    output.push(text);
    pieces.push({ from, to, start: length, end: length + text.length, raw });
    length += text.length;
  };
  const rawText = (from: number, to: number) => doc.sliceString(from, to).replaceAll("\n", " ");
  let previous = span.from;
  for (const edit of edits.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (edit.from < previous || edit.to > span.to) continue;
    append(previous, edit.from, rawText(previous, edit.from), true);
    append(edit.from, edit.to, edit.text, false);
    previous = edit.to;
  }
  append(previous, span.to, rawText(previous, span.to), true);
  return {
    text: output.join(""),
    styles,
    projected(position: number) {
      const piece = pieces.find(({ from, to }) => from <= position && position < to);
      if (!piece) return position <= span.from ? 0 : length;
      return piece.start + (piece.raw ? position - piece.from : 0);
    },
    source(position: number, after: boolean) {
      const piece = pieces.find(({ start, end }) => start <= position && position < end);
      if (!piece) return after ? span.to : span.from;
      if (piece.raw) return piece.from + position - piece.start + Number(after);
      return after ? piece.to : piece.from;
    },
  };
}

function proseSentence(
  doc: Text,
  node: SyntaxNode,
  selected: Span,
  formulas: MathRange[],
): Span | null {
  const body = proseBounds(doc, node);
  if (body.from >= body.to) return null;
  const prose = projectProse(doc, node, body, formulas);
  if (!prose.text.trim()) return null;
  const segments = sentences.segment(prose.text);
  const locate = (position: number) =>
    segments.containing(Math.min(prose.text.length - 1, prose.projected(position)));
  const first = locate(selected.from);
  const last = locate(Math.max(selected.from, selected.to - 1));
  if (!first || !last) return null;
  let from = first.index;
  const to = last.index + last.segment.length;
  if (to === prose.text.length) {
    // When deleting the last sentence, remove the separator before it as well.
    while (from > 0 && /[ \t]/.test(prose.text[from - 1]!)) from -= 1;
  }
  const deletion = { from: prose.source(from, false), to: prose.source(to - 1, true) };
  for (const style of prose.styles) {
    if (from <= prose.projected(style.from) && prose.projected(style.to) <= to) {
      deletion.from = Math.min(deletion.from, style.from);
      deletion.to = Math.max(deletion.to, style.to);
    }
  }
  return deletion;
}

function inlineDeletion(doc: Text, tree: Tree, selected: Span, formulas: MathRange[]): Span | null {
  const first = doc.lineAt(selected.from);
  const last = doc.lineAt(Math.max(selected.from, selected.to - 1));
  const touched = { from: first.from, to: last.to };
  const physical = () => literalLines(doc, first.number, last.number);
  const metadata = scanFrontMatter(doc.sliceString(0, maxFrontMatterLength + 2));
  if (
    metadata
      ? first.from < metadata.nextLineFrom
      : isParagraphMetadataAt(doc, Math.min(doc.length, maxFrontMatterLength))
  )
    return null;
  if (
    scanFootnotes(doc.toString()).definitionList.some((definition) =>
      intersects(definition, touched),
    )
  )
    return null;
  const math = formulas.find((formula) => formula.display && intersects(formula, touched));
  if (math) return first.from >= math.bodyFrom && last.to <= math.bodyTo ? physical() : null;
  if (/^ {0,3}\$\$[ \t]*$/.test(first.text) || isOpenDisplayMathBefore(doc, tree, first.from))
    return null;

  const literals: SyntaxNode[] = [];
  tree.iterate({
    from: touched.from,
    to: touched.to,
    enter({ name, node }) {
      if (name !== "Table" && name !== "FencedCode" && name !== "CodeBlock") return;
      literals.push(node);
      return false;
    },
  });
  const code = literals[0];
  if (literals.length > 1 || code?.name === "Table") return null;
  if (code) {
    const block = nodeLines(doc, code);
    if (first.from < block.from || last.to > block.to) return null;
    if (code.name !== "FencedCode") return physical();
    const [open, close] = code.getChildren("CodeMark");
    if (!open) return null;
    const opening = doc.lineAt(open.from);
    const closing = close ? doc.lineAt(close.from) : null;
    if (first.number > opening.number && (!closing || last.number < closing.number))
      return physical();
    if (
      closing &&
      !code.getChildren("CodeText").some(({ from, to }) => doc.sliceString(from, to).trim()) &&
      !doc.sliceString(opening.from, open.from).trim()
    ) {
      return literalLines(doc, opening.number, closing.number);
    }
    return null;
  }

  if (first.number === last.number && !first.text.trim()) return physical();
  const node = proseAt(doc, tree, selected.from);
  const end = proseAt(doc, tree, Math.max(selected.from, selected.to - 1));
  if (
    !node &&
    selected.from === selected.to &&
    /^ *(?:(?:>\s*)+|(?:[-+*]|\d{1,9}[.)])[ \t]*)$/.test(first.text)
  )
    return physical();
  if (!node || !end || node.name !== end.name || node.from !== end.from || node.to !== end.to)
    return null;
  const bounds = proseBounds(doc, node);
  if (node.name.startsWith("Setext") && last.from > bounds.to) return null;
  if (bounds.from >= bounds.to && first.number === last.number && node.name.startsWith("ATX"))
    return physical();
  return proseSentence(doc, node, selected, formulas);
}

function syntaxGuards(doc: Text, tree: Tree) {
  const guarded: (Span & { name: string; depth: number })[] = [];
  const block = (name: string) => protectedBlocks.has(name) || headings.test(name);
  tree.iterate({
    enter({ name, node, from, to }) {
      if (!block(name) && !wrappers.has(name) && !inlineAtoms.has(name)) return;
      let depth = 0;
      for (let parent = node.parent; parent; parent = parent.parent)
        if (block(parent.name)) depth += 1;
      guarded.push({ ...(block(name) ? nodeLines(doc, node) : { from, to }), name, depth });
    },
  });
  return guarded;
}

/** Delete a prose sentence in inline mode or the selected physical lines in source/code. */
export function deleteCurrentLine(view: EditorView, sourceMode = false): boolean {
  const { state } = view;
  const { doc, selection } = state;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    selection.ranges.length !== 1
  )
    return false;
  const selected = selection.main;
  const tree = sourceMode ? null : quicknoteMarkdownParser.parse(new DocInput(doc));
  const formulas = tree ? scanMarkdownMath(doc.toString()) : [];
  const deletion = tree
    ? inlineDeletion(doc, tree, selected, formulas)
    : literalLines(
        doc,
        doc.lineAt(selected.from).number,
        doc.lineAt(Math.max(selected.from, selected.to - 1)).number,
      );
  if (!deletion || deletion.from >= deletion.to) return false;
  const changes = state.changes(deletion);
  const candidate = changes.apply(doc);
  if (tree) {
    const beforeHeader = scanFrontMatter(doc.sliceString(0, maxFrontMatterLength + 2));
    const afterHeader = scanFrontMatter(candidate.sliceString(0, maxFrontMatterLength + 2));
    if (beforeHeader?.to !== afterHeader?.to || beforeHeader?.yaml !== afterHeader?.yaml)
      return false;
    const before = syntaxGuards(doc, tree).filter(
      ({ from, to }) => !(deletion.from <= from && to <= deletion.to),
    );
    const after = syntaxGuards(candidate, quicknoteMarkdownParser.parse(new DocInput(candidate)));
    if (
      before.length !== after.length ||
      before.some(({ from, to, name, depth }, index) => {
        const actual = after[index]!;
        return (
          name !== actual.name ||
          depth !== actual.depth ||
          changes.mapPos(from) !== actual.from ||
          changes.mapPos(to) !== actual.to
        );
      })
    )
      return false;
    const display = formulas.filter(({ display }) => display);
    const rebuilt = scanMarkdownMath(candidate.toString()).filter(({ display }) => display);
    if (
      display.length !== rebuilt.length ||
      display.some(
        ({ from, to }, index) =>
          changes.mapPos(from) !== rebuilt[index]!.from ||
          changes.mapPos(to) !== rebuilt[index]!.to,
      )
    )
      return false;
  }
  const anchor = deletion.from;
  const transaction = state.update({
    changes,
    selection: { anchor },
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "delete.line",
  });
  if (
    view.state !== state ||
    !transaction.newDoc.eq(candidate) ||
    transaction.newSelection.main.head !== anchor
  )
    return false;
  view.dispatch(transaction);
  return view.state.doc.eq(candidate);
}

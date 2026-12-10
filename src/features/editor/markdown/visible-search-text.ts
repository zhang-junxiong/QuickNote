import { syntaxTree } from "@codemirror/language";
import { Text, type EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { scanFootnotes } from "./footnote-syntax";
import { linkReferenceKey, linkReferences, linkUrlFromNode } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { completeMarkdownTree, unescapeMarkdown } from "./markdown-readable-text";
import { scanMarkdownMath } from "./math-syntax";
import { tableLinkReferences } from "./table-inline";
import { decodeTablePipes, parseTableAt, tableCellBreakSpans } from "./table-model";

type Range = { from: number; to: number };
type Context = "body" | "table" | "literal";

export interface VisibleMatch extends Range {
  parts: readonly Range[];
  visibleFrom: number;
  visibleTo: number;
  replaceable: boolean;
  context: Context;
}

export interface VisibleSearchDocument {
  text: Text;
  mapMatch(from: number, to: number): VisibleMatch | null;
  matchText(from: number, to: number): string | null;
  selectionText(sourceFrom: number, sourceTo: number): string | null;
}

type Run = Range & {
  visibleFrom: number;
  visibleTo: number;
  atomic: boolean;
  replaceable: boolean;
};
type Group = Range & {
  visibleFrom: number;
  visibleTo: number;
  context: Context;
  runs: Run[];
};
type Patch = Range &
  ({ kind: "hide" | "barrier" } | { kind: "atom"; text: string; replaceable?: boolean });

const cache = new WeakMap<Text, VisibleSearchDocument>();
const markdown = new MarkdownIt();
const cellPrefix = "x ";
const heading = /^(?:ATX|Setext)Heading[1-6]$/u;
const hiddenStyleMarks = new Set([
  "CodeMark",
  "EmphasisMark",
  "StrikethroughMark",
  "TypographicMark",
  "TypographicEscape",
]);
const unsupportedInline = new Set(["Image", "QuickNoteImage", "HTMLTag"]);
const headingTextStarts = new WeakMap<Tree, Map<number, number>>();

/** First editable text in a rendered heading. Explicit jumps can also target unparsed, offscreen lines. */
export function inlineHeadingTextStart(state: EditorState, position: number, atStartOnly = false) {
  if (!Number.isInteger(position) || position < 0 || position > state.doc.length) return null;
  let tree = syntaxTree(state);
  if (atStartOnly && position >= tree.length && tree.length < state.doc.length)
    tree = completeMarkdownTree(state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolve(position, side);
    while (node && !heading.test(node.name)) node = node.parent;
    if (!node || (atStartOnly && node.from !== position)) continue;
    let starts = headingTextStarts.get(tree);
    if (!starts) {
      starts = new Map();
      headingTextStarts.set(tree, starts);
    }
    const cached = starts.get(node.from);
    if (cached !== undefined) return cached;
    let start = node.from;
    if (node.name.startsWith("ATX")) {
      const open = node.getChild("HeaderMark")!;
      start = open.to + /^[ \t]*/.exec(state.sliceDoc(open.to, node.to))![0].length;
    }
    // Formatting can nest at the first glyph, e.g. "# **`title`**".
    while (start < node.to) {
      const mark = node.resolve(start, 1);
      if (mark.from !== start) break;
      if (!hiddenStyleMarks.has(mark.name)) {
        const link = mark.parent;
        if (mark.name !== "LinkMark" || !link || link.from !== start) break;
        if (link.name !== "Link" && link.name !== "Autolink") break;
        const refs = link.getChild("URL") ? undefined : linkReferences(state, tree);
        if (!linkUrlFromNode(state, link, refs)) break;
      }
      start = mark.to;
    }
    starts.set(node.from, start);
    return start;
  }
  return null;
}

function firstAtOrAfter<T>(items: readonly T[], position: number, end: (item: T) => number) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (end(items[mid]!) <= position) low = mid + 1;
    else high = mid;
  }
  return low;
}

class Projection {
  private readonly groups: Group[] = [];
  private readonly chunks: string[] = [];
  private length = 0;

  project(
    source: string,
    range: Range,
    base: number,
    context: Context,
    patches: Patch[] = [],
    readOnly: Range[] = [],
  ) {
    let from = range.from;
    let cursor = from;
    let runs: Run[] = [];
    let readOnlyIndex = 0;
    const append = (
      start: number,
      end: number,
      value: string,
      atomic: boolean,
      replaceable: boolean,
    ) => {
      if (!value) return;
      while (readOnly[readOnlyIndex] && readOnly[readOnlyIndex]!.to <= start) readOnlyIndex += 1;
      if (!runs.length && this.groups.length) {
        // Search uses a single Text; the group map forbids crossing these boundaries.
        this.chunks.push("\n");
        this.length += 1;
      }
      const visibleFrom = this.length;
      this.chunks.push(value);
      this.length += value.length;
      runs.push({
        from: start + base,
        to: end + base,
        visibleFrom,
        visibleTo: this.length,
        atomic,
        replaceable:
          replaceable &&
          context !== "literal" &&
          !(readOnly[readOnlyIndex] && readOnly[readOnlyIndex]!.from < end),
      });
    };
    const appendPlain = (start: number, end: number) => {
      while (start < end) {
        while (readOnly[readOnlyIndex] && readOnly[readOnlyIndex]!.to <= start) readOnlyIndex += 1;
        const next = readOnly[readOnlyIndex];
        const boundary = next ? (start < next.from ? next.from : next.to) : end;
        const stop = Math.min(end, boundary);
        append(start, stop, source.slice(start, stop), false, true);
        start = stop;
      }
    };
    const finish = (end: number) => {
      if (!runs.length) return;
      this.groups.push({
        from: base + from,
        to: base + end,
        visibleFrom: runs[0]!.visibleFrom,
        visibleTo: this.length,
        context,
        runs,
      });
      runs = [];
    };
    patches.sort((a, b) => a.from - b.from || b.to - a.to);
    readOnly.sort((a, b) => a.from - b.from || b.to - a.to);
    for (const patch of patches) {
      if (patch.to <= cursor || patch.from >= range.to) continue;
      const start = Math.max(cursor, patch.from);
      const end = Math.min(range.to, patch.to);
      appendPlain(cursor, start);
      if (patch.kind === "barrier") {
        finish(start);
        from = end;
      } else if (patch.kind === "atom" && patch.from === start && patch.to === end) {
        append(start, end, patch.text, true, Boolean(patch.replaceable));
      }
      cursor = end;
    }
    appendPlain(cursor, range.to);
    finish(range.to);
  }

  finish(): VisibleSearchDocument {
    const text = Text.of(this.chunks.join("").split("\n"));
    const groups = this.groups;
    const mapMatch: VisibleSearchDocument["mapMatch"] = (visibleFrom, visibleTo) => {
      if (
        !Number.isInteger(visibleFrom) ||
        !Number.isInteger(visibleTo) ||
        visibleFrom < 0 ||
        visibleFrom >= visibleTo ||
        visibleTo > text.length
      )
        return null;
      const group = groups[firstAtOrAfter(groups, visibleFrom, (item) => item.visibleTo)];
      if (!group || visibleFrom < group.visibleFrom || visibleTo > group.visibleTo) return null;
      const parts: Range[] = [];
      let replaceable = true;
      const { runs } = group;
      for (
        let index = firstAtOrAfter(runs, visibleFrom, (run) => run.visibleTo);
        index < runs.length;
        index += 1
      ) {
        const run = runs[index]!;
        if (run.visibleFrom >= visibleTo) break;
        const start = Math.max(run.visibleFrom, visibleFrom);
        const end = Math.min(run.visibleTo, visibleTo);
        if (run.atomic && (start !== run.visibleFrom || end !== run.visibleTo)) return null;
        const from = run.atomic ? run.from : run.from + start - run.visibleFrom;
        const to = run.atomic ? run.to : run.from + end - run.visibleFrom;
        const previous = parts.at(-1);
        if (previous?.to === from) previous.to = to;
        else parts.push({ from, to });
        replaceable &&= run.replaceable;
      }
      if (!parts.length) return null;
      return {
        from: parts[0]!.from,
        to: parts.at(-1)!.to,
        parts,
        visibleFrom,
        visibleTo,
        replaceable: replaceable && parts.length === 1,
        context: group.context,
      };
    };
    return {
      text,
      mapMatch,
      matchText: (from, to) => (mapMatch(from, to) ? text.sliceString(from, to) : null),
      selectionText(from, to) {
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to) return null;
        const group = groups[firstAtOrAfter(groups, from, (item) => item.to)];
        if (!group || from < group.from || to > group.to) return null;
        const { runs } = group;
        let start: number | undefined;
        let end: number | undefined;
        for (
          let index = firstAtOrAfter(runs, from, (run) => run.to);
          index < runs.length;
          index += 1
        ) {
          const run = runs[index]!;
          if (run.from >= to) break;
          if (run.atomic && (from > run.from || to < run.to)) return null;
          start ??= run.visibleFrom + (run.atomic ? 0 : Math.max(0, from - run.from));
          end = run.visibleTo - (run.atomic ? 0 : Math.max(0, run.to - to));
          if (end - start > 100) return null;
        }
        return start !== undefined && end !== undefined && start < end
          ? text.sliceString(start, end)
          : null;
      },
    };
  }
}

function inlinePatches(
  source: string,
  node: SyntaxNode,
  isLink: (link: SyntaxNode) => boolean,
  table = false,
) {
  const patches: Patch[] = [];
  const readOnly: Range[] = [];
  const hide = (from: number, to: number) => patches.push({ from, to, kind: "hide" });
  const textEnd = (from: number, to: number) =>
    from + (source.slice(from, to).match(/^[ \t]*/u)?.[0].length ?? 0);
  node.cursor().iterate((current) => {
    const { name, from, to } = current;
    if (name === "Link" && isLink(current.node)) {
      const [open, close] = current.node.getChildren("LinkMark");
      if (open && close) {
        hide(open.from, open.to);
        hide(close.from, to);
      }
    } else if (name === "Autolink") {
      readOnly.push({ from, to });
      for (const mark of current.node.getChildren("LinkMark")) hide(mark.from, mark.to);
    } else if (name === "InlineCode" || (name === "URL" && current.node.parent?.name !== "Link")) {
      readOnly.push({ from, to });
    } else if (name === "Escape" || name === "Entity") {
      const raw = source.slice(from, to);
      const text = unescapeMarkdown(raw);
      if (raw !== text)
        patches.push({ from, to, text, kind: "atom", replaceable: name === "Entity" });
      return false;
    } else if (name === "HeaderMark") {
      if (node.name.startsWith("SetextHeading")) {
        hide(Math.max(node.from, from - 1), to);
      } else if (from === node.from) {
        hide(from, textEnd(to, node.to));
      } else {
        const padding = source.slice(node.from, from).match(/[ \t]*$/u)?.[0].length ?? 0;
        hide(from - padding, to);
      }
    } else if (name === "QuoteMark" || name === "TaskMarker") {
      hide(from, textEnd(to, Math.min(node.to, to + 1)));
    } else if (hiddenStyleMarks.has(name)) {
      hide(from, to);
    } else if (name === "HardBreak") {
      patches.push({ from, to, text: "\n", kind: "atom" });
    } else if (unsupportedInline.has(name)) {
      // A cell's supported <br> is handled as a visible newline below.
      if (!(table && name === "HTMLTag")) patches.push({ from, to, kind: "barrier" });
      return false;
    }
    return undefined;
  });
  return { patches, readOnly };
}

function projectTable(state: EditorState, start: number, projection: Projection) {
  const table = parseTableAt(state, start);
  if (!table) return;
  const references = tableLinkReferences(state.doc);
  for (const [row, ranges] of table.rowRanges.entries()) {
    for (const [column, range] of ranges.entries()) {
      const raw = table.sourceRows[row]?.[column] ?? "";
      if (!raw) continue;
      const offset = cellPrefix.length;
      const escapedPipes: number[] = [];
      const decoded = decodeTablePipes(raw, (position) => escapedPipes.push(position + offset));
      const source = cellPrefix + decoded;
      const paragraph = quicknoteMarkdownParser.parse(source).topNode.firstChild;
      if (!paragraph) continue;
      const { patches, readOnly } = inlinePatches(
        source,
        paragraph,
        (link) => {
          const url = link.getChild("URL");
          if (url) {
            const candidate = source.slice(url.from, url.to).replace(/^<(.+)>$/u, "$1");
            return (
              Boolean(candidate) &&
              markdown.validateLink(markdown.normalizeLink(unescapeMarkdown(candidate)))
            );
          }
          const label = link.getChild("LinkLabel");
          const [open, close, direct] = link.getChildren("LinkMark");
          if (!open || !close || direct) return false;
          const explicit = label ? source.slice(label.from + 1, label.to - 1) : "";
          const key = markdown.utils.normalizeReference(
            explicit || source.slice(open.to, close.from),
          );
          return Object.prototype.hasOwnProperty.call(references, key);
        },
        true,
      );
      for (const { from, to } of tableCellBreakSpans(decoded))
        patches.push({ from: from + offset, to: to + offset, text: "\n", kind: "atom" });
      for (const range of scanMarkdownMath(source))
        patches.push({ from: range.from, to: range.to, kind: "barrier" });
      const missing = escapedPipes.map((position, index) => position - index);
      const rawOffset = (position: number) =>
        position + firstAtOrAfter(missing, position, (pipe) => pipe + 1);
      const toRaw = <T extends Range>(range: T): T => ({
        ...range,
        from: rawOffset(range.from),
        to: rawOffset(range.to),
      });
      const rawPatches = patches.map(toRaw).sort((a, b) => a.from - b.from || b.to - a.to);
      let patchIndex = 0;
      const pipePatches: Patch[] = [];
      for (const from of escapedPipes) {
        while (rawPatches[patchIndex] && rawPatches[patchIndex]!.to <= from) patchIndex += 1;
        if (!(rawPatches[patchIndex] && rawPatches[patchIndex]!.from <= from))
          pipePatches.push({ from, to: from + 2, text: "|", kind: "atom" });
      }
      projection.project(
        cellPrefix + raw,
        { from: offset, to: offset + raw.length },
        range.from - offset,
        "table",
        [...rawPatches, ...pipePatches],
        readOnly.map(toRaw),
      );
    }
  }
}

/** Visible search data is immutable and cached by the normalized in-editor document. */
export function visibleSearchDocument(state: EditorState): VisibleSearchDocument {
  const cached = cache.get(state.doc);
  if (cached) return cached;
  const source = state.doc.toString();
  const tree = completeMarkdownTree(state);
  const projection = new Projection();
  const formulas = scanMarkdownMath(source);
  const barriers = [...formulas, ...scanFootnotes(source).markers]
    .map(({ from, to }) => ({ from, to, kind: "barrier" }) as const)
    .sort((a, b) => a.from - b.from || b.to - a.to);
  let references: ReturnType<typeof linkReferences> | undefined;
  let barrier = 0;
  const guards = ({ from, to }: Range) => {
    while (barriers[barrier] && barriers[barrier]!.to <= from) barrier += 1;
    const overlap: Patch[] = [];
    for (let index = barrier; barriers[index] && barriers[index]!.from < to; index += 1)
      overlap.push(barriers[index]!);
    return overlap;
  };
  tree.iterate({
    enter({ name, node, from, to }) {
      if (name === "Table") {
        if (
          node.parent?.name === "Document" &&
          !guards(node).some((range) => range.from <= from && to <= range.to)
        ) {
          projectTable(state, state.doc.lineAt(from).from, projection);
        }
        return false;
      }
      if (name === "CodeBlock" || name === "FencedCode") {
        if (guards(node).length) return false;
        const info = node.getChild("CodeInfo");
        if (
          info &&
          node.parent?.name === "Document" &&
          node.getChildren("CodeMark").length === 2 &&
          source.slice(info.from, info.to).trim().toLowerCase() === "mermaid"
        )
          return false;
        for (const code of node.getChildren("CodeText"))
          projection.project(source, code, 0, "literal");
        return false;
      }
      if (name === "Paragraph" || name === "Task" || heading.test(name)) {
        const { patches, readOnly } = inlinePatches(source, node, (link) => {
          if (link.getChild("URL")) return Boolean(linkUrlFromNode(state, link));
          const key = linkReferenceKey(link, (start, end) => source.slice(start, end));
          if (!key) return false;
          references ??= linkReferences(state, tree);
          return Boolean(references.get(key));
        });
        patches.push(...guards({ from, to }));
        projection.project(source, node, 0, "body", patches, readOnly);
        return false;
      }
      if (name === "LinkReference" || name === "HTMLBlock" || name === "CommentBlock") return false;
      return undefined;
    },
  });
  const result = projection.finish();
  cache.set(state.doc, result);
  return result;
}

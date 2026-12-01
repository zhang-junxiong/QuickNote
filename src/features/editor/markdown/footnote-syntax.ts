import { GFM, parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { maskFrontMatter } from "./front-matter-syntax";
import { scanMarkdownMath } from "./math-syntax";

export interface FootnoteReference {
  kind: "reference";
  label: string;
  key: string;
  from: number;
  to: number;
}

export interface FootnoteDefinition {
  kind: "definition";
  label: string;
  key: string;
  from: number;
  markerTo: number;
  bodyFrom: number;
  to: number;
  body: string;
}

interface Span {
  from: number;
  to: number;
}

export interface FootnoteIndex {
  definitions: ReadonlyMap<string, FootnoteDefinition>;
  definitionList: readonly FootnoteDefinition[];
  references: ReadonlyMap<string, readonly FootnoteReference[]>;
  numbers: ReadonlyMap<string, number>;
  markers: readonly (FootnoteReference | FootnoteDefinition)[];
  literal: readonly Span[];
}

const markdown = parser.configure(GFM);
const literalNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "Autolink",
  "URL",
  "LinkTitle",
  "LinkReference",
  "LinkLabel",
  "Image",
]);
const definitionContainers = new Set(["Blockquote", "ListItem", "Table"]);

export function normalizeFootnoteLabel(label: string): string {
  return label.normalize("NFC").toUpperCase().toLowerCase();
}

export function footnoteHasLinkSuffix(source: string, to: number): boolean {
  return source[to] === "(" || (source[to] === "[" && source[to + 1] !== "^");
}

function endOfLine(source: string, from: number) {
  const end = source.indexOf("\n", from);
  return end < 0 ? source.length : end;
}

function indentBody(line: string): string | null {
  const indent = /^(?: {0,3}\t| {4})/.exec(line);
  return indent ? line.slice(indent[0].length) : null;
}

/** Read one root definition, including continuation lines indented four spaces or one tab. */
export function footnoteDefinitionAt(source: string, lineFrom: number): FootnoteDefinition | null {
  const lineEnd = endOfLine(source, lineFrom);
  const line = source.slice(lineFrom, lineEnd).replace(/\r$/, "");
  const opening = /^( {0,3})\[\^([^\s[\]\\]+)\]:[ \t]*/u.exec(line);
  if (!opening) return null;
  const [, indent, label] = opening as RegExpExecArray & { 1: string; 2: string };
  const from = lineFrom + indent.length;
  const bodyFrom = lineFrom + opening[0].length;
  const body = [source.slice(bodyFrom, lineFrom + line.length)];
  let to = lineFrom + line.length;
  let pendingBlanks = 0;
  for (let next = lineEnd + 1; next < source.length;) {
    const end = endOfLine(source, next);
    const line = source.slice(next, end).replace(/\r$/, "");
    if (!line.trim()) {
      pendingBlanks += 1;
    } else {
      const continuation = indentBody(line);
      if (continuation === null) break;
      for (let index = 0; index < pendingBlanks; index += 1) body.push("");
      pendingBlanks = 0;
      body.push(continuation);
      to = next + line.length;
    }
    next = end + 1;
  }
  return {
    kind: "definition",
    label,
    key: normalizeFootnoteLabel(label),
    from,
    markerTo: from + label.length + 4,
    bodyFrom,
    to,
    body: body.join("\n"),
  };
}

function insideContainer(node: SyntaxNode | null, names: ReadonlySet<string>): boolean {
  while (node) {
    if (names.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

function isDefinitionLabel(source: string, node: SyntaxNode) {
  const owner = node.name === "LinkReference" ? node : node.parent;
  return (
    owner?.name === "LinkReference" && source[owner.from] === "[" && source[owner.from + 1] === "^"
  );
}

function isAdjacentFootnote(source: string, node: SyntaxNode): boolean {
  const parent = node.parent;
  return (
    node.name === "LinkLabel" &&
    parent?.name === "Link" &&
    source.startsWith("[^", node.from) &&
    /^\[\^[^\s[\]\\]+\]$/u.test(source.slice(parent.from, node.from))
  );
}

function isEscaped(source: string, position: number): boolean {
  let start = position;
  while (start > 0 && source[start - 1] === "\\") start -= 1;
  return (position - start) % 2 === 1;
}

function mergeSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans.sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = merged.at(-1);
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ from: span.from, to: span.to });
  }
  return merged;
}

/** A single source-offset index shared by editing, navigation and export. */
export function scanFootnotes(source: string): FootnoteIndex {
  const definitions = new Map<string, FootnoteDefinition>();
  const definitionList: FootnoteDefinition[] = [];
  const references = new Map<string, FootnoteReference[]>();
  const numbers = new Map<string, number>();
  const markers: (FootnoteReference | FootnoteDefinition)[] = [];
  if (!source.includes("[^"))
    return { definitions, definitionList, references, numbers, markers, literal: [] };

  const masked = maskFrontMatter(source);
  const tree = markdown.parse(masked);
  const protectedSpans: Span[] = scanMarkdownMath(masked);
  tree.iterate({
    enter({ name, from, to, node }) {
      if (!literalNodes.has(name)) return;
      if ((name === "LinkReference" || name === "LinkLabel") && isDefinitionLabel(masked, node))
        return;
      if (isAdjacentFootnote(masked, node)) return;
      protectedSpans.push({ from, to });
      return false;
    },
  });
  const literal = mergeSpans(protectedSpans);
  let span = 0;
  for (const candidate of masked.matchAll(/^ {0,3}\[\^/gm)) {
    const lineFrom = candidate.index;
    const from = lineFrom + candidate[0].length - 2;
    while (literal[span] && literal[span]!.to <= from) span += 1;
    if (literal[span] && literal[span]!.from <= from) continue;
    if (insideContainer(tree.resolveInner(from, 1), definitionContainers)) continue;
    const definition = footnoteDefinitionAt(source, lineFrom);
    if (!definition) continue;
    definitionList.push(definition);
    markers.push(definition);
    if (!definitions.has(definition.key)) definitions.set(definition.key, definition);
  }

  const definitionsByStart = new Set(definitionList.map(({ from }) => from));
  span = 0;
  for (const match of masked.matchAll(/\[\^([^\s[\]\\]+)\]/gu)) {
    const from = match.index;
    const to = from + match[0].length;
    while (literal[span] && literal[span]!.to <= from) span += 1;
    if (literal[span] && literal[span]!.from < to) continue;
    if (
      definitionsByStart.has(from) ||
      isEscaped(source, from) ||
      footnoteHasLinkSuffix(masked, to)
    )
      continue;
    const label = match[1]!;
    const key = normalizeFootnoteLabel(label);
    const reference: FootnoteReference = { kind: "reference", label, key, from, to };
    markers.push(reference);
    const occurrences = references.get(key);
    if (occurrences) occurrences.push(reference);
    else references.set(key, [reference]);
    if (definitions.has(key) && !numbers.has(key)) numbers.set(key, numbers.size + 1);
  }
  markers.sort((left, right) => left.from - right.from);
  return { definitions, definitionList, references, numbers, markers, literal };
}

export function footnoteMarkerInIndex(index: FootnoteIndex, position: number) {
  let start = 0;
  let end = index.markers.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (index.markers[middle]!.from <= position) start = middle + 1;
    else end = middle;
  }
  const marker = index.markers[start - 1];
  const to = marker?.kind === "definition" ? marker.markerTo : marker?.to;
  return to !== undefined && position < to ? marker! : null;
}

import { GFM, parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { maskFrontMatter } from "./front-matter-syntax";

/** Half-open UTF-16 range. Offsets always refer to the unchanged Markdown source. */
export interface MathRange {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
  tex: string;
  display: boolean;
}

// Base GFM is sufficient to recognize code/link nodes and avoids a dependency
// on QuickNote's extension list, which may itself consume the math grammar.
const markdown = parser.configure(GFM);
const literalNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "LinkReference",
  "Autolink",
  "URL",
  "LinkTitle",
  "LinkLabel",
]);
const nestedBlockNodes = new Set(["Blockquote", "ListItem", "Table"]);
const blockDelimiter = /^ {0,3}\$\$[ \t]*\r?$/;

function isEscaped(source: string, position: number): boolean {
  let start = position;
  while (start > 0 && source[start - 1] === "\\") start -= 1;
  return (position - start) % 2 === 1;
}

function isSpace(character: string | undefined): boolean {
  return character === undefined || /\s/u.test(character);
}

/** Match one dollar-delimited formula on its physical line. Currency stays literal. */
export function inlineMathAt(
  source: string,
  from: number,
  limit = source.length,
): MathRange | null {
  if (
    from < 0 ||
    source[from] !== "$" ||
    source[from - 1] === "$" ||
    source[from + 1] === "$" ||
    from + 1 >= limit ||
    isSpace(source[from + 1]) ||
    isEscaped(source, from)
  ) {
    return null;
  }

  // A literal unescaped dollar is not part of a TeX expression. Stop at the
  // first one, even if it turns out to be currency or another opening delimiter.
  for (let end = from + 1; end < Math.min(limit, source.length); end += 1) {
    const character = source[end];
    if (character === "\n" || character === "\r") return null;
    if (character !== "$" || isEscaped(source, end)) continue;
    if (
      isSpace(source[end - 1]) ||
      source[end + 1] === "$" ||
      /[0-9]/.test(source[end + 1] ?? "")
    ) {
      return null;
    }
    return {
      from,
      to: end + 1,
      bodyFrom: from + 1,
      bodyTo: end,
      tex: source.slice(from + 1, end),
      display: false,
    };
  }
  return null;
}

function endOfLine(source: string, from: number): number {
  const next = source.indexOf("\n", from);
  return next < 0 ? source.length : next;
}

/** Match standalone double-dollar lines. The range begins at the opener's full line start. */
export function displayMathAt(
  source: string,
  lineFrom: number,
  limit = source.length,
): MathRange | null {
  if (lineFrom < 0 || (lineFrom > 0 && source[lineFrom - 1] !== "\n")) return null;
  const openingEnd = endOfLine(source, lineFrom);
  if (openingEnd >= limit || !blockDelimiter.test(source.slice(lineFrom, openingEnd))) {
    return null;
  }

  const bodyFrom = openingEnd + 1;
  let from = bodyFrom;
  while (from < limit) {
    const lineEnd = endOfLine(source, from);
    if (lineEnd > limit) return null;
    const line = source.slice(from, lineEnd);
    if (blockDelimiter.test(line)) {
      if (from === bodyFrom) return null;
      // Don't include the separating newline or CR in the formula body.
      const bodyTo = source[from - 2] === "\r" ? from - 2 : from - 1;
      return {
        from: lineFrom,
        to: line.endsWith("\r") ? lineEnd - 1 : lineEnd,
        bodyFrom,
        bodyTo,
        tex: source.slice(bodyFrom, bodyTo).trim(),
        display: true,
      };
    }
    // Pandoc display math can't span a blank paragraph.
    if (!line.trim()) return null;
    from = lineEnd + 1;
  }
  return null;
}

function markerLineStart(source: string, marker: number): number | null {
  let from = marker;
  while (from > 0 && marker - from < 3 && source[from - 1] === " ") from -= 1;
  return from === 0 || source[from - 1] === "\n" ? from : null;
}

function insideContainer(start: SyntaxNode): boolean {
  let node: SyntaxNode | null = start;
  while (node) {
    if (nestedBlockNodes.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/** Locate formulas without reading dollars from Markdown code, HTML or link destinations. */
export function scanMarkdownMath(content: string): MathRange[] {
  if (!content.includes("$")) return [];
  const source = maskFrontMatter(content);
  let marker = source.indexOf("$");
  if (marker < 0) return [];
  const tree = markdown.parse(source);
  const math: MathRange[] = [];
  let cursor = 0;
  function advance(to: number) {
    cursor = to;
    if (marker >= 0 && marker < cursor) marker = source.indexOf("$", cursor);
  }

  const scan = (limit: number) => {
    while (marker >= 0 && marker < limit) {
      const lineFrom = source[marker + 1] === "$" ? markerLineStart(source, marker) : null;
      const display =
        lineFrom !== null && lineFrom >= cursor && !insideContainer(tree.resolveInner(marker, 1))
          ? displayMathAt(source, lineFrom)
          : null;
      const formula = display ?? inlineMathAt(source, marker, limit);
      if (formula) math.push(formula);
      advance(formula?.to ?? marker + 1);
    }
  };
  tree.iterate({
    enter({ name, from, to }) {
      if (!literalNodes.has(name)) return;
      scan(from);
      // A display delimiter that opens before this literal node owns all its
      // TeX, even if plain Markdown would treat some of the formula as code/HTML.
      if (cursor <= from) advance(to);
      return false;
    },
  });
  scan(source.length);
  return math;
}

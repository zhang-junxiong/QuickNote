import type { Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { quicknoteMarkdownParser as markdown } from "@/features/editor/markdown/markdown-extensions";
import { scanMarkdownMath } from "@/features/editor/markdown/math-syntax";

export interface DocumentHeading {
  position: number;
  level: number;
  text: string;
}

export interface QuickOpenHeading {
  label: string;
  position: number;
  level: number;
  context?: string;
}

const unescape = new MarkdownIt().utils.unescapeAll;
const namedAnchorOpening = /^<a\s+((?:[^<>"']|"[^"]*"|'[^']*')*)>/i;
const hiddenHeadingSyntax = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "TypographicMark",
  "TypographicEscape",
  "CodeMark",
  "LinkMark",
  "LinkLabel",
  "LinkTitle",
  "HTMLTag",
]);

function outlineSource(content: string): string {
  // CodeMirror stores CRLF input as LF. Use the same UTF-16 offsets for jumps.
  const source = content.replace(/\r\n?/g, "\n");
  if (!/(?:^|\n) {0,3}\$\$[\t ]*(?:\n|$)/.test(source)) return source;

  // Markdown-looking text in display math is TeX, including headings and anchors.
  let offset = 0;
  let masked = "";
  for (const { from, to, display } of scanMarkdownMath(source)) {
    if (!display) continue;
    masked += source.slice(offset, from) + source.slice(from, to).replace(/[^\n]/g, " ");
    offset = to;
  }
  return masked + source.slice(offset);
}

export function documentHeadings(content: string): DocumentHeading[] {
  return parseDocumentOutline(content).headings;
}

/** Number headings in source order beneath their nearest existing shallower ancestor. */
export function numberDocumentHeadings(
  headings: readonly DocumentHeading[],
): ReadonlyMap<number, string> {
  const numbers = new Map<number, string>();
  const ancestors: Array<{ level: number; label: string; children: number }> = [];
  let roots = 0;
  for (const { position, level } of headings) {
    while (ancestors.length && ancestors.at(-1)!.level >= level) ancestors.pop();
    const parent = ancestors.at(-1);
    if (parent) parent.children += 1;
    else roots += 1;
    const label = parent ? `${parent.label}.${parent.children}` : String(roots);
    numbers.set(position, label);
    ancestors.push({ level, label, children: 0 });
  }
  return numbers;
}

/** Parse the same normalized, display-math-aware source used for outline and link positions. */
export function parseDocumentOutline(content: string) {
  const source = outlineSource(content);
  const tree = markdown.parse(source);
  return { source, tree, ...headingsInTree(source, tree) };
}

/** Describe headings in source order, including their parents and duplicate occurrences. */
export function describeDocumentHeadings(
  headings: readonly DocumentHeading[],
  include: (heading: DocumentHeading) => boolean = () => true,
): QuickOpenHeading[] {
  const parents: DocumentHeading[] = [];
  const occurrences = new Map<string, number>();
  const totals = new Map<string, number>();
  const selected = new Set(headings.filter(include));
  for (const { text } of selected) totals.set(text, (totals.get(text) ?? 0) + 1);
  const result: QuickOpenHeading[] = [];
  for (const heading of headings) {
    while (parents.length && parents.at(-1)!.level >= heading.level) parents.pop();
    if (selected.has(heading)) {
      const { text: label, level, position } = heading;
      const count = (occurrences.get(label) ?? 0) + 1;
      occurrences.set(label, count);
      const context = parents.map((parent) => parent.text);
      if ((totals.get(label) ?? 0) > 1) context.push(`第 ${count} 处`);
      result.push({ label, position, level, context: context.join(" › ") || undefined });
    }
    parents.push(heading);
  }
  return result;
}

/** Return the most recent heading at or above a CodeMirror document offset. */
export function documentHeadingAt(
  headings: readonly DocumentHeading[],
  position: number,
): DocumentHeading | null {
  let low = 0;
  let high = headings.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (headings[middle]!.position <= position) low = middle + 1;
    else high = middle;
  }
  return headings[low - 1] ?? null;
}

interface HeadingAnchorBase {
  position: number;
  base: string;
  readme: string;
}

function headingsInTree(source: string, tree: Tree) {
  const headings: DocumentHeading[] = [];
  const bases: HeadingAnchorBase[] = [];
  tree.iterate({
    enter({ name, node, from, to }) {
      const match = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (!match) return;
      const [marker, trailingMarker] = node.getChildren("HeaderMark");
      const start = match[1] === "ATX" ? (marker?.to ?? from) : from;
      const end = match[1] === "Setext" ? (marker?.from ?? to) : (trailingMarker?.from ?? to);
      let current = start;
      let legacy = "";
      let visible = "";
      function appendProse(to: number) {
        const text = source.slice(current, to);
        legacy += text;
        visible += unescape(text);
      }
      node.cursor().iterate(({ name: child, from: left, to: right, node: part }) => {
        if (left < current || right > end) return;
        if (child === "InlineCode") {
          const [open, close] = part.getChildren("CodeMark");
          if (open && close) {
            appendProse(left);
            const raw = source.slice(open.to, close.from);
            legacy += raw;
            const code = raw.replace(/\n/g, " ");
            visible += /^ .* $/.test(code) && /[^ ]/.test(code) ? code.slice(1, -1) : code;
            current = right;
            return false;
          }
        }
        const isLinkDestination =
          child === "URL" && /^(?:Link|Image)$/.test(part.parent?.name ?? "");
        if (!hiddenHeadingSyntax.has(child) && !isLinkDestination) return;
        appendProse(left);
        current = right;
        return false;
      });
      appendProse(end);
      const text = visible.trim().replace(/\s+/g, " ");
      if (text) {
        headings.push({ position: from, level: Number(match[2]), text });
        // Keep copied addresses stable even for old notes whose code spans
        // were previously unescaped as prose. README aliases are inbound only.
        const base = slug(unescape(legacy));
        const readme = visible
          .trim()
          .normalize("NFC")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "")
          .replace(/ /g, "-");
        bases.push({ position: from, base, readme });
      }
    },
  });
  return { headings, bases };
}

function slug(text: string): string {
  return text
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

export function decodeDocumentFragment(fragment: string): string | null {
  try {
    const name = decodeURIComponent(fragment).normalize("NFC");
    return name && ![...name].some((character) => character.charCodeAt(0) < 32) ? name : null;
  } catch {
    return null;
  }
}

function anchorAttributeNames(attributes: string): string[] {
  const names: string[] = [];
  for (const attribute of attributes.matchAll(
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g,
  )) {
    if (!/^(id|name)$/i.test(attribute[1] ?? "")) continue;
    const value = unescape(attribute[2] ?? attribute[3] ?? attribute[4] ?? "").normalize("NFC");
    if (value && ![...value].some((character) => character.charCodeAt(0) < 32)) names.push(value);
  }
  return names;
}

/** Read the inert ID/name attributes of an opening tag or standalone empty anchor. */
export function namedAnchorNames(tag: string): string[] {
  const opening = namedAnchorOpening.exec(tag);
  if (!opening || !/^(?:\s*<\/a\s*>\s*)?$/i.test(tag.slice(opening[0].length))) return [];
  return anchorAttributeNames(opening[1]!);
}

function namedAnchors(source: string, tree: Tree): Map<string, number> {
  const anchors = new Map<string, number>();
  tree.iterate({
    enter({ name: type, from, to }) {
      if (type !== "HTMLTag" && type !== "HTMLBlock") return;
      const raw = source.slice(from, to);
      const trimmed = raw.trimStart();
      // Recognize the first tag only; markup deeper in a raw block may be inert text.
      const opening = namedAnchorOpening.exec(trimmed);
      if (!opening) return;
      const position = from + raw.length - trimmed.length;
      for (const value of anchorAttributeNames(opening[1]!)) {
        if (!anchors.has(value)) anchors.set(value, position);
      }
    },
  });
  return anchors;
}

function anchorsForHeadings(
  positions: readonly HeadingAnchorBase[],
  named: ReadonlyMap<string, number>,
) {
  const counts = new Map<string, number>();
  for (const { base } of positions) counts.set(base, (counts.get(base) ?? 0) + 1);

  // Reserve actual headings and explicit anchors so every copied heading link has one target.
  const reserved = new Set([...counts.keys(), ...named.keys()]);
  const nextSuffix = new Map<string, number>();
  const anchors = new Map<number, string>();
  for (const { position, base } of positions) {
    if (!base) continue;
    if (counts.get(base) === 1 && !named.has(base)) {
      anchors.set(position, base);
      continue;
    }

    // Typora numbers repeated titles beginning with -1.
    let suffix = nextSuffix.get(base) ?? 1;
    while (reserved.has(`${base}-${suffix}`)) suffix += 1;
    const anchor = `${base}-${suffix}`;
    reserved.add(anchor);
    anchors.set(position, anchor);
    nextSuffix.set(base, suffix + 1);
  }
  return anchors;
}

function indexHeadingLinks(content: string) {
  const { source, tree, headings, bases } = parseDocumentOutline(content);
  const anchors = anchorsForHeadings(bases, namedAnchors(source, tree));
  for (const [position, anchor] of anchors) anchors.set(position, "#" + encodeURIComponent(anchor));
  return { headings, anchors };
}

/** Address to put in a regular Markdown link, keyed by each heading's source position. */
export function documentHeadingAnchors(content: string): ReadonlyMap<number, string> {
  return indexHeadingLinks(content).anchors;
}

export function documentHeadingsWithAnchors(content: string) {
  const { headings, anchors } = indexHeadingLinks(content);
  return headings.map((heading) => ({ ...heading, href: anchors.get(heading.position) ?? null }));
}

/** Resolve an explicit anchor or a heading fragment to its CodeMirror UTF-16 position. */
export function documentAnchorPosition(content: string, name: string): number | null {
  return createDocumentAnchorResolver(content)(name);
}

/** Index once when resolving several links in the same document. */
export function createDocumentAnchorResolver(content: string): (name: string) => number | null {
  const { named, positions } = documentAnchorTargets(parseDocumentOutline(content));
  return (name) => named.get(name) ?? positions.get(slug(name)) ?? null;
}

/** Keep named and generated lookup keys distinct, including the unnumbered fallback. */
export function documentAnchorTargets({
  source,
  tree,
  bases,
}: ReturnType<typeof parseDocumentOutline>) {
  const named = namedAnchors(source, tree);
  const positions = new Map<string, number>();
  for (const [position, anchor] of anchorsForHeadings(bases, named)) {
    positions.set(anchor, position);
  }
  // An unnumbered link to a repeated heading still finds the first occurrence.
  const readmeTargets = new Map<string, number | null>();
  for (const { position, base, readme } of bases) {
    if (base && !positions.has(base)) positions.set(base, position);
    if (readme) readmeTargets.set(readme, readmeTargets.has(readme) ? null : position);
  }
  for (const [alias, position] of readmeTargets) {
    if (position !== null && !positions.has(alias) && !named.has(alias)) {
      positions.set(alias, position);
    }
  }
  return { named, positions };
}

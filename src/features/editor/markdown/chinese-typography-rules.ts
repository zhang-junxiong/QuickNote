export type ChineseTypographyAction = "spacing" | "quotes";

interface TextRange {
  from: number;
  to: number;
}

interface TypographyEdit extends TextRange {
  insert: string;
}

const han = /^\p{Script=Han}$/u;
const latin = /^\p{Script=Latin}$/u;
const asciiDigit = /^[0-9]$/;
const mark = /^\p{Mark}$/u;
const leadingQuoteContext = /^[\s([{“‘「『]$/u;
const closingQuotes: Readonly<Record<string, string | undefined>> = {
  "”": "“",
  "’": "‘",
  "」": "「",
  "』": "『",
};
const replacements: Readonly<Record<string, string | undefined>> = {
  "“": "「",
  "”": "」",
  "‘": "『",
  "’": "』",
};
const openingQuotes = new Set(Object.values(closingQuotes));

function codePointAt(source: string, position: number): string {
  const value = source.codePointAt(position);
  return value === undefined ? "" : String.fromCodePoint(value);
}

function codePointBefore(source: string, position: number): string {
  if (position <= 0) return "";
  const low = source.charCodeAt(position - 1);
  const high = source.charCodeAt(position - 2);
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
    ? source.slice(position - 2, position)
    : source[position - 1]!;
}

function spacingEdits(source: string, range: TextRange, edits: TypographyEdit[]): void {
  let previous: "han" | "western" | null = null;
  for (let from = range.from; from < range.to;) {
    const base = codePointAt(source, from);
    let to = from + base.length;
    // Preserve decomposed accents and ideographic variation selectors. An
    // ASCII digit with a combining enclosure (such as a keycap) is not a digit here.
    for (let next = codePointAt(source, to); mark.test(next); next = codePointAt(source, to))
      to += next.length;
    if (to > range.to) return;
    const kind = han.test(base)
      ? "han"
      : latin.test(base) || (to - from === 1 && asciiDigit.test(base))
        ? "western"
        : null;
    if (previous && kind && previous !== kind) edits.push({ from, to: from, insert: " " });
    previous = kind;
    from = to;
  }
}

function isWesternWordAt(character: string): boolean {
  return latin.test(character) || asciiDigit.test(character);
}

function isApostrophe(source: string, position: number): boolean {
  if (!isWesternWordAt(codePointAt(source, position + 1))) return false;
  // Inspect full-source neighbors even when the selection cuts off the end of
  // this word. Examples include O’Brien, 1990’s, and leading ’tis or ’90s.
  let from = position;
  let before = codePointBefore(source, from);
  while (mark.test(before)) {
    from -= before.length;
    before = codePointBefore(source, from);
  }
  return !before || isWesternWordAt(before) || leadingQuoteContext.test(before);
}

function ambiguousPossessive(source: string, position: number): boolean {
  if (
    !/^[sS]$/.test(source[position - 1] ?? "") ||
    !latin.test(codePointBefore(source, position - 1))
  )
    return false;
  let after = position + 1;
  while (/^[ \t\u00a0]$/.test(source[after] ?? "")) after++;
  if (after === position + 1 || !latin.test(codePointAt(source, after))) return false;

  // `students’ notes’` and `James’ … dogs’` offer competing closers. Preserve
  // that single-quote run when context cannot tell an apostrophe from a quote.
  const boundary = /[“”‘’「」『』\r\n.!?。！？]/gu;
  boundary.lastIndex = after;
  for (let next = boundary.exec(source); next; next = boundary.exec(source)) {
    if (next[0] !== "’") return false;
    if (!isApostrophe(source, next.index)) return true;
  }
  return false;
}

function quoteEdits(
  source: string,
  range: TextRange,
  edits: TypographyEdit[],
  acceptCloser?: (position: number) => boolean,
): void {
  const stack: { from: number; opening: string }[] = [];
  const openCounts = new Map<string, number>();
  for (let from = range.from; from < range.to; from++) {
    const quote = source[from]!;
    if (openingQuotes.has(quote)) {
      stack.push({ from, opening: quote });
      openCounts.set(quote, (openCounts.get(quote) ?? 0) + 1);
      continue;
    }
    const expected = closingQuotes[quote];
    if (!expected || !openCounts.get(expected) || (quote === "’" && isApostrophe(source, from)))
      continue;

    // Once delimiters cross, an ensuing closer could belong to any displaced
    // opener. Drop the unresolved group so it cannot close an older quote.
    if (stack.at(-1)?.opening !== expected) {
      stack.length = 0;
      openCounts.clear();
      continue;
    }
    const opener = stack.pop()!;
    openCounts.set(expected, openCounts.get(expected)! - 1);
    const openReplacement = replacements[expected];
    const closeReplacement = replacements[quote];
    if (
      openReplacement &&
      closeReplacement &&
      (!acceptCloser || acceptCloser(from)) &&
      !(quote === "’" && ambiguousPossessive(source, from))
    ) {
      edits.push(
        { from: opener.from, to: opener.from + 1, insert: openReplacement },
        { from, to: from + 1, insert: closeReplacement },
      );
    }
  }
}

/** Return original UTF-16 edits confined to each caller-approved prose range. */
export function chineseTypographyEdits(
  source: string,
  ranges: readonly TextRange[],
  action: ChineseTypographyAction,
): TypographyEdit[] {
  const edits: TypographyEdit[] = [];
  const editRange = action === "spacing" ? spacingEdits : quoteEdits;
  for (const range of ranges) {
    if (
      Number.isInteger(range.from) &&
      Number.isInteger(range.to) &&
      0 <= range.from &&
      range.from < range.to &&
      range.to <= source.length
    )
      editRange(source, range, edits);
  }
  return edits.sort((left, right) => left.from - right.from);
}

/** Inspect the typed text and at most one adjacent Unicode cluster on each side. */
export function hasTypedSpacingBoundary(source: string, from: number, to: number): boolean {
  let start = from;
  let before: string;
  do {
    before = codePointBefore(source, start);
    start -= before.length;
  } while (mark.test(before));
  let end = to + codePointAt(source, to).length;
  for (let next = codePointAt(source, end); mark.test(next); next = codePointAt(source, end))
    end += next.length;
  const edits: TypographyEdit[] = [];
  spacingEdits(source, { from: start, to: end }, edits);
  return edits.some((edit) => from <= edit.from && edit.from <= to);
}

export function typedChineseTypographyEdits(
  source: string,
  ranges: readonly TextRange[],
  typed: TextRange,
  spacing: boolean,
  cornerQuotes: boolean,
): TypographyEdit[] {
  const edits: TypographyEdit[] = [];
  for (const range of ranges) {
    if (range.to < typed.from || typed.to < range.from) continue;
    if (spacing) {
      const candidates: TypographyEdit[] = [];
      spacingEdits(source, range, candidates);
      edits.push(...candidates.filter(({ from }) => typed.from <= from && from <= typed.to));
    }
    if (cornerQuotes)
      quoteEdits(source, range, edits, (position) => typed.from <= position && position < typed.to);
  }
  return edits.sort((left, right) => left.from - right.from);
}

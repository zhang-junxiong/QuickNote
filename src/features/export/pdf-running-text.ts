export interface PdfRunningText {
  header?: string;
  footer?: string;
}

export const PDF_RUNNING_TEXT_MAX_LENGTH = 160;
const variable = /\$\{(title|pageNo|pageCount|totalPages)\}/g;
const runningTextFont = '9pt "Microsoft YaHei", "Segoe UI", sans-serif';
const glyphs = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const widthInsetPx = 6;

type ContentPart = string | { counter: "page" | "pages" };
type MeasureText = (text: string) => number;

function prefix(value: string, length: number): string {
  return value.slice(0, length).replace(/[\ud800-\udbff]$/, "");
}

function singleLine(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .replace(/[\ud800-\udfff]/gu, "\uFFFD")
    .trim();
}

function shortenTitle(title: string, length: number): string {
  if (title.length <= length) return title;
  return length ? prefix(title, length - 1).trimEnd() + "…" : "";
}

function cssString(value: string): string {
  // CSS strings live in an HTML raw-text element. Escape '<' as well as CSS delimiters.
  return (
    '"' + value.replace(/["\\<>]/g, (char) => "\\" + char.charCodeAt(0).toString(16) + " ") + '"'
  );
}

function templateParts(template: string, title: string): ContentPart[] {
  const source = singleLine(prefix(template, PDF_RUNNING_TEXT_MAX_LENGTH));
  const placeholders = [...source.matchAll(variable)];
  const titleCount = placeholders.filter((match) => match[1] === "title").length;
  const literalLength = placeholders.reduce(
    (length, match) => length - match[0].length,
    source.length,
  );
  const shortTitle = titleCount
    ? shortenTitle(title, Math.floor((PDF_RUNNING_TEXT_MAX_LENGTH - literalLength) / titleCount))
    : "";
  const parts: ContentPart[] = [];
  let literal = "";
  let next = 0;
  for (const match of placeholders) {
    literal += source.slice(next, match.index);
    next = match.index + match[0].length;
    if (match[1] === "title") {
      literal += shortTitle;
      continue;
    }
    if (literal) parts.push(literal);
    literal = "";
    parts.push({ counter: match[1] === "pageNo" ? "page" : "pages" });
  }
  literal += source.slice(next);
  if (literal && (parts.length || literal.trim())) parts.push(literal);
  return parts;
}

function textMeasurer(): MeasureText {
  if (typeof OffscreenCanvas !== "undefined") {
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    if (context) {
      context.font = runningTextFont;
      return (text) => context.measureText(text).width;
    }
  }
  // A conservative 12 px per ASCII character, with more room for other scripts and emoji.
  return (text) => Array.from(text).reduce((width, char) => width + (char < "\u0080" ? 12 : 16), 0);
}

function fitPrefix(text: string, budget: number, measure: MeasureText): string {
  let end = 0;
  for (const { index, segment } of glyphs.segment(text)) {
    const next = index + segment.length;
    if (measure(text.slice(0, next)) > budget) break;
    end = next;
  }
  return text.slice(0, end).trimEnd();
}

function fitParts(
  parts: ContentPart[],
  printableWidthPx: number,
  measure: MeasureText,
  box: "页眉" | "页脚",
): ContentPart[] {
  const width = printableWidthPx - widthInsetPx;
  const counters = parts.filter((part) => typeof part !== "string").length;
  const counterWidth = Math.max(...Array.from("0123456789", (digit) => measure(digit.repeat(6))));
  const literalBudget = width - counters * counterWidth;
  if (counters && literalBudget < 0) {
    throw new Error(`${box}的页码占位符超出可打印宽度。请减少占位符或减小左右边距。`);
  }
  const literalWidth = parts.reduce(
    (total, part) => total + (typeof part === "string" ? measure(part) : 0),
    0,
  );
  if (literalWidth <= literalBudget) return parts;

  const ellipsis = literalBudget >= measure("…") ? "…" : "";
  let excess = literalWidth + measure(ellipsis) - Math.max(0, literalBudget);
  let lastShortened = -1;
  const fitted = parts.map((part, index) => {
    // Keep suffixes such as " 页", and shorten the earlier literal fragments first.
    if (typeof part !== "string" || excess <= 0) return part;
    const original = measure(part);
    const shortened = fitPrefix(part, original - excess, measure);
    excess -= original - measure(shortened);
    lastShortened = index;
    return shortened;
  });
  const lastLiteral = fitted[lastShortened];
  if (typeof lastLiteral === "string") fitted[lastShortened] = lastLiteral + ellipsis;
  return fitted;
}

function cssContent(parts: ContentPart[]): string {
  return parts
    .map((part) =>
      typeof part === "string" ? (part ? cssString(part) : "") : `counter(${part.counter})`,
    )
    .filter(Boolean)
    .join(" ");
}

/** Produce PDF print margin boxes with fixed CSS and text-only authored content. */
export function pdfRunningTextCss(
  options: (PdfRunningText & { printableWidthPx?: number }) | undefined,
  title: string,
): string {
  if (!options) return "";
  const normalizedTitle = singleLine(title);
  const width = options.printableWidthPx;
  const measure = width !== undefined && Number.isFinite(width) ? textMeasurer() : null;
  const content = (template: string, box: "页眉" | "页脚") => {
    const parts = templateParts(template, normalizedTitle);
    return cssContent(
      width !== undefined && measure ? fitParts(parts, width, measure, box) : parts,
    );
  };
  const header = content(options.header ?? "", "页眉");
  const footer = content(options.footer ?? "", "页脚");
  if (!header && !footer) return "";
  const styles = `font: ${runningTextFont}; color: #3f4652; text-align: center; vertical-align: middle; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`;
  const boxes = [
    header && "    @top-center { content: " + header + "; " + styles + " }",
    footer && "    @bottom-center { content: " + footer + "; " + styles + " }",
  ].filter(Boolean);
  return "\n@media print {\n  @page {\n" + boxes.join("\n") + "\n  }\n}";
}

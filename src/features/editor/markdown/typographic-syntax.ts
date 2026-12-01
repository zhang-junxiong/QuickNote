import type { DelimiterType, MarkdownConfig, MarkdownParser } from "@lezer/markdown";
import type { Delimiter, MarkdownIt, StateInline, Token } from "markdown-it";
import { useMarkdownCjkStrong } from "./cjk-strong";

export const typographicNodeTags = {
  Highlight: "mark",
  Subscript: "sub",
  Superscript: "sup",
  Underline: "u",
} as const;

type TypographicNode = keyof typeof typographicNodeTags;
const mark = "TypographicMark";

interface PairedSyntax {
  delimiter: DelimiterType;
  marker: number;
  node: TypographicNode;
}

function pairedSyntax(node: TypographicNode, id: number): PairedSyntax {
  return { delimiter: { resolve: node, mark }, marker: 0x110000 + id, node };
}

const highlight = pairedSyntax("Highlight", 0);
const htmlAliases = new Map<string, PairedSyntax>([
  ["mark", pairedSyntax("Highlight", 1)],
  ["sub", pairedSyntax("Subscript", 2)],
  ["sup", pairedSyntax("Superscript", 3)],
  ["u", pairedSyntax("Underline", 4)],
  ["ins", pairedSyntax("Underline", 5)],
]);
const pairedByMarker = new Map(
  [highlight, ...htmlAliases.values()].map((syntax) => [syntax.marker, syntax]),
);

const space = /\s/u;

function pairedMarkAt(source: string, from: number, limit: number) {
  if (source[from] === "=" && source[from + 1] === "=") {
    const to = from + 2;
    if (to > limit || source[from - 1] === "=" || source[to] === "=") return null;
    const before = source[from - 1];
    const after = to < limit ? source[to] : undefined;
    return {
      syntax: highlight,
      to,
      open: after !== undefined && !space.test(after),
      close: before !== undefined && !space.test(before),
    };
  }
  if (source[from] !== "<") return null;
  const tag = /^<(\/?)(mark|sub|sup|u|ins)>/iu.exec(source.slice(from, Math.min(limit, from + 7)));
  if (!tag) return null;
  return {
    syntax: htmlAliases.get(tag[2]!.toLowerCase())!,
    to: from + tag[0].length,
    open: !tag[1],
    close: Boolean(tag[1]),
  };
}

type ScriptNode = "Subscript" | "Superscript";

export interface ScriptSpan {
  node: ScriptNode;
  tag: "sub" | "sup";
  from: number;
  openTo: number;
  closeFrom: number;
  to: number;
}

/** Match a single-mark script without taking code, links, math or GFM strikes as its body. */
export function scriptSpanAt(
  source: string,
  from: number,
  limit = source.length,
): ScriptSpan | null {
  const marker = source[from];
  if (marker !== "~" && marker !== "^") return null;
  const openTo = from + 1;
  if (
    source[from - 1] === marker ||
    source[openTo] === marker ||
    (marker === "^" && source[from - 1] === "[")
  ) {
    return null;
  }
  for (let position = openTo; position < limit; position += 1) {
    const character = source[position]!;
    if (character === marker) {
      if (position === openTo || source[position + 1] === marker) return null;
      const node = marker === "~" ? "Subscript" : "Superscript";
      return {
        node,
        tag: typographicNodeTags[node],
        from,
        openTo,
        closeFrom: position,
        to: position + 1,
      };
    }
    if (space.test(character) || "[]<>`$".includes(character)) return null;
    if (character === "\\") {
      const escaped = source[position + 1];
      if (position + 1 >= limit || escaped === "\n" || escaped === "\r") return null;
      position += 1;
    }
  }
  return null;
}

const scriptParsers = new WeakMap<MarkdownParser, MarkdownParser>();

function scriptParser(parser: MarkdownParser) {
  const existing = scriptParsers.get(parser);
  if (existing) return existing;
  const configured = parser.configure({
    parseInline: [
      {
        name: "QuickNoteScriptEscape",
        before: "Escape",
        parse(context, next, from) {
          if (next !== 92 || from + 1 >= context.end) return -1;
          const escaped = context.slice(from + 1, from + 2);
          if (!/[ \t!-/:-@[-`{-~]/u.test(escaped)) return -1;
          return context.addElement(
            context.elt("TypographicLiteral", from, from + 2, [
              context.elt("TypographicEscape", from, from + 1),
            ]),
          );
        },
      },
    ],
  });
  scriptParsers.set(parser, configured);
  scriptParsers.set(configured, configured);
  return configured;
}

export const typographicSyntaxExtension: MarkdownConfig = {
  defineNodes: [
    ...Object.keys(typographicNodeTags),
    mark,
    "TypographicLiteral",
    "TypographicEscape",
  ],
  parseInline: [
    {
      name: "QuickNoteTypography",
      before: "HTMLTag",
      parse(context, next, position) {
        if (next !== 61 && next !== 60 && next !== 126 && next !== 94) return -1;
        const start = position - context.offset;
        const paired = pairedMarkAt(context.text, start, context.text.length);
        if (paired) {
          return context.addDelimiter(
            paired.syntax.delimiter,
            position,
            paired.to + context.offset,
            paired.open,
            paired.close,
          );
        }
        const script = scriptSpanAt(context.text, start);
        if (!script) return -1;
        const { offset } = context;
        const openTo = script.openTo + offset;
        const closeFrom = script.closeFrom + offset;
        const to = script.to + offset;
        return context.addElement(
          context.elt(script.node, position, to, [
            context.elt(mark, position, openTo),
            ...scriptParser(context.parser).parseInline(context.slice(openTo, closeFrom), openTo),
            context.elt(mark, closeFrom, to),
          ]),
        );
      },
    },
  ],
};

function setTypographyToken(token: Token, node: TypographicNode, nesting: 1 | -1) {
  token.type = nesting === 1 ? "typography_open" : "typography_close";
  token.tag = typographicNodeTags[node];
  token.nesting = nesting;
  token.markup = token.content;
  token.content = "";
}

function resolvePairs(state: StateInline, delimiters: Delimiter[]) {
  for (const opening of delimiters) {
    const syntax = pairedByMarker.get(opening.marker);
    if (!syntax || opening.end < 0) continue;
    const closing = delimiters[opening.end]!;
    setTypographyToken(state.tokens[opening.token]!, syntax.node, 1);
    setTypographyToken(state.tokens[closing.token]!, syntax.node, -1);
  }
}

/** Render only semantic typography tags through MarkdownIt's own inline parser. */
export function useMarkdownTypography(parser: MarkdownIt) {
  useMarkdownCjkStrong(parser);
  const activeScripts = new WeakSet<StateInline>();
  parser.inline.ruler.before("escape", "quicknote_typography", (state, silent) => {
    const { src, pos, posMax } = state;
    if (
      activeScripts.has(state) &&
      src[pos] === "\\" &&
      pos + 1 < posMax &&
      (src[pos + 1] === " " || src[pos + 1] === "\t")
    ) {
      if (!silent) state.pending += src[pos + 1];
      state.pos += 2;
      return true;
    }
    const paired = pairedMarkAt(src, pos, posMax);
    if (paired) {
      if (silent) return false;
      state.push("text", "", 0).content = src.slice(pos, paired.to);
      state.delimiters.push({
        marker: paired.syntax.marker,
        length: 0,
        token: state.tokens.length - 1,
        end: -1,
        open: paired.open,
        close: paired.close,
      });
      state.pos = paired.to;
      return true;
    }
    const script = scriptSpanAt(src, pos, posMax);
    if (!script) return false;
    if (!silent) {
      const wasActive = activeScripts.has(state);
      activeScripts.add(state);
      state.push("typography_open", script.tag, 1).markup = src[pos]!;
      state.pos = script.openTo;
      state.posMax = script.closeFrom;
      try {
        state.md.inline.tokenize(state);
      } finally {
        state.posMax = posMax;
        if (!wasActive) activeScripts.delete(state);
      }
      state.push("typography_close", script.tag, -1).markup = src[pos]!;
    }
    state.pos = script.to;
    return true;
  });
  parser.inline.ruler2.before("fragments_join", "quicknote_typography", (state) => {
    resolvePairs(state, state.delimiters);
    for (const metadata of state.tokens_meta) {
      if (metadata?.delimiters) resolvePairs(state, metadata.delimiters);
    }
  });
}

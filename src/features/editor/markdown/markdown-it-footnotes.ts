import type { Env, MarkdownIt, StateCore, Token } from "markdown-it";
import { prepareMarkdownTasks } from "./markdown-it-tasks";
import {
  footnoteHasLinkSuffix,
  normalizeFootnoteLabel,
  scanFootnotes,
  type FootnoteDefinition,
} from "./footnote-syntax";

interface FootnoteContext {
  definitions: ReadonlyMap<string, FootnoteDefinition>;
  atOffset: ReadonlyMap<number, FootnoteDefinition>;
  inDefinition?: boolean;
}

export interface ClipboardFootnoteScope {
  marker: string;
  definitions: ReadonlyMap<string, FootnoteDefinition>;
}

interface ReferenceInfo {
  key: string;
  number?: number;
  refId?: string;
  endnoteId?: string;
}

interface Endnote {
  number: number;
  id: string;
  definition: FootnoteDefinition;
  references: string[];
  body: Token[];
}

const contextKey = "quicknoteFootnotes";
export const clipboardFootnoteScopeKey = "quicknoteClipboardFootnotes";
const definitionToken = "quicknote_footnote_definition";
const suppressedToken = "quicknote_footnote_hidden";
const referenceToken = "quicknote_footnote_reference";
const openSection = "quicknote_footnotes_open";
const closeSection = "quicknote_footnotes_close";
const returnLinks = "quicknote_footnote_returns";

function context(env: Env): FootnoteContext | undefined {
  return env[contextKey] as FootnoteContext | undefined;
}

function clipboardScope(env: Env): ClipboardFootnoteScope | undefined {
  return env[clipboardFootnoteScopeKey] as ClipboardFootnoteScope | undefined;
}

function renderEndnotes(state: StateCore, remaining = Infinity): boolean {
  const data = context(state.env);
  if (!data?.definitions.size) return true;
  const copied = clipboardScope(state.env);
  const definitions = data.definitions;
  const byKey = new Map<string, Endnote>();
  const ordered: Endnote[] = [];
  let prefix = "qn:footnote";
  const decoded = state.md.utils.unescapeAll(state.src);
  while (decoded.includes(prefix + ":")) prefix = "q" + prefix;

  function assignReferences(tokens: Token[]) {
    for (const token of tokens) {
      for (const inline of token.children ?? []) {
        if (inline.type !== referenceToken) continue;
        const metadata = inline.meta!.reference as ReferenceInfo;
        const definition = definitions.get(metadata.key);
        if (!definition) continue;
        let endnote = byKey.get(metadata.key);
        if (!endnote) {
          const number = ordered.length + 1;
          endnote = {
            number,
            id: `${prefix}:note:${number}`,
            definition,
            references: [],
            body: [],
          };
          byKey.set(metadata.key, endnote);
          ordered.push(endnote);
        }
        metadata.number = endnote.number;
        metadata.endnoteId = endnote.id;
        metadata.refId = `${prefix}:ref:${endnote.number}:${endnote.references.length + 1}`;
        endnote.references.push(metadata.refId);
      }
    }
  }

  assignReferences(state.tokens);
  for (const endnote of ordered) {
    remaining -= endnote.definition.body.length;
    if (remaining < 0) return false;
    const env: Env = { ...state.env, [contextKey]: { ...data, inDefinition: true } };
    state.md.block.parse(endnote.definition.body, state.md, env, endnote.body);
    prepareMarkdownTasks(state, endnote.body, endnote.definition.body);
    for (const token of endnote.body) {
      // Definition content keeps its Markdown rendering but is outside the main outline.
      token.map = null;
      if (token.type !== "inline") continue;
      token.children ??= [];
      state.md.inline.parse(token.content, state.md, env, token.children);
    }
    assignReferences(endnote.body);
  }
  if (!ordered.length) return true;

  for (const token of state.tokens) {
    if (token.type !== definitionToken) continue;
    const definition = token.meta!.definition as FootnoteDefinition;
    if (copied) {
      // A selected, possibly clipped canonical definition is superseded by the
      // complete definition. Untagged duplicates and literals remain visible.
      if (
        definition.label.startsWith(copied.marker) &&
        byKey.has(normalizeFootnoteLabel(definition.label.slice(copied.marker.length)))
      )
        token.type = suppressedToken;
    } else if (byKey.get(definition.key)?.definition.from === definition.from) {
      token.type = suppressedToken;
    }
  }
  state.tokens.push(new state.Token(openSection, "section", 1));
  for (const endnote of ordered) {
    const item = new state.Token("list_item_open", "li", 1);
    item.attrSet("id", endnote.id);
    item.attrSet("data-quicknote-footnote", endnote.definition.label);
    state.tokens.push(item);
    for (const child of endnote.body) state.tokens.push(child);
    const returns = new state.Token(returnLinks, "p", 0);
    returns.meta = { references: endnote.references };
    state.tokens.push(returns, new state.Token("list_item_close", "li", -1));
  }
  state.tokens.push(new state.Token(closeSection, "section", -1));
  return true;
}

/** Parse each selection separately, then add one endnotes section for the whole clipboard. */
export function finishClipboardFootnotes(
  parser: MarkdownIt,
  tokens: Token[],
  source: string,
  env: Env,
  scope: ClipboardFootnoteScope,
  remaining: number,
): boolean {
  const state = new parser.core.State(source, parser, {
    ...env,
    [contextKey]: { definitions: scope.definitions, atOffset: new Map() },
    [clipboardFootnoteScopeKey]: scope,
  });
  state.tokens = tokens;
  return renderEndnotes(state, remaining);
}

/** Install named Markdown footnotes without injecting source HTML or obscuring orphan definitions. */
export function useMarkdownFootnotes(parser: MarkdownIt) {
  parser.core.ruler.before("block", "quicknote_footnotes_scan", (state) => {
    if (state.inlineMode) return;
    delete state.env[contextKey];
    if (!state.src.includes("[^")) return;
    const copied = clipboardScope(state.env);
    const index = scanFootnotes(state.src);
    if (!index.definitionList.length && !copied?.definitions.size) return;
    state.env[contextKey] = {
      definitions: copied?.definitions ?? index.definitions,
      atOffset: new Map(index.definitionList.map((definition) => [definition.from, definition])),
    } satisfies FootnoteContext;
  });
  parser.block.ruler.before(
    "reference",
    definitionToken,
    (state, startLine, endLine, silent) => {
      const data = context(state.env);
      if (!data || data.inDefinition || state.blkIndent !== 0 || state.level !== 0) return false;
      const from = state.bMarks[startLine]! + state.tShift[startLine]!;
      const definition = data.atOffset.get(from);
      if (!definition) return false;
      if (silent) return true;
      const token = state.push(definitionToken, "pre", 0);
      token.meta = { definition };
      token.content = state.src.slice(definition.from, definition.to);
      let next = startLine + 1;
      while (next < endLine && state.bMarks[next]! < definition.to) next += 1;
      state.line = next;
      return true;
    },
    { alt: ["paragraph"] },
  );
  parser.inline.ruler.before("link", referenceToken, (state, silent) => {
    if (state.linkLevel || !state.src.startsWith("[^", state.pos)) return false;
    const marker = /^\[\^([^\s[\]\\]+)\]/u.exec(state.src.slice(state.pos, state.posMax));
    if (!marker) return false;
    const to = state.pos + marker[0].length;
    if (footnoteHasLinkSuffix(state.src, to)) return false;
    const data = context(state.env);
    const scope = clipboardScope(state.env);
    const copied = scope && !data?.inDefinition;
    const tagged = copied && marker[1]!.startsWith(scope.marker);
    const label = tagged ? marker[1]!.slice(scope.marker.length) : marker[1]!;
    const key = normalizeFootnoteLabel(label);
    if (!silent) {
      if ((!copied || tagged) && data?.definitions.has(key)) {
        const token = state.push(referenceToken, "sup", 0);
        token.meta = { reference: { key } satisfies ReferenceInfo };
        token.content = `[^${label}]`;
      } else {
        state.pending += `[^${label}]`;
      }
    }
    state.pos = to;
    return true;
  });
  parser.core.ruler.after("inline", "quicknote_footnotes_endnotes", (state) => {
    if (!clipboardScope(state.env)) renderEndnotes(state);
  });

  const escape = parser.utils.escapeHtml;
  parser.renderer.rules[definitionToken] = (tokens, index) =>
    `<pre class="qn-footnote-source">${escape(tokens[index]!.content)}</pre>\n`;
  parser.renderer.rules[suppressedToken] = () => "";
  parser.renderer.rules[referenceToken] = (tokens, index) => {
    const token = tokens[index]!;
    const { number, refId, endnoteId } = token.meta!.reference as ReferenceInfo;
    if (!number || !refId || !endnoteId) return escape(token.content);
    const label = escape(token.content.slice(2, -1));
    return `<sup class="qn-export-footnote-ref" id="${refId}" data-quicknote-footnote="${label}"><a href="#${endnoteId}" role="doc-noteref" aria-label="脚注 ${number}">${number}</a></sup>`;
  };
  parser.renderer.rules[openSection] = () =>
    '<section class="qn-export-footnotes" role="doc-endnotes" aria-label="脚注"><h2>脚注</h2><ol>\n';
  parser.renderer.rules[closeSection] = () => "</ol></section>\n";
  parser.renderer.rules[returnLinks] = (tokens, index) =>
    '<p class="qn-export-footnote-returns">' +
    (tokens[index]!.meta!.references as string[])
      .map(
        (refId, occurrence) =>
          `<a href="#${refId}" role="doc-backlink" aria-label="返回第 ${occurrence + 1} 处引用">↩</a>`,
      )
      .join(" ") +
    "</p>\n";
}

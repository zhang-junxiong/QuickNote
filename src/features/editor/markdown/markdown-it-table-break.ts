import type MarkdownIt from "markdown-it";
import type { StateInline, Token } from "markdown-it";

export const tableBreakToken = "quicknote_table_break";
const tableBreakTag = /<br[ \t]*\/?>/iy;

export function tableBreakTagEnd(
  source: string,
  from: number,
  limit = source.length,
): number | null {
  if (source[from] !== "<") return null;
  tableBreakTag.lastIndex = from;
  return tableBreakTag.test(source) && tableBreakTag.lastIndex <= limit
    ? tableBreakTag.lastIndex
    : null;
}

function retainLiteralBreaks(tokens: readonly Token[], inCell: boolean): void {
  for (const token of tokens) {
    if (!inCell && token.type === tableBreakToken) {
      token.type = "text";
      token.tag = "";
      token.content = token.markup;
      token.markup = "";
    }
    if (token.children) retainLiteralBreaks(token.children, inCell && token.type !== "image");
  }
}

/** Recognize a fixed, semantic BR token without enabling raw inline HTML. */
export function useMarkdownTableBreaks(
  parser: InstanceType<typeof MarkdownIt>,
  findBreaks: (source: string) => readonly { from: number }[],
  standaloneCell = false,
): void {
  const positionsByState = new WeakMap<StateInline, ReadonlySet<number>>();
  parser.inline.ruler.before("html_inline", tableBreakToken, (state, silent) => {
    const end = tableBreakTagEnd(state.src, state.pos, state.posMax);
    if (end === null) return false;
    // Confirm the lexical BR is outside an HTML attribute, image, or other literal context.
    // With html:false Markdown-It does not consume those outer HTML tags as tokens.
    let positions = positionsByState.get(state);
    if (!positions) {
      positions = new Set(findBreaks(state.src).map(({ from }) => from));
      positionsByState.set(state, positions);
    }
    if (!positions.has(state.pos)) return false;
    if (!silent) state.push(tableBreakToken, "br", 0).markup = state.src.slice(state.pos, end);
    state.pos = end;
    return true;
  });
  parser.renderer.rules[tableBreakToken] = () => "<br>";
  if (standaloneCell) return;

  // Run after normal inline processing, including the secondary tokens generated for footnotes.
  parser.core.ruler.push("quicknote_table_break_scope", ({ tokens }) => {
    let inCell = false;
    for (const token of tokens) {
      if (token.type === "td_open" || token.type === "th_open") inCell = true;
      else if (token.type === "td_close" || token.type === "th_close") inCell = false;
      else if (token.children) retainLiteralBreaks(token.children, inCell);
    }
  });
}

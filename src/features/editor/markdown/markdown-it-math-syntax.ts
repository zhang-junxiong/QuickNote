import type MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import { displayMathAt, inlineMathAt } from "./math-syntax";

export const inlineMathToken = "quicknote_math_inline";
export const blockMathToken = "quicknote_math_block";

/** Inspect the final parser output, including expanded footnote bodies and nested inline tokens. */
export function containsMathTokens(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) =>
      token.type === inlineMathToken ||
      token.type === blockMathToken ||
      (token.children !== null && containsMathTokens(token.children)),
  );
}

/** Formula tokenization without a DOM or rendering runtime; safe in workers. */
export function useMarkdownMathSyntax(parser: InstanceType<typeof MarkdownIt>) {
  parser.inline.ruler.before("emphasis", inlineMathToken, (state, silent) => {
    if (state.src[state.pos] !== "$") return false;
    const range = inlineMathAt(state.src, state.pos, state.posMax);
    if (!range) return false;
    if (!silent) {
      const token = state.push(inlineMathToken, "", 0);
      token.content = range.tex;
      token.meta = { from: range.from, to: range.to };
    }
    state.pos = range.to;
    return true;
  });

  parser.block.ruler.before(
    "fence",
    blockMathToken,
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine]!;
      if (state.blkIndent > 0 || (start > 0 && state.src[start - 1] !== "\n")) return false;
      if (!state.src.startsWith("$$", start + state.tShift[startLine]!)) return false;
      const range = displayMathAt(state.src, start, state.bMarks[endLine] ?? state.src.length);
      if (!range) return false;
      if (silent) return true;
      let nextLine = startLine + 1;
      while (nextLine < endLine && state.bMarks[nextLine]! < range.to) nextLine += 1;
      const token = state.push(blockMathToken, "", 0);
      token.content = range.tex;
      token.map = [startLine, nextLine];
      state.line = nextLine;
      return true;
    },
    { alt: ["paragraph", "reference"] },
  );
}

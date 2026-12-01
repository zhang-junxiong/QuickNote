import type MarkdownIt from "markdown-it";
import { isPrintPageBreak } from "./page-break-syntax";

export const printPageBreakToken = "quicknote_print_page_break";
const rootSource = Symbol("print page break source");

/** Recognize a page break only in the root document, without interpreting its HTML. */
export function useMarkdownPageBreaks(parser: InstanceType<typeof MarkdownIt>): void {
  parser.core.ruler.before("block", printPageBreakToken, (state) => {
    state.env[rootSource] = state.src;
  });
  parser.block.ruler.before(
    "html_block",
    printPageBreakToken,
    (state, line, _end, silent) => {
      // Plugins can parse a secondary source, such as the body of a footnote.
      if (state.level !== 0 || state.blkIndent !== 0 || state.src !== state.env[rootSource]) {
        return false;
      }
      if (!isPrintPageBreak(state.src.slice(state.bMarks[line], state.eMarks[line]))) return false;
      if (silent) return true;
      state.line = line + 1;
      state.push(printPageBreakToken, "", 0).map = [line, state.line];
      return true;
    },
    { alt: ["paragraph"] },
  );
}

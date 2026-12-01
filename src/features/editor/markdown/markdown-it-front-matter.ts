import type MarkdownIt from "markdown-it";
import { scanFrontMatter, type FrontMatterSource } from "./front-matter-syntax";

const key = "quicknoteFrontMatter";
type Header = { source: string; range: FrontMatterSource };

/** Consume metadata before Markdown rendering without interpreting or exposing its values. */
export function useMarkdownFrontMatter(parser: InstanceType<typeof MarkdownIt>) {
  parser.core.ruler.before("block", "quicknote_scan_front_matter", (state) => {
    const range = state.inlineMode ? null : scanFrontMatter(state.src);
    state.env[key] = range ? ({ source: state.src, range } satisfies Header) : undefined;
  });
  parser.block.ruler.before("hr", "quicknote_front_matter", (state, startLine, endLine, silent) => {
    if (startLine !== 0 || state.level !== 0 || state.blkIndent !== 0) return false;
    const header = state.env[key] as Header | undefined;
    if (!header || header.source !== state.src) return false;
    if (silent) return true;
    let nextLine = 1;
    while (nextLine < endLine && state.bMarks[nextLine]! < header.range.nextLineFrom) nextLine += 1;
    state.line = nextLine;
    return true;
  });
}

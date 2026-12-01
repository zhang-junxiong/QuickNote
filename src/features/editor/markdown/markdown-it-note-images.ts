import type MarkdownIt from "markdown-it";
import { parseNoteImageTag, scanNoteImageTag } from "./note-image";

export function useMarkdownNoteImages(parser: InstanceType<typeof MarkdownIt>): void {
  parser.block.ruler.before("html_block", "quicknote_image", (state, line, _end, silent) => {
    if (state.sCount[line]! - state.blkIndent >= 4) return false;
    const start = state.bMarks[line]! + state.tShift[line]!;
    if (state.src[start] !== "<") return false;
    const content = state.src.slice(start, state.eMarks[line]).trimEnd();
    const image = parseNoteImageTag(content);
    if (!image || image.inlineBoundary) return false;
    if (silent) return true;

    state.line = line + 1;
    state.push("paragraph_open", "p", 1).map = [line, state.line];
    const inline = state.push("inline", "", 0);
    inline.content = content;
    inline.map = [line, state.line];
    inline.children = [];
    state.push("paragraph_close", "p", -1);
    return true;
  });

  parser.inline.ruler.before("html_inline", "quicknote_image", (state, silent) => {
    if (state.src[state.pos] !== "<" || state.linkLevel !== 0) return false;
    const image = scanNoteImageTag(state.src, state.pos, state.posMax);
    if (!image) return false;

    if (!silent) {
      const token = state.push("image", "img", 0);
      token.attrSet("src", image.src);
      if (image.width !== null) token.attrSet("width", String(image.width));
      if (image.title) token.attrSet("title", image.title);
      const alt = new state.Token("text", "", 0);
      alt.content = image.alt;
      token.children = [alt];
      token.content = image.alt;
    }
    state.pos = image.end;
    return true;
  });
}

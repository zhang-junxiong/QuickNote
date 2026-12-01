import { InlineContext, type MarkdownExtension } from "@lezer/markdown";
import type { MarkdownIt } from "markdown-it";

const punctuation = /[\p{P}\p{S}]/u;
const cjkPunctuation = /[\u3000-\u303f\uff00-\uffef]/u;
const horizontalSpace = /[\t\p{Zs}]/u;

// Both parsers accept **注意：**下一步, including older notes with horizontal space before the closing **.
function cjkClosingPair(text: string, at: number, end: number) {
  if (at + 2 > end || text[at] !== "*" || text[at + 1] !== "*" || text[at - 1] === "*") return null;
  const after = at + 2 < end ? text[at + 2]! : "";
  if (after === "*") return null;
  let previous = at;
  while (previous > 0 && horizontalSpace.test(text[previous - 1]!)) previous--;
  const last = text[previous - 1] ?? "";
  if (!cjkPunctuation.test(last) || !punctuation.test(last)) return null;
  const before = text[at - 1]!;
  const open =
    Boolean(after) &&
    !/\s/u.test(after) &&
    (!punctuation.test(after) || /\s/u.test(before) || punctuation.test(before));
  return { open };
}

export const cjkStrong: MarkdownExtension = {
  parseInline: [
    {
      name: "CjkStrong",
      before: "Emphasis",
      parse(context, next, start) {
        const pair =
          next === 42 && cjkClosingPair(context.text, start - context.offset, context.text.length);
        return pair
          ? context.addDelimiter(InlineContext.emphasisAsterisk, start, start + 2, pair.open, true)
          : -1;
      },
    },
  ],
};

export function useMarkdownCjkStrong(parser: MarkdownIt) {
  parser.inline.ruler.before("emphasis", "quicknote_cjk_strong", (state, silent) => {
    if (silent) return false;
    const pair = cjkClosingPair(state.src, state.pos, state.posMax);
    if (!pair) return false;
    // MarkdownIt pairs one delimiter per asterisk. Its normal emphasis rule handles nesting and unmatched markers.
    for (let i = 0; i < 2; i++) {
      state.push("text", "", 0).content = "*";
      state.delimiters.push({
        marker: 42,
        length: 2,
        token: state.tokens.length - 1,
        end: -1,
        open: pair.open,
        close: true,
      });
    }
    state.pos += 2;
    return true;
  });
}

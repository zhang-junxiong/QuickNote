import type { MarkdownParser } from "@lezer/markdown";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";

/** Keep literal metadata out of the Markdown tree without changing editor positions. */
export function withFrontMatter(parser: MarkdownParser): MarkdownParser {
  return parser.configure({
    wrap(inner, input, fragments, ranges) {
      if (!/^\uFEFF?---/.test(input.read(0, Math.min(4, input.length)))) return inner;
      const header = scanFrontMatter(
        input.read(0, Math.min(input.length, maxFrontMatterLength + 2)),
      );
      if (!header) return inner;

      const hideHeader = (text: string, from: number) => {
        if (from >= header.to) return text;
        const length = header.to - from;
        return text.slice(0, length).replace(/[^\r\n]/g, " ") + text.slice(length);
      };
      return parser.createParse(
        {
          length: input.length,
          lineChunks: input.lineChunks,
          read: (from, to) => hideHeader(input.read(from, to), from),
          chunk: (from) => hideHeader(input.chunk(from), from),
        },
        fragments,
        ranges,
      );
    },
  });
}

import type MarkdownIt from "markdown-it";

export const calloutLabels = {
  note: { title: "备注", icon: "ⓘ" },
  tip: { title: "技巧", icon: "✦" },
  important: { title: "重要", icon: "◆" },
  warning: { title: "警告", icon: "▲" },
  caution: { title: "谨慎", icon: "!" },
} as const;

export type CalloutKind = keyof typeof calloutLabels;

const marker = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i;

export function calloutKind(source: string): CalloutKind | null {
  return (marker.exec(source)?.[1]?.toLowerCase() as CalloutKind | undefined) ?? null;
}

export function readCalloutLine(line: string) {
  const match = /^ {0,3}>[ \t]*(\[![a-z]+\])[ \t]*$/i.exec(line);
  const raw = match?.[1];
  const kind = raw ? calloutKind(raw) : null;
  return raw && kind ? { raw, kind, start: line.indexOf(raw) } : null;
}

/** Recognize GitHub-style alerts while keeping the existing inline token stream. */
export function installMarkdownItCallouts(parser: InstanceType<typeof MarkdownIt>) {
  parser.core.ruler.after("inline", "quicknote_callouts", (state) => {
    if (!state.src.includes("[!")) return;
    const sourceLines = state.src.split("\n");
    const { tokens } = state;
    for (let i = 0; i < tokens.length; i += 1) {
      const quote = tokens[i]!;
      if (quote.type !== "blockquote_open" || quote.level !== 0) continue;
      const [paragraph, inline, end] = tokens.slice(i + 1, i + 4);
      if (
        paragraph?.type !== "paragraph_open" ||
        inline?.type !== "inline" ||
        end?.type !== "paragraph_close"
      )
        continue;
      const kind = quote.map && readCalloutLine(sourceLines[quote.map[0]] ?? "")?.kind;
      if (!kind || calloutKind(inline.content) !== kind) continue;

      const firstBreak =
        inline.children?.findIndex(({ type }) => type === "softbreak" || type === "hardbreak") ??
        -1;
      if (firstBreak === -1) {
        paragraph.hidden = true;
        end.hidden = true;
        inline.content = "";
        inline.children = [];
      } else {
        inline.content = inline.content.slice(inline.content.indexOf("\n") + 1);
        inline.children = inline.children!.slice(firstBreak + 1);
      }
      quote.attrJoin("class", `qn-callout qn-callout-${kind}`);
      quote.attrSet("data-qn-callout", kind);
    }
  });

  const previous = parser.renderer.rules.blockquote_open;
  parser.renderer.rules.blockquote_open = (tokens, index, options, environment, renderer) => {
    const block =
      previous?.(tokens, index, options, environment, renderer) ??
      renderer.renderToken(tokens, index, options);
    const kind = tokens[index]?.attrGet("data-qn-callout");
    if (!kind || !Object.hasOwn(calloutLabels, kind)) return block;
    const { icon, title } = calloutLabels[kind as CalloutKind];
    return (
      block +
      `<p class="qn-callout-label"><span class="qn-callout-icon" aria-hidden="true">${icon}</span>${title}</p>\n`
    );
  };
}

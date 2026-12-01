import type { MarkdownIt, StateCore, Token } from "markdown-it";

export const taskMarkerToken = "quicknote_task_marker";

/** Consume a task marker before an inline link, escape or entity can change its meaning. */
export function prepareMarkdownTasks(
  state: StateCore,
  tokens: Token[] = state.tokens,
  source = state.src,
) {
  if (!state.md.renderer.rules[taskMarkerToken]) return;
  let lines: string[] | undefined;
  for (const [index, inline] of tokens.entries()) {
    if (
      inline.type !== "inline" ||
      tokens[index - 1]?.type !== "paragraph_open" ||
      tokens[index - 2]?.type !== "list_item_open"
    )
      continue;
    let text = inline.content;
    if (inline.map && /^\[[ xX]\]$/.test(text)) {
      // The block parser trims trailing whitespace. Recover the separator of an empty task
      // from its original line; a bare [x] without it is still a normal reference.
      lines ??= source.split(/\r\n?|\n/);
      const line = lines[inline.map[0]] ?? "";
      text += /[ \t]+$/.exec(line)?.[0] ?? "";
    }
    const prefix = /^\[([ xX])\][ \t]+/.exec(text);
    if (!prefix) continue;
    const marker = new state.Token(taskMarkerToken, "", 0);
    marker.content = prefix[1] === " " ? "unchecked" : "checked";
    marker.markup = prefix[0];
    // Markdown-It appends the rest of the paragraph to this array during inline parsing.
    (inline.children ??= []).push(marker);
    inline.content = inline.content.slice(prefix[0].length);
  }
}

export function useMarkdownTasks(parser: MarkdownIt) {
  parser.core.ruler.before("inline", "quicknote_tasks", prepareMarkdownTasks);
  parser.renderer.rules[taskMarkerToken] = (tokens, index) => {
    const marker = tokens[index]!;
    const checked = marker.content === "checked";
    const symbol = checked ? "☑" : "☐";
    return `<span role="checkbox" aria-checked="${checked}" aria-readonly="true" aria-label="任务状态">${symbol}</span>${marker.markup.slice(3)}`;
  };
}

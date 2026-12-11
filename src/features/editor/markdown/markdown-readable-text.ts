import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import {
  completeMarkdownTree as parseMarkdownTree,
  renderedMarkdownText,
} from "./markdown-readable-text-core";
export { renderedMarkdownText, unescapeMarkdown } from "./markdown-readable-text-core";

/** UI callers reuse a complete live editor tree; workers use the pure parser directly. */
export function completeMarkdownTree(state: EditorState) {
  return syntaxTreeAvailable(state, state.doc.length)
    ? syntaxTree(state)
    : parseMarkdownTree(state);
}
export function markdownWritingText(state: EditorState, from: number, to: number) {
  return renderedMarkdownText(state, completeMarkdownTree(state), from, to);
}

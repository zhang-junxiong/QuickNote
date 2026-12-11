import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
const unescape = new MarkdownIt().utils.unescapeAll;

export function referenceKey(label: string) {
  return unescape(label).trim().replace(/\s+/g, " ").toUpperCase().toLowerCase();
}

export function linkReferenceKey(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
  normalize = referenceKey,
): string | null {
  const label = node.getChild("LinkLabel");
  const [open, close, direct] = node.getChildren("LinkMark");
  if (direct || !open || !close) return null;
  const explicit = label ? slice(label.from + 1, label.to - 1) : "";
  return normalize(explicit || slice(open.to, close.from));
}

export function extractDestination(state: EditorState, node: SyntaxNode): string {
  const source = state.sliceDoc(node.from, node.to).trim();
  return unescape(source.startsWith("<") && source.endsWith(">") ? source.slice(1, -1) : source);
}

export function linkReferences(state: EditorState, tree: Tree): ReadonlyMap<string, string> {
  const references = new Map<string, string>();
  tree.iterate({
    enter({ name, node }) {
      if (name !== "LinkReference") return;
      const label = node.getChild("LinkLabel");
      const destination = node.getChild("URL");
      if (!label || !destination) return;
      const key = referenceKey(state.sliceDoc(label.from + 1, label.to - 1));
      if (key && !references.has(key)) references.set(key, extractDestination(state, destination));
      return false;
    },
  });
  return references;
}

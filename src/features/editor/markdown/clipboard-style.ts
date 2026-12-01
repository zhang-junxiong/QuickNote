import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { styleMarkers } from "./clear-format";

const markdown = new MarkdownIt();

function copiedLinkSuffix(
  node: SyntaxNode,
  labelFrom: number,
  labelTo: number,
  slice: (from: number, to: number) => string,
  references: Readonly<Record<string, unknown>>,
): string | null {
  const url = node.getChild("URL");
  if (url) {
    const raw = slice(url.from, url.to);
    const destination = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
    const href = markdown.normalizeLink(markdown.utils.unescapeAll(destination));
    return markdown.validateLink(href) ? slice(labelTo, node.to) : null;
  }
  if (node.getChildren("LinkMark").length > 2) return null;
  const label = node.getChild("LinkLabel");
  const explicit = label && slice(label.from + 1, label.to - 1);
  const original = explicit || slice(labelFrom, labelTo);
  // Collapsed and shortcut references use the full original label as their key.
  // Make it explicit before substituting the selected, potentially shorter text.
  const key = markdown.utils.normalizeReference(original);
  return key && !original.startsWith("^") && Object.hasOwn(references, key)
    ? `][${original}]`
    : null;
}

/** Restore inline delimiters cut off by the beginning or end of a copied selection. */
export function inlineStyleEnvelope(
  tree: Tree,
  from: number,
  to: number,
  slice: (from: number, to: number) => string,
  references?: Readonly<Record<string, unknown>>,
) {
  const before: string[] = [];
  const after: string[] = [];
  tree.iterate({
    from,
    to,
    enter({ node }) {
      if (node.name === "Link" && references && from < to) {
        const [left, right] = node.getChildren("LinkMark");
        if (left && right && left.to <= from && to <= right.from) {
          const suffix = copiedLinkSuffix(node, left.to, right.from, slice, references);
          if (suffix) {
            before.push(slice(left.from, left.to));
            after.unshift(suffix);
          }
        }
        return;
      }
      const markers = styleMarkers(node);
      if (!markers) return;
      const [left, right] = markers;
      if (left.to >= to || right.from <= from) return;
      if (left.to <= from) before.push(slice(left.from, left.to));
      if (to <= right.from) after.unshift(slice(right.from, right.to));
    },
  });
  return { before: before.join(""), after: after.join("") };
}

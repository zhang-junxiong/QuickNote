import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export interface LinkInfo {
  from: number;
  to: number;
  url: string;
  text: string;
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_PROTOCOLS.has(parsed.protocol)) return false;
    if (parsed.protocol === "mailto:") return parsed.pathname.length > 0;
    return parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function linkNodeAt(state: EditorState, position: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(
    Math.max(0, Math.min(position, state.doc.length)),
    1,
  );
  while (node) {
    if (node.name === "Link") return node;
    if (node.name === "Image") return null;
    node = node.parent;
  }
  return null;
}

/** 从语法树提取点击位置对应的内联链接；引用式链接暂不支持打开。 */
export function findLinkAt(state: EditorState, position: number): LinkInfo | null {
  const node = linkNodeAt(state, position);
  if (!node) return null;
  const urlNode = node.getChild("URL");
  if (!urlNode) return null;
  let url = state.sliceDoc(urlNode.from, urlNode.to).trim();
  if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);
  if (!url) return null;
  return {
    from: node.from,
    to: node.to,
    url,
    text: state.sliceDoc(node.from, node.to),
  };
}

export function linkUrlFromNode(
  state: EditorState,
  node: {
    from: number;
    to: number;
    getChild: (name: string) => { from: number; to: number } | null;
  },
): string | null {
  const urlNode = node.getChild("URL");
  if (!urlNode) return null;
  let url = state.sliceDoc(urlNode.from, urlNode.to).trim();
  if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);
  return url || null;
}

export function isLinkNode(name: string): boolean {
  return name === "Link";
}

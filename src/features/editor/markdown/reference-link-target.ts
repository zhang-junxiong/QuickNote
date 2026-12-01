import { syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { scanFootnotes } from "./footnote-syntax";
import { linkReferenceKey, linkUrlFromNode, referenceKey, type LinkInfo } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { scanMarkdownMath } from "./math-syntax";

type Range = { from: number; to: number };
type Definition = { destination: Range; href: string };

interface ReferenceIndex {
  tree: Tree;
  body: ReadonlyMap<string, Definition>;
  table: ReadonlyMap<string, Definition>;
  opaque: readonly Range[];
}

const markdown = new MarkdownIt();
const definitions = new WeakMap<Text, ReferenceIndex>();

function referenceIndex(state: EditorState): ReferenceIndex {
  const existing = definitions.get(state.doc);
  if (existing) return existing;
  const source = state.doc.toString();
  const tree = quicknoteMarkdownParser.parse(source);
  const math = scanMarkdownMath(source);
  const footnotes = scanFootnotes(source);
  const opaque = [...math, ...footnotes.markers]
    .map(({ from, to }) => ({ from, to }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const body = new Map<string, Definition>();
  const table = new Map<string, Definition>();
  let opaqueIndex = 0;
  tree.iterate({
    enter({ name, node }) {
      if (name !== "LinkReference") return;
      const label = node.getChild("LinkLabel");
      const url = node.getChild("URL");
      if (!label || !url || source.startsWith("[^", label.from)) return false;
      while (opaque[opaqueIndex] && opaque[opaqueIndex]!.to <= label.from) opaqueIndex += 1;
      if (opaque[opaqueIndex] && opaque[opaqueIndex]!.from <= label.from) return false;
      const href = linkUrlFromNode(state, url);
      if (href === null) return false;
      const raw = state.sliceDoc(url.from, url.to);
      const bracketed = raw.startsWith("<") && raw.endsWith(">");
      const destination = {
        from: url.from + (bracketed ? 1 : 0),
        to: url.to - (bracketed ? 1 : 0),
      };
      const rawLabel = state.sliceDoc(label.from + 1, label.to - 1);
      const key = referenceKey(rawLabel);
      if (key && !body.has(key)) body.set(key, { destination, href });
      // MarkdownIt (used by table previews) keeps escape/entity spelling in
      // reference keys and skips definitions whose destination it rejects.
      const tableKey = markdown.utils.normalizeReference(rawLabel);
      const tableHref = markdown.normalizeLink(href);
      if (tableKey && !table.has(tableKey) && markdown.validateLink(tableHref))
        table.set(tableKey, { destination, href: tableHref });
      return false;
    },
  });
  const index = { tree, body, table, opaque };
  definitions.set(state.doc, index);
  return index;
}

/** Table metadata carries MarkdownIt's raw normalized reference key and its exact href. */
export function referenceDefinitionByTableKey(
  state: EditorState,
  key: string,
  href: string,
): Range | null {
  const definition = referenceIndex(state).table.get(key);
  return definition?.href === href ? definition.destination : null;
}

function exactLink(tree: Tree, { from, to }: Range): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (node.name === "Link" && node.from === from && node.to === to) return node;
  }
  return null;
}

/** Validate the complete link occurrence, then resolve its definition within this same document. */
export function referenceDefinitionForLink(state: EditorState, link: LinkInfo): Range | null {
  if (
    !Number.isInteger(link.from) ||
    !Number.isInteger(link.to) ||
    link.from < 0 ||
    link.to > state.doc.length ||
    link.from >= link.to ||
    state.sliceDoc(link.from, link.to) !== link.text ||
    !link.text.startsWith("[")
  )
    return null;
  const slice = (from: number, to: number) => state.sliceDoc(from, to);
  const parsed = exactLink(syntaxTree(state), link);
  if (parsed && !linkReferenceKey(parsed, slice)) return null;
  const { tree, body, opaque } = referenceIndex(state);
  if (opaque.some(({ from, to }) => from <= link.from && link.from < to)) return null;
  const node = exactLink(tree, link);
  const key = node && linkReferenceKey(node, slice);
  const definition = key ? body.get(key) : undefined;
  return definition?.href === link.url ? definition.destination : null;
}

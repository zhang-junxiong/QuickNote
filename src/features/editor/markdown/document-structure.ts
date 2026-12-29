import { LARGE_DOCUMENT } from "./document-text";
import { DocInput } from "@codemirror/language";
import { StateField, type Text } from "@codemirror/state";
import { TreeFragment, type Tree } from "@lezer/common";
import { maxFrontMatterLength } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";

// Document identity, not the file path, binds the tree to exactly one immutable
// revision. Share it between table discovery, drag handles and verified moves.
const parsed = new WeakMap<Text, Tree>();
const reusable = new WeakMap<Text, readonly TreeFragment[]>();
export function rememberStructure(doc: Text, tree: Tree) {
  parsed.set(doc, tree);
  reusable.delete(doc);
}
export function parsedDocument(doc: Text): Tree {
  const cached = parsed.get(doc);
  if (cached) return cached;
  const tree = quicknoteMarkdownParser.parse(new DocInput(doc), reusable.get(doc));
  rememberStructure(doc, tree);
  return tree;
}

// Map only already available fragments. In particular, opening source mode or
// creating an editor without structure consumers must never force a parse.
export const trackDocumentStructure = StateField.define<null>({
  create: () => null,
  update(_, tr) {
    if (!tr.docChanged || tr.newDoc.length < LARGE_DOCUMENT || parsed.has(tr.newDoc)) return null;
    const before = tr.startState.doc;
    const tree = parsed.get(before);
    const fragments = tree ? TreeFragment.addTree(tree) : reusable.get(before);
    if (!fragments?.length) return null;
    const changes: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      changes.push({ fromA, toA, fromB, toB });
    });
    if (!changes.length || changes.length > 128) return null;
    // Our YAML parser masks the entire header. A changed closer can expose
    // untouched lines, so do not reuse any fragment in this case.
    if (
      changes[0]!.fromA <= maxFrontMatterLength + 2 &&
      [before, tr.newDoc].some((doc) => /^\uFEFF?---/.test(doc.sliceString(0, 4)))
    )
      return null;
    const mapped = TreeFragment.applyChanges(fragments, changes);
    if (mapped.length) reusable.set(tr.newDoc, mapped);
    return null;
  },
});

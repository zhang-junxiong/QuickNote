import { ChangeSet, type Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { styleMarkers } from "./clear-format";
import { linkReferenceKey, referenceKey } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";

type Span = { from: number; to: number };
type Slice = (from: number, to: number) => string;
type KnownReference = (normalizedKey: string) => boolean;

const opaqueNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "FrontMatter",
  "Image",
  "QuickNoteImage",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "LinkReference",
  "LinkLabel",
  "LinkTitle",
]);

function definedReference(
  node: SyntaxNode,
  tree: Tree,
  slice: Slice,
  knownReference?: KnownReference,
): boolean {
  const key = linkReferenceKey(node, slice);
  if (!key || key.startsWith("^")) return false;
  if (knownReference?.(key)) return true;
  let found = false;
  tree.iterate({
    enter({ name, node: definition }) {
      if (found) return false;
      if (name !== "LinkReference") return undefined;
      const label = definition.getChild("LinkLabel");
      const url = definition.getChild("URL");
      found = !!(
        label &&
        url &&
        referenceKey(slice(label.from + 1, label.to - 1)) === key &&
        slice(url.from, url.to).trim()
      );
      return false;
    },
  });
  return found;
}

function linkBody(
  node: SyntaxNode,
  tree: Tree,
  slice: Slice,
  knownReference?: KnownReference,
): Span | null {
  if (node.name === "Autolink") {
    const url = node.getChild("URL");
    return url && slice(node.from, url.from) === "<" && slice(url.to, node.to) === ">"
      ? { from: url.from, to: url.to }
      : null;
  }
  const [open, close] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  const url = node.getChild("URL");
  if (!url && !definedReference(node, tree, slice, knownReference)) return null;
  return { from: open.to, to: close.from };
}

function styleBody(
  node: SyntaxNode,
  tree: Tree,
  slice: Slice,
  knownReference?: KnownReference,
): Span | null {
  if (node.name === "Link" || node.name === "Autolink") {
    return linkBody(node, tree, slice, knownReference);
  }
  const markers = styleMarkers(node);
  if (!markers) return null;
  let from = markers[0].to;
  let to = markers[1].from;
  if (node.name === "InlineCode") {
    const raw = slice(from, to);
    // GFM code spans normalize line endings to spaces, then remove one space
    // from each edge only when the result has a non-space character.
    const normalized = raw.replace(/\r\n?|\n/g, " ");
    if (normalized.startsWith(" ") && normalized.endsWith(" ") && /[^ ]/.test(normalized)) {
      from += raw.startsWith("\r\n") ? 2 : 1;
      to -= raw.endsWith("\r\n") ? 2 : 1;
    }
  }
  return { from, to };
}

/** Select the source content of the smallest matching inline style, without its own markers. */
export function styleScopeAt(
  source: string | Text,
  tree: Tree,
  selection: Span,
  knownReference?: KnownReference,
): Span | null {
  return containingStyle(source, tree, selection, knownReference, false);
}

/** Resolve the smallest entire styled span to remove, including its Markdown delimiters. */
export function styleDeletionScopeAt(
  source: string | Text,
  tree: Tree,
  selection: Span,
  knownReference?: KnownReference,
): Span | null {
  return containingStyle(source, tree, selection, knownReference, true);
}

const protectedSyntax = new Set([
  "Autolink",
  "Link",
  "LinkReference",
  "Image",
  "QuickNoteImage",
  "FencedCode",
  "CodeBlock",
  "Blockquote",
  "ListItem",
  "TaskMarker",
  "BulletList",
  "OrderedList",
  "Table",
  "HorizontalRule",
  "FrontMatter",
  "HTMLBlock",
  "HTMLTag",
  "CommentBlock",
  "PrintPageBreak",
]);

function isProtectedStyleSyntax(node: SyntaxNode): boolean {
  return (
    protectedSyntax.has(node.name) ||
    /^(ATX|Setext)Heading/.test(node.name) ||
    styleMarkers(node) !== null
  );
}

/** A deletion may remove a span, but must leave surrounding Markdown syntax intact. */
export function styleDeletionChanges(doc: Text, tree: Tree, scope: Span): ChangeSet | null {
  const changes = ChangeSet.of(scope, doc.length);
  const retained = new Set<string>();
  const original =
    tree.length === doc.length ? tree : quicknoteMarkdownParser.parse(doc.toString());
  original.iterate({
    enter({ node, name, from, to }) {
      if (scope.from <= from && to <= scope.to) return false;
      if (isProtectedStyleSyntax(node)) {
        retained.add(`${name}:${changes.mapPos(from, 1)}:${changes.mapPos(to, -1)}`);
      }
      return undefined;
    },
  });
  let intact = true;
  quicknoteMarkdownParser.parse(changes.apply(doc).toString()).iterate({
    enter({ node, name, from, to }) {
      if (!intact) return false;
      if (isProtectedStyleSyntax(node) && !retained.delete(`${name}:${from}:${to}`)) intact = false;
      return undefined;
    },
  });
  return intact && retained.size === 0 ? changes : null;
}

function containingStyle(
  source: string | Text,
  tree: Tree,
  selection: Span,
  knownReference: KnownReference | undefined,
  deleting: boolean,
): Span | null {
  const { from, to } = selection;
  if (
    tree.length > source.length ||
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from > to ||
    to > tree.length
  )
    return null;

  const slice: Slice =
    typeof source === "string"
      ? (start, end) => source.slice(start, end)
      : (start, end) => source.sliceString(start, end);
  const ancestors: SyntaxNode[] = [];
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (opaqueNodes.has(node.name) || (node.name === "URL" && node.parent?.name !== "Autolink")) {
      return null;
    }
    ancestors.push(node);
  }

  let deletion: Span | null = null;
  for (const node of ancestors) {
    const body = styleBody(node, tree, slice, knownReference);
    if (node.name === "Link" && body && from > body.to) return null;
    if (!body || body.from >= body.to || body.to > tree.length) continue;
    if (deleting) {
      if (deletion) {
        if (deletion.from < body.from || body.to < deletion.to) break;
        const left = slice(body.from, deletion.from);
        const right = slice(deletion.to, body.to);
        if (!(left + right).trim()) {
          deletion = { from: node.from, to: node.to };
        } else {
          if (styleMarkers(node) && !left) deletion.to += right.match(/^[ \t]+/)?.[0].length ?? 0;
          if (styleMarkers(node) && !right) deletion.from -= left.match(/[ \t]+$/)?.[0].length ?? 0;
          break;
        }
      } else if (
        (from === to && node.from <= from && from < node.to) ||
        (body.from <= from && to <= body.to) ||
        (from === node.from && to === node.to)
      ) {
        deletion = { from: node.from, to: node.to };
      }
    } else if (from === to) {
      if (node.from <= from && from < node.to) return body;
    } else if (body.from <= from && to <= body.to && (body.from < from || to < body.to)) {
      return body;
    }
  }
  if (deletion) {
    for (const node of ancestors) {
      if (
        node.name !== "Link" ||
        node.from >= deletion.from ||
        node.to <= deletion.to ||
        !definedReference(node, tree, slice, knownReference)
      )
        continue;
      const label = node.getChild("LinkLabel");
      if (label && label.to - label.from > 2) continue;
      const body = linkBody(node, tree, slice, knownReference);
      if (
        body &&
        body.from <= deletion.from &&
        deletion.to <= body.to &&
        referenceKey(slice(body.from, deletion.from) + slice(deletion.to, body.to)) !==
          linkReferenceKey(node, slice)
      )
        return null;
    }
  }
  return deletion;
}

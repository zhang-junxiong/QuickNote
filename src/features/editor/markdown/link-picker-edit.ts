import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { isLinkPickerHref } from "../link-picker-target";
import { frontMatterSource } from "./front-matter";
import { linkReferenceKey, linkReferences, linkUrlFromNode } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { previewSources } from "./structured-preview";
import { tableInlineMathContains, type TableLinkReferences } from "./table-inline";

export interface EditorLinkRequest {
  text: string;
  href: string;
  markdown: string;
  apply: (text: string, href: string) => boolean;
  restoreFocus?: () => boolean;
}

const markdown = new MarkdownIt();
const literalNodes = new Set([
  "CodeBlock",
  "FencedCode",
  "InlineCode",
  "Image",
  "QuickNoteImage",
  "Table",
  "HTMLBlock",
  "HTMLTag",
  "LinkReference",
  "HeaderMark",
  "ListMark",
  "QuoteMark",
  "TaskMarker",
  "ThematicBreak",
]);

function touches(range: SelectionRange, from: number, to: number): boolean {
  return range.empty ? from <= range.from && range.from < to : from < range.to && range.from < to;
}

function findExistingLink(
  tree: Tree,
  range: SelectionRange,
  purpose: "edit" | "open" = "edit",
  tableCell = false,
): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(range.from, side);
    let bareUrl: SyntaxNode | null = null;
    while (node) {
      const name = node.name;
      if (literalNodes.has(name) && !(purpose === "open" && name === "InlineCode")) break;
      if (name === "Paragraph" && bareUrl) return bareUrl;
      if (
        node.from <= range.from &&
        range.to <= node.to &&
        (!range.empty || range.from < node.to || (purpose === "edit" && side === -1))
      ) {
        if (name === "Link" || name === "Autolink") return node;
        if (name === "URL") {
          if (node.parent?.name === "Paragraph") return node;
          // A formatted cell URL is bare only if no enclosing link or literal owns it.
          if (tableCell) bareUrl = node;
        }
      }
      node = node.parent;
    }
  }
  return null;
}

function canEditRange(state: EditorState, tree: Tree, range: SelectionRange): boolean {
  const header = frontMatterSource(state);
  if (header && touches(range, header.from, header.to)) return false;
  const previews = previewSources(state);
  if ([...previews.inline, ...previews.blocks].some(({ from, to }) => touches(range, from, to))) {
    return false;
  }

  let allowed = true;
  tree.iterate({
    from: range.from,
    to: Math.min(state.doc.length, range.to + 1),
    enter(node) {
      if (literalNodes.has(node.name) && touches(range, node.from, node.to)) {
        allowed = false;
        return false;
      }
      return undefined;
    },
  });
  return allowed;
}

function visibleLabel(source: string): string {
  const children = markdown.parseInline(source, {})[0]?.children ?? [];
  return markdown.renderer.renderInlineAsText(children, markdown.options, {}) || source;
}

function plainLinkLabel(text: string): string {
  return text.replace(/[\\[\]`*_$~^=<>!&]/g, "\\$&");
}

function linkDestination(href: string): string {
  return href.replace(/&/g, "&amp;").replace(/[\s()<>"'`|]/gu, (character) => {
    const encoded = encodeURIComponent(character);
    return encoded === character
      ? `%${character.charCodeAt(0).toString(16).toUpperCase()}`
      : encoded;
  });
}

function prepareLinkChange(
  state: EditorState,
  tree: Tree,
  notePath: string,
  tableReferences?: TableLinkReferences,
) {
  const selected = state.selection.main;
  if (!canEditRange(state, tree, selected)) return null;

  const existing = findExistingLink(tree, selected, "edit", Boolean(tableReferences));
  // A selection containing part of a link cannot be wrapped; the result would nest links.
  if (!existing && !selected.empty) {
    let intersectsLink = false;
    tree.iterate({
      from: selected.from,
      to: selected.to,
      enter(node) {
        if (
          (node.name === "Link" || node.name === "Autolink") &&
          touches(selected, node.from, node.to)
        )
          intersectsLink = true;
      },
    });
    if (intersectsLink) return null;
  }

  const selectedSource = state.sliceDoc(selected.from, selected.to);
  const leading = selectedSource.match(/^[\t\p{Zs}]+/u)?.[0].length ?? 0;
  const trailing = selectedSource.match(/[\t\p{Zs}]+$/u)?.[0].length ?? 0;
  const from = existing?.from ?? selected.from + leading;
  const to = existing?.to ?? Math.max(from, selected.to - trailing);
  const original = state.sliceDoc(from, to);
  if (original.includes("\n")) return null;
  const previous = state.sliceDoc(state.doc.lineAt(from).from, from);
  if ((previous.match(/\\+$/)?.[0].length ?? 0) % 2) return null;

  const marks = existing?.name === "Link" ? existing.getChildren("LinkMark") : [];
  const [open, close, startDestination] = marks;
  const tag = existing?.getChild("URL");
  const direct = startDestination &&
    close && { from: tag?.from ?? startDestination.to, to: tag?.to ?? startDestination.to };
  const references =
    !tableReferences && existing?.name === "Link" && !startDestination
      ? linkReferences(state, quicknoteMarkdownParser.parse(state.doc.toString()))
      : undefined;
  const href = existing
    ? ((tableReferences
        ? tableSourceHref(state, existing, tableReferences)
        : linkUrlFromNode(state, existing, references)) ?? "")
    : "";
  const referenceLabel = existing?.getChild("LinkLabel");
  const explicitReference = referenceLabel && referenceLabel.to - referenceLabel.from > 2;
  const rawLabel =
    open && close && (direct || href)
      ? state.sliceDoc(open.to, close.from)
      : existing?.name === "Autolink"
        ? original.slice(1, -1)
        : original;
  const text = visibleLabel(rawLabel);

  return {
    text,
    href,
    change(nextText: string, nextHref: string) {
      const value = nextHref.trim();
      if (!nextText.trim() || /\p{Cc}/u.test(nextText) || !isLinkPickerHref(notePath, nextHref))
        return null;
      if (existing && nextText === text && value === href) return { unchanged: true } as const;

      let label = nextText === text ? rawLabel : plainLinkLabel(nextText);
      const destination = linkDestination(value);
      const tail =
        direct && close
          ? state.sliceDoc(close.from, direct.from) +
            (value === href ? state.sliceDoc(direct.from, direct.to) : destination) +
            state.sliceDoc(direct.to, to)
          : explicitReference && close && value === href
            ? state.sliceDoc(close.from, to)
            : `](${destination})`;
      let insert = `[${label}${tail}`;
      // Unmatched brackets or a trailing escape can make the original selection invalid as a label.
      const isWholeLink = (source: string) =>
        quicknoteMarkdownParser.parse(source).topNode.firstChild?.getChild("Link")?.to ===
        source.length;
      if (!isWholeLink(insert)) {
        label = plainLinkLabel(nextText);
        insert = `[${label}${tail}`;
        if (!isWholeLink(insert)) return null;
      }
      const labelStart = from + 1;
      const labelEnd = labelStart + label.length;
      return {
        changes: { from, to, insert },
        selection: EditorSelection.create([
          selected.anchor <= selected.head
            ? EditorSelection.range(labelStart, labelEnd)
            : EditorSelection.range(labelEnd, labelStart),
        ]),
      };
    },
  };
}

function linkTree(state: EditorState, limit: number) {
  return ensureSyntaxTree(state, limit) ?? quicknoteMarkdownParser.parse(state.doc.toString());
}

function isLinkAt(tree: Tree, from: number, end: number) {
  const link = findExistingLink(tree, EditorSelection.range(from, end));
  return link?.name === "Link" && link.from === from && link.to === end;
}

/** Assemble one link edit without touching its neighbors or a shared reference definition. */
export function prepareEditorLink(
  view: EditorView,
  notePath: string,
  editable: () => boolean,
): EditorLinkRequest | null {
  const { state } = view;
  const selection = state.selection;
  const selected = selection.main;
  if (
    selection.ranges.length !== 1 ||
    state.doc.lineAt(selected.from).from !== state.doc.lineAt(selected.to).from
  )
    return null;
  const edit = prepareLinkChange(
    state,
    linkTree(state, Math.min(state.doc.length, selected.to + 1)),
    notePath,
  );
  if (!edit) return null;

  return {
    text: edit.text,
    href: edit.href,
    markdown: state.doc.toString(),
    apply(nextText, nextHref) {
      if (
        !view.dom.isConnected ||
        !editable() ||
        view.state.readOnly ||
        view.compositionStarted ||
        view.state.doc !== state.doc ||
        !view.state.selection.eq(selection)
      )
        return false;
      const update = edit.change(nextText, nextHref);
      if (!update) return false;
      if (update.unchanged) return true;
      const transaction = view.state.update({
        ...update,
        annotations: isolateHistory.of("full"),
        userEvent: "input.link",
        scrollIntoView: true,
      });
      // In context, e.g. immediately after an unescaped `!`, this markup can become an image.
      const { from, insert } = update.changes;
      const end = from + insert.length;
      if (!isLinkAt(linkTree(transaction.state, end), from, end)) return false;
      view.dispatch(transaction);
      return true;
    },
  };
}

interface NativeCellSelection {
  start: number;
  end: number;
  direction: HTMLTextAreaElement["selectionDirection"];
}

// A heading or list marker at the start of a cell is literal inline text.
const cellInlinePrefix = "x ";

function tableLinkSelectionState(value: string, selection: NativeCellSelection) {
  const { start, end, direction } = selection;
  if (
    value.includes("\r") ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > value.length
  )
    return null;

  const lineStart = value.slice(0, start).lastIndexOf("\n") + 1;
  const nextBreak = value.indexOf("\n", start);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;
  if (end > lineEnd) return null;
  const line = value.slice(lineStart, lineEnd);
  const from = start - lineStart + cellInlinePrefix.length;
  const to = end - lineStart + cellInlinePrefix.length;
  const state = EditorState.create({
    doc: cellInlinePrefix + line,
    selection: EditorSelection.single(
      direction === "backward" ? to : from,
      direction === "backward" ? from : to,
    ),
  });
  return { state, line, lineStart, lineEnd };
}

function selectedTableLink(
  value: string,
  selection: NativeCellSelection,
  references: TableLinkReferences,
) {
  const selectedLine = tableLinkSelectionState(value, selection);
  if (!selectedLine) return null;
  const { state, line } = selectedLine;
  const tree = quicknoteMarkdownParser.parse(state.doc.toString());
  const link = findExistingLink(tree, state.selection.main, "open", true);
  if (!link || tableInlineMathContains(line, link.from - cellInlinePrefix.length, references))
    return null;
  return { state, link };
}

/** Resolve an existing link under the native caret or enclosing the entire selection. */
export function tableLinkAtSelection(
  value: string,
  selection: NativeCellSelection,
  references: TableLinkReferences,
): string | null {
  const target = selectedTableLink(value, selection, references);
  if (!target) return null;
  return tableLinkHref(target.state, target.link, references);
}

function tableReferenceLabel(state: EditorState, link: SyntaxNode) {
  return link.name === "Link"
    ? linkReferenceKey(
        link,
        (from, to) => state.sliceDoc(from, to),
        markdown.utils.normalizeReference,
      )
    : null;
}

function tableSourceHref(state: EditorState, link: SyntaxNode, references: TableLinkReferences) {
  const label = tableReferenceLabel(state, link);
  return label ? (references[label]?.href ?? null) : linkUrlFromNode(state, link);
}

function tableLinkHref(state: EditorState, link: SyntaxNode, references: TableLinkReferences) {
  const href = tableSourceHref(state, link, references);
  if (!href || /\p{Cc}/u.test(href)) return null;
  // Bare www addresses have no explicit scheme in the source token.
  return markdown.normalizeLink(
    link.name === "URL" && /^www\./i.test(href) ? `http://${href}` : href,
  );
}

/** Locate the clicked occurrence in native textarea coordinates, including after cell line breaks. */
export function tablePreviewLinkCaret(
  value: string,
  href: string,
  referenceLabel: string | null,
  occurrence: number,
  count: number,
  references: TableLinkReferences,
): number | null {
  const matches: (number | null)[] = [];
  let lineStart = 0;
  for (const line of value.split("\n")) {
    const source = cellInlinePrefix + line;
    const state = EditorState.create({ doc: source });
    const tree = quicknoteMarkdownParser.parse(source);
    tree.iterate({
      enter({ node }) {
        if (literalNodes.has(node.name)) return false;
        if (!["Link", "Autolink", "URL"].includes(node.name)) return;
        const offset = node.from - cellInlinePrefix.length;
        if (
          tableReferenceLabel(state, node) === referenceLabel &&
          tableLinkHref(state, node, references) === href &&
          !tableInlineMathContains(line, offset, references)
        ) {
          const editable = findExistingLink(tree, EditorSelection.cursor(node.from), "edit", true);
          // Keep the occurrence in order even if the picker cannot edit this exact source range.
          matches.push(
            editable?.from === node.from && editable.to === node.to ? lineStart + offset : null,
          );
        }
        return false;
      },
    });
    lineStart += line.length + 1;
  }
  // The preview and editable syntax must agree before acting on any duplicate.
  return matches.length === count ? (matches[occurrence] ?? null) : null;
}

/** Return MarkdownIt's raw normalized reference label for a complete table-cell link. */
export function tableLinkReferenceKeyAtSelection(
  value: string,
  selection: NativeCellSelection,
  references: TableLinkReferences,
): string | null {
  const target = selectedTableLink(value, selection, references);
  const label = target && tableReferenceLabel(target.state, target.link);
  return label && references[label] ? label : null;
}

/** Plan against the cell draft, keeping document-wide link definitions read-only. */
export function prepareTableLinkEdit(
  value: string,
  selection: NativeCellSelection,
  notePath: string,
  references: TableLinkReferences,
) {
  const selectedLine = tableLinkSelectionState(value, selection);
  if (!selectedLine) return null;
  const { state, lineStart, lineEnd } = selectedLine;
  const edit = prepareLinkChange(
    state,
    quicknoteMarkdownParser.parse(state.doc.toString()),
    notePath,
    references,
  );
  if (!edit) return null;

  return {
    text: edit.text,
    href: edit.href,
    apply(nextText: string, nextHref: string) {
      const update = edit.change(nextText, nextHref);
      if (!update) return null;
      if (update.unchanged) return { value, ...selection };
      const transaction = state.update(update);
      const { from, insert } = update.changes;
      const tree = quicknoteMarkdownParser.parse(transaction.newDoc.toString());
      if (!isLinkAt(tree, from, from + insert.length)) return null;
      const range = update.selection.main;
      return {
        value:
          value.slice(0, lineStart) +
          transaction.newDoc.sliceString(cellInlinePrefix.length) +
          value.slice(lineEnd),
        start: lineStart + range.from - cellInlinePrefix.length,
        end: lineStart + range.to - cellInlinePrefix.length,
        direction: selection.direction,
      };
    },
  };
}

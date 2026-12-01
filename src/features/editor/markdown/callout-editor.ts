import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Range, Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { calloutLabels, readCalloutLine, type CalloutKind } from "./callouts";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./paragraph-placement";
import { overlapsPreview, previewSources } from "./structured-preview";
import { tableCellAt } from "./table-widget";
import "./callouts.css";

export interface EditorCallout {
  kind: CalloutKind;
  quoteFrom: number;
  quoteTo: number;
  markerFrom: number;
  markerTo: number;
}

function calloutForQuote(doc: Text, quote: SyntaxNode): EditorCallout | null {
  const line = doc.lineAt(quote.from);
  const paragraph = quote.getChild("Paragraph");
  const marker = readCalloutLine(line.text);
  if (!marker || !paragraph) return null;
  const markerFrom = line.from + marker.start;
  if (paragraph.from !== markerFrom) return null;
  return {
    kind: marker.kind,
    quoteFrom: line.from,
    quoteTo: quote.to,
    markerFrom,
    markerTo: markerFrom + marker.raw.length,
  };
}

export function readEditorCallouts(state: EditorState, from: number, to: number): EditorCallout[] {
  const ranges: EditorCallout[] = [];
  const blocks = previewSources(state).blocks;
  syntaxTree(state).iterate({
    from,
    to,
    enter({ name, node }) {
      if (name !== "Blockquote") return;
      if (node.parent?.name !== "Document" || overlapsPreview(blocks, node.from, node.to))
        return false;
      const callout = calloutForQuote(state.doc, node);
      if (callout) ranges.push(callout);
      return false;
    },
  });
  return ranges;
}

const forbiddenNodes = new Set(["CodeBlock", "FencedCode", "InlineCode", "HTMLBlock", "Table"]);

function quoteAt(tree: Tree, position: number): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (
      let node: SyntaxNode | null = tree.resolveInner(position, side);
      node;
      node = node.parent
    ) {
      if (forbiddenNodes.has(node.name)) break;
      if (node.name === "Blockquote") {
        if (node.parent?.name === "Document" && node.from <= position && position <= node.to)
          return node;
        break;
      }
    }
  }
  return null;
}

function canChangeCallout(view: EditorView): boolean {
  return (
    view.dom.isConnected &&
    !view.state.readOnly &&
    view.state.facet(EditorView.editable) &&
    !view.compositionStarted &&
    !tableCellAt(view.root.activeElement)
  );
}

/** Prepare a type change for one recognized top-level quote, without editing it. */
export function prepareCalloutKind(view: EditorView) {
  const state = view.state;
  const { doc, selection } = state;
  if (!canChangeCallout(view) || selection.ranges.length !== 1) return null;
  const { from, to } = selection.main;
  const tree = ensureSyntaxTree(state, doc.lineAt(to).to, 25);
  const quote = tree && quoteAt(tree, from);
  if (
    !tree ||
    !quote ||
    to > quote.to ||
    isParagraphMetadataAt(doc, from) ||
    isOpenDisplayMathBefore(doc, tree, from)
  )
    return null;
  const previews = previewSources(state);
  const intersects = (start: number, end: number) =>
    from === to ? start <= from && from < end : start < to && from < end;
  if ([...previews.inline, ...previews.blocks].some((range) => intersects(range.from, range.to)))
    return null;
  if (overlapsPreview(previews.blocks, quote.from, quote.to)) return null;

  let safe = true;
  tree.iterate({
    from,
    to: Math.min(doc.length, from === to ? to + 1 : to),
    enter({ name, node }) {
      if (
        (forbiddenNodes.has(name) || (name === "Blockquote" && node.parent?.name !== "Document")) &&
        intersects(node.from, node.to)
      ) {
        safe = false;
        return false;
      }
      return undefined;
    },
  });
  if (!safe) return null;

  const marker = calloutForQuote(doc, quote);
  const line = doc.lineAt(quote.from);
  const prefix = /^ {0,3}>/u.exec(line.text)?.[0];
  if (!marker && !prefix) return null;

  return {
    kind: marker?.kind ?? null,
    apply(kind: CalloutKind): boolean {
      if (
        !Object.hasOwn(calloutLabels, kind) ||
        !canChangeCallout(view) ||
        view.state.doc !== doc ||
        !view.state.selection.eq(selection)
      )
        return false;
      if (marker?.kind === kind) return true;
      const token = `[!${kind.toUpperCase()}]`;
      const changes = view.state.changes(
        marker
          ? { from: marker.markerFrom, to: marker.markerTo, insert: token }
          : { from: line.from, insert: `${prefix} ${token}\n${prefix}\n` },
      );
      const expected = changes.apply(doc);
      if (!marker) {
        // The empty quoted line isolates the new label paragraph from existing
        // reference definitions, lazy continuations, and other quoted blocks.
        const previous = quoteAt(quicknoteMarkdownParser.parse(doc.toString()), quote.from);
        const updated = quoteAt(quicknoteMarkdownParser.parse(expected.toString()), quote.from);
        if (
          !previous ||
          !updated ||
          updated.to !== changes.mapPos(previous.to, 1) ||
          calloutForQuote(expected, updated)?.kind !== kind
        )
          return false;
      }
      const mapped = selection.map(changes, 1);
      const transaction = view.state.update({
        changes,
        selection: mapped,
        annotations: isolateHistory.of("full"),
        userEvent: "input.callout",
      });
      if (!transaction.newDoc.eq(expected) || !transaction.newSelection.eq(mapped)) return false;
      view.dispatch(transaction);
      view.focus();
      return true;
    },
  };
}

class CalloutLabelWidget extends WidgetType {
  constructor(readonly kind: CalloutKind) {
    super();
  }

  eq(other: CalloutLabelWidget) {
    return this.kind === other.kind;
  }

  toDOM(view: EditorView) {
    const document = view.dom.ownerDocument;
    const label = document.createElement("span");
    label.className = "qn-callout-label";
    const icon = document.createElement("span");
    icon.className = "qn-callout-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = calloutLabels[this.kind].icon;
    label.append(icon, calloutLabels[this.kind].title);
    return label;
  }

  ignoreEvent() {
    return false;
  }
}

export function calloutDecorations(
  state: EditorState,
  from: number,
  to: number,
  callouts = readEditorCallouts(state, from, to),
): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  for (const callout of callouts) {
    const first = state.doc.lineAt(callout.quoteFrom);
    const firstVisible = state.doc.lineAt(Math.max(from, callout.quoteFrom)).number;
    const lastVisible = state.doc.lineAt(Math.min(to, callout.quoteTo)).number;
    for (let number = firstVisible; number <= lastVisible; number += 1) {
      const line = state.doc.line(number);
      const header = number === first.number ? " qn-callout-heading" : "";
      ranges.push(
        Decoration.line({ class: `qn-callout qn-callout-${callout.kind}${header}` }).range(
          line.from,
        ),
      );
    }
    const editingMarker =
      !state.readOnly &&
      state.selection.ranges.some(
        (range) => range.empty && range.from >= first.from && range.from <= first.to,
      );
    if (!editingMarker && callout.markerTo >= from && callout.markerFrom <= to) {
      ranges.push(
        Decoration.replace({ widget: new CalloutLabelWidget(callout.kind) }).range(
          callout.markerFrom,
          callout.markerTo,
        ),
      );
    }
  }
  return ranges;
}

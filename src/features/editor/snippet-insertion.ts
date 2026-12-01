import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./markdown/paragraph-placement";
import { previewSources } from "./markdown/structured-preview";
import type { PreparedSnippet, SnippetField } from "./note-snippets";

export interface SnippetInsertion {
  selection: string;
  current(): boolean;
  apply(plan: PreparedSnippet): boolean;
}

const maxNoteBytes = 8 * 1024 * 1024;
const finalStop = 100;

interface SnippetSession {
  active: number;
  fields: readonly SnippetField[];
  stops: readonly number[];
}

const setSession = StateEffect.define<SnippetSession | null>();

function mapFields(session: SnippetSession, transaction: Transaction): SnippetSession | null {
  const fields = session.fields.map((field) => ({ ...field }));
  let valid = true;
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const owner = session.fields.findIndex(
      (field) => field.number === session.active && field.from <= from && to <= field.to,
    );
    if (owner < 0) {
      valid = false;
      return;
    }
    // The fields are in document order, even when the keyboard visits them
    // in a different order. Adjacent zero-width fields must move separately.
    const delta = inserted.length - (to - from);
    fields[owner]!.to += delta;
    for (const later of fields.slice(owner + 1)) {
      later.from += delta;
      later.to += delta;
    }
  }, true);
  return valid ? { ...session, fields } : null;
}

function selectField(fields: readonly SnippetField[], number: number) {
  return EditorSelection.create(
    fields
      .filter((field) => field.number === number)
      .map(({ from, to }) => EditorSelection.range(from, to)),
  );
}

const snippetSession = StateField.define<SnippetSession | null>({
  create: () => null,
  update(session, tr) {
    for (const effect of tr.effects) if (effect.is(setSession)) return effect.value;
    if (!session || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return null;
    const current = tr.docChanged ? mapFields(session, tr) : session;
    if (!current || !tr.selection) return current;
    const active = current.fields.filter((field) => field.number === current.active);
    return tr.selection.ranges.every((range) =>
      active.some((field) => field.from <= range.from && range.to <= field.to),
    )
      ? current
      : null;
  },
});
const protectedNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "FrontMatter",
  "Table",
  "Link",
  "Image",
  "LinkReference",
  "Autolink",
  "HTMLBlock",
  "HTMLTag",
]);

function inlineSelectionAllowed(view: EditorView, selection: EditorSelection) {
  const { from, to } = selection.main;
  const { state } = view;
  const tree = ensureSyntaxTree(state, state.doc.lineAt(to).to, 20);
  if (
    !tree ||
    isParagraphMetadataAt(state.doc, from) ||
    isOpenDisplayMathBefore(state.doc, tree, from)
  )
    return false;
  const intersects = (start: number, end: number) =>
    from === to ? start <= from && from <= end : from < end && start < to;
  const previews = previewSources(state);
  if ([...previews.blocks, ...previews.inline].some((range) => intersects(range.from, range.to))) {
    return false;
  }
  let allowed = true;
  tree.iterate({
    from,
    to,
    enter(node) {
      if (!allowed) return false;
      if (protectedNodes.has(node.name) && intersects(node.from, node.to)) {
        allowed = false;
        return false;
      }
      return true;
    },
  });
  return allowed;
}

export function prepareSnippetInsertion(
  view: EditorView,
  renderMode: () => "inline" | "source",
): SnippetInsertion | null {
  const mode = renderMode();
  const canEdit = () =>
    view.dom.isConnected &&
    !view.compositionStarted &&
    !view.state.readOnly &&
    view.state.facet(EditorView.editable) &&
    !view.root.activeElement?.closest(".cm-table-cell");
  const { doc, selection } = view.state;
  if (!canEdit() || selection.ranges.length !== 1) return null;
  if (mode === "inline" && !inlineSelectionAllowed(view, selection)) return null;
  const { from, to } = selection.main;
  const current = () =>
    canEdit() &&
    renderMode() === mode &&
    view.state.doc === doc &&
    view.state.selection.eq(selection);
  return {
    selection: doc.sliceString(from, to),
    current,
    apply(plan) {
      if (!current()) return false;
      if (doc.length - (to - from) + plan.markdown.length > maxNoteBytes) return false;
      const fields = plan.fields.map((field) => ({
        number: field.number,
        from: from + field.from,
        to: from + field.to,
      }));
      const cursor = from + plan.cursor;
      fields.splice(plan.cursorAfterFields, 0, { number: finalStop, from: cursor, to: cursor });
      const stops = [...new Set(fields.map((field) => field.number))].sort((a, b) => a - b);
      const active = stops[0]!;
      const transaction = view.state.update({
        changes: { from, to, insert: plan.markdown },
        selection: selectField(fields, active),
        effects: setSession.of(active === finalStop ? null : { active, fields, stops }),
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
        userEvent: "input",
      });
      if (
        transaction.newDoc.length * 3 > maxNoteBytes &&
        new TextEncoder().encode(transaction.newDoc.toString()).length > maxNoteBytes
      )
        return false;
      view.dispatch(transaction);
      view.focus();
      return true;
    },
  };
}

export const snippetFieldKeys = [
  snippetSession,
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (
          event.target !== view.contentDOM ||
          event.defaultPrevented ||
          event.isComposing ||
          view.compositionStarted ||
          view.state.readOnly ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return false;
        const session = view.state.field(snippetSession);
        if (!session) return false;
        if (event.key === "Escape") return endSnippetFields(view);
        if (event.key !== "Tab") return false;
        const index = session.stops.indexOf(session.active);
        const active = session.stops[index + (event.shiftKey ? -1 : 1)];
        if (active !== undefined) {
          view.dispatch({
            selection: selectField(session.fields, active),
            effects: setSession.of(active === finalStop ? null : { ...session, active }),
            scrollIntoView: true,
          });
        }
        return true;
      },
    }),
  ),
];

export function endSnippetFields(view: EditorView): boolean {
  if (!view.state.field(snippetSession)) return false;
  const { selection } = view.state;
  view.dispatch({
    effects: setSession.of(null),
    selection: EditorSelection.create([selection.main]),
  });
  return true;
}

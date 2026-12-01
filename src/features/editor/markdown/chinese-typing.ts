import { ChangeSet, EditorState, Prec, Transaction, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { planTypedChineseTypography } from "./chinese-typography";

export interface EditorChineseTyping {
  spacing: boolean;
  cornerQuotes: boolean;
}

function editable(state: EditorState): boolean {
  return !state.readOnly && state.facet(EditorView.editable) && state.selection.ranges.length === 1;
}

function typedRange(doc: Text, changes: ChangeSet): { from: number; to: number } | null {
  let range: { from: number; to: number } | null = null;
  let count = 0;
  changes.iterChanges((beforeFrom, beforeTo, from, to, insert) => {
    count += 1;
    if (!insert.length) return;
    const before = doc.sliceString(beforeFrom, beforeTo);
    const after = insert.toString();
    if (before === after) return;
    // An IME may rewrite the entire word around its candidate. Leave any
    // prefix and suffix the accepted result retained outside the typed span.
    const previous = Array.from(before);
    const accepted = Array.from(after);
    let start = 0;
    while (
      start < previous.length &&
      start < accepted.length &&
      previous[start] === accepted[start]
    )
      start += 1;
    let end = 0;
    while (
      end < previous.length - start &&
      end < accepted.length - start &&
      previous[previous.length - 1 - end] === accepted[accepted.length - 1 - end]
    )
      end += 1;
    const first = from + accepted.slice(0, start).join("").length;
    const last = to - (end ? accepted.slice(-end).join("").length : 0);
    if (first < last) range = { from: first, to: last };
  });
  return count === 1 ? range : null;
}

type CompositionInput = {
  original: Text;
  changes: ChangeSet;
  ended: boolean;
  accepted: EditorState | null;
};

export function chineseTyping(settings: EditorChineseTyping) {
  if (!settings.spacing && !settings.cornerQuotes) return [];
  const views = new WeakMap<EditorState, CompositionTyping>();

  class CompositionTyping {
    input: CompositionInput | null = null;
    private frame: number | null = null;
    private readonly window: Window | null;

    constructor(readonly view: EditorView) {
      this.window = view.contentDOM.ownerDocument.defaultView;
      views.set(view.state, this);
      view.contentDOM.addEventListener("compositionstart", this.start);
      view.contentDOM.addEventListener("compositionend", this.end);
      view.contentDOM.addEventListener("blur", this.retire);
    }

    update(update: ViewUpdate) {
      if (views.get(update.startState) === this) views.delete(update.startState);
      views.set(update.state, this);
      const input = this.input;
      if (!input) return;
      if (!editable(update.state)) return this.retire();
      for (const transaction of update.transactions) {
        if (transaction.isUserEvent("input.type.compose") && transaction.docChanged) {
          input.changes = input.changes.compose(transaction.changes);
          input.accepted = transaction.state;
        } else if (
          transaction.docChanged ||
          (transaction.selection && !transaction.newSelection.eq(transaction.startState.selection))
        ) {
          this.retire();
          return;
        }
      }
    }

    private start = (event: CompositionEvent) => {
      if (event.target !== this.view.contentDOM) return;
      this.retire();
      const state = this.view.state;
      if (!editable(state)) return;
      this.input = {
        original: state.doc,
        changes: ChangeSet.empty(state.doc.length),
        ended: false,
        accepted: null,
      };
    };

    private end = (event: CompositionEvent) => {
      if (event.target !== this.view.contentDOM || !this.input || this.input.ended) return;
      if (!event.data) return this.retire();
      this.input.ended = true;
      this.frame = this.window?.requestAnimationFrame(this.finish) ?? null;
    };

    private finish = () => {
      const input = this.input;
      this.frame = null;
      this.input = null;
      const { view } = this;
      const state = view.state;
      if (
        !input?.accepted ||
        input.accepted.doc !== state.doc ||
        !input.accepted.selection.eq(state.selection) ||
        !view.dom.isConnected ||
        view.compositionStarted ||
        !editable(state)
      )
        return;
      const typed = typedRange(input.original, input.changes);
      if (!typed) return;
      const changes = planTypedChineseTypography(state.doc, typed, settings);
      if (!changes) return;
      const selection = state.selection.map(changes, -1);
      // CM groups this exact user event with the IME's existing history item.
      const transaction = state.update({ changes, selection, userEvent: "input.type.compose" });
      if (transaction.newDoc.eq(changes.apply(state.doc)) && transaction.newSelection.eq(selection))
        view.dispatch(transaction);
    };

    private retire = () => {
      if (this.frame !== null) this.window?.cancelAnimationFrame(this.frame);
      this.frame = null;
      this.input = null;
    };

    destroy() {
      this.retire();
      this.view.contentDOM.removeEventListener("compositionstart", this.start);
      this.view.contentDOM.removeEventListener("compositionend", this.end);
      this.view.contentDOM.removeEventListener("blur", this.retire);
      if (views.get(this.view.state) === this) views.delete(this.view.state);
    }
  }

  return [
    ViewPlugin.fromClass(CompositionTyping),
    Prec.highest(
      EditorState.transactionFilter.of((transaction) => {
        const view = views.get(transaction.startState);
        if (
          transaction.annotation(Transaction.userEvent) !== "input.type" ||
          !transaction.docChanged ||
          !editable(transaction.startState) ||
          view?.input ||
          view?.view.compositionStarted
        )
          return transaction;
        const typed = typedRange(transaction.startState.doc, transaction.changes);
        if (!typed) return transaction;
        const changes = planTypedChineseTypography(transaction.newDoc, typed, settings);
        if (!changes) return transaction;
        return [
          transaction,
          {
            changes,
            selection: transaction.newSelection.map(changes, -1),
            sequential: true,
          },
        ];
      }),
    ),
  ];
}

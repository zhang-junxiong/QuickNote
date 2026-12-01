import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionStatus,
  moveCompletionSelection,
  pickedCompletion,
  selectedCompletion,
  startCompletion,
  type Completion,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import {
  EditorState,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type Text,
} from "@codemirror/state";
import { EditorView, ViewPlugin, logException, type ViewUpdate } from "@codemirror/view";
import { canTriggerSlashInsert } from "./slash-context";

type SlashCommand = {
  label: string;
  keywords: readonly string[];
  run(view: EditorView): boolean;
};

type SlashAnchor = { from: number };

const queryPattern = /^\/[\p{L}\p{M}\p{N} _-]{0,60}$/u;

function singleChange(transaction: Transaction) {
  let change: { from: number; to: number; inserted: Text } | undefined;
  let count = 0;
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    count += 1;
    change = { from, to, inserted };
  }, true);
  return count === 1 ? change : undefined;
}

function normalizeQuery(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}

const moveDown = moveCompletionSelection(true);
const moveUp = moveCompletionSelection(false);

/** Insert Markdown blocks from a command list at a freshly typed slash. */
export function createSlashInsert(commands: readonly SlashCommand[]): Extension {
  if (!commands.length) return [];
  const dismissSlash = StateEffect.define<null>();
  const slashAnchor = StateField.define<SlashAnchor | null>({
    create: () => null,
    update(anchor, tr) {
      const { startState, state } = tr;
      if (state.readOnly || tr.effects.some((effect) => effect.is(dismissSlash))) return null;
      if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
      const head = state.selection.main.head;
      const previous = startState.selection.main;
      if (!tr.docChanged) return head === previous.head ? anchor : null;

      const event = tr.annotation(Transaction.userEvent);
      if (event !== "input.type" && event !== "input.type.compose" && event !== "delete.backward")
        return null;
      const change = singleChange(tr);
      if (!change || !previous.empty || startState.selection.ranges.length !== 1) return null;
      if (!anchor) {
        return event === "input.type" &&
          !startState.readOnly &&
          change.from === previous.head &&
          change.to === change.from &&
          change.inserted.length === 1 &&
          change.inserted.toString() === "/" &&
          head === change.from + 1 &&
          canTriggerSlashInsert(startState, change.from)
          ? { from: change.from }
          : null;
      }

      // During composition, an IME may replace an existing suffix of the query.
      // It cannot edit the slash or any surrounding text through this session.
      if (
        change.from <= anchor.from ||
        change.to !== previous.head ||
        head !== change.from + change.inserted.length ||
        !queryPattern.test(state.sliceDoc(anchor.from, head))
      )
        return null;
      return anchor;
    },
  });

  function readQuery(state: EditorState) {
    const anchor = state.field(slashAnchor, false);
    const { selection } = state;
    if (!anchor || state.readOnly || selection.ranges.length !== 1 || !selection.main.empty)
      return null;
    const to = selection.main.head;
    if (to <= anchor.from) return null;
    const literal = state.sliceDoc(anchor.from, to);
    return queryPattern.test(literal) ? { anchor, to, literal } : null;
  }

  function dismiss(view: EditorView) {
    if (!view.state.field(slashAnchor, false)) return false;
    const handled = closeCompletion(view);
    view.dispatch({ effects: dismissSlash.of(null) });
    return handled;
  }

  const entries = commands.map((command) => {
    const normalized = [command.label, ...command.keywords].map(normalizeQuery);
    const option: Completion = {
      label: command.label,
      apply(view, completion, from, to) {
        const query = readQuery(view.state);
        if (
          !view.hasFocus ||
          view.compositionStarted ||
          !query ||
          query.anchor.from !== from ||
          query.to !== to ||
          !matches(query.literal, normalized)
        )
          return;
        view.dispatch({
          changes: { from, to },
          selection: { anchor: from },
          effects: dismissSlash.of(null),
          annotations: [
            pickedCompletion.of(completion),
            Transaction.addToHistory.of(false),
            isolateHistory.of("before"),
          ],
          userEvent: "input.complete",
        });
        const cleaned = view.state.doc;
        try {
          if (command.run(view)) return;
        } catch (error) {
          logException(view.state, error, "QuickNote slash insertion");
        }
        // A cancelled or unavailable command keeps the literal input editable
        // and undoable. Never restore to a different document or caret.
        if (
          view.state.doc !== cleaned ||
          view.state.selection.main.head !== from ||
          view.state.field(slashAnchor, false) === undefined
        )
          return;
        view.dispatch({
          changes: { from, insert: query.literal },
          selection: { anchor: to },
          annotations: isolateHistory.of("full"),
          userEvent: "input",
        });
      },
    };
    return { normalized, option };
  });

  function matches(literal: string, aliases: readonly string[]) {
    const terms = normalizeQuery(literal.slice(1)).split(/ +/);
    return terms.every((term) => aliases.some((alias) => alias.includes(term)));
  }

  function optionsFor(literal: string) {
    return entries
      .filter((entry) => matches(literal, entry.normalized))
      .map((entry) => entry.option);
  }

  function resultFor(state: EditorState): CompletionResult | null {
    const query = readQuery(state);
    if (!query) return null;
    const options = optionsFor(query.literal);
    if (!options.length) return null;
    return {
      from: query.anchor.from,
      to: query.to,
      options,
      filter: false,
      update: (_result, _from, _to, context) => resultFor(context.state),
    };
  }

  const lifecycle = ViewPlugin.fromClass(
    class {
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        view.dom.addEventListener("mousedown", this.guardPick, true);
      }

      private guardPick = (event: MouseEvent) => {
        const element = event.target as Element | null;
        if (!element?.closest?.(".qn-slash-insert")) return;
        if (
          event.button === 0 &&
          this.view.hasFocus &&
          !this.view.compositionStarted &&
          completionStatus(this.view.state) === "active" &&
          readQuery(this.view.state)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
      };

      update(update: ViewUpdate) {
        const anchor = update.state.field(slashAnchor);
        if (
          !anchor &&
          update.startState.field(slashAnchor, false) &&
          completionStatus(update.state) !== null
        ) {
          queueMicrotask(() => {
            if (!this.destroyed && !this.view.state.field(slashAnchor, false))
              closeCompletion(this.view);
          });
          return;
        }
        if (update.focusChanged && !this.view.hasFocus) {
          if (anchor)
            queueMicrotask(() => {
              if (!this.destroyed && this.view.state.field(slashAnchor, false) === anchor)
                dismiss(this.view);
            });
        }
        // Open only for a validated slash. An edit can recover a query which
        // previously had no results and was dismissed by CodeMirror.
        if (update.docChanged && completionStatus(update.state) === null && resultFor(update.state))
          queueMicrotask(() => {
            if (
              !this.destroyed &&
              this.view.hasFocus &&
              this.view.state.field(slashAnchor, false) === anchor &&
              completionStatus(this.view.state) === null &&
              resultFor(this.view.state)
            )
              startCompletion(this.view);
          });
      }

      destroy() {
        this.destroyed = true;
        this.view.dom.removeEventListener("mousedown", this.guardPick, true);
      }
    },
  );

  return [
    slashAnchor,
    EditorState.phrases.of({ Completions: "插入 Markdown 内容" }),
    autocompletion({
      override: [(context) => resultFor(context.state)],
      activateOnTyping: false,
      activateOnTypingDelay: 0,
      interactionDelay: 0,
      defaultKeymap: false,
      tooltipClass: () => "qn-slash-insert",
      icons: false,
      maxRenderedOptions: 12,
    }),
    lifecycle,
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, view) {
          if (
            event.defaultPrevented ||
            event.isComposing ||
            event.keyCode === 229 ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.shiftKey ||
            !view.hasFocus ||
            view.compositionStarted
          )
            return false;
          if (event.key === "Escape") return dismiss(view);
          if (event.key !== "Enter" && event.key !== "ArrowDown" && event.key !== "ArrowUp")
            return false;
          const query = readQuery(view.state);
          const selected = selectedCompletion(view.state);
          if (!query || !selected || !optionsFor(query.literal).includes(selected)) return false;
          if (event.key === "ArrowDown") return moveDown(view);
          if (event.key === "ArrowUp") return moveUp(view);
          return acceptCompletion(view);
        },
      }),
    ),
    EditorView.theme({
      "& .cm-tooltip.qn-slash-insert": {
        backgroundColor: "var(--color-surface)",
        border: "1px solid var(--color-border)",
        borderRadius: "8px",
        color: "var(--color-text)",
        boxShadow: "0 6px 16px #0002",
      },
      ".qn-slash-insert > ul": {
        minWidth: "10rem",
        maxHeight: "min(19rem, 40vh)",
        padding: "4px",
        fontFamily: "var(--font-ui)",
        fontSize: "0.875rem",
      },
      ".qn-slash-insert > ul > li": { padding: "5px 8px", borderRadius: "4px" },
      ".qn-slash-insert > ul > li[aria-selected]": {
        color: "var(--color-accent)",
        backgroundColor: "var(--color-accent-soft)",
      },
    }),
  ];
}

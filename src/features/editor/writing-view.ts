import type { EditorSelection, Extension, Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import "./writing-view.css";

export interface EditorWritingView {
  focus: boolean;
  typewriter: boolean;
}

const activeLine = Decoration.line({ class: "qn-writing-active-line" });

function writingLines(view: EditorView) {
  const { doc, selection } = view.state;
  const positions = new Set<number>();
  for (const selectionRange of selection.ranges) {
    for (const rendered of view.visibleRanges) {
      const from = Math.max(selectionRange.from, rendered.from);
      const to = Math.min(selectionRange.to, rendered.to);
      if (from > to) continue;
      for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
        positions.add(line.from);
        if (line.to >= to) break;
      }
    }
  }
  return Decoration.set(
    [...positions].map((position) => activeLine.range(position)),
    true,
  );
}

const focusView = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = writingLines(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = writingLines(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

class TypewriterView {
  private frame: number | null = null;
  private composingCell: HTMLTextAreaElement | null = null;
  private previousHeight = 0;
  private requested: { doc: Text; selection: EditorSelection } | null = null;
  private readonly resizeObserver: ResizeObserver | null;

  constructor(
    private readonly view: EditorView,
    private preservePosition: boolean,
  ) {
    const root = view.dom;
    root.addEventListener("focusin", this.onTableChange);
    root.addEventListener("input", this.onTableChange);
    root.addEventListener("compositionstart", this.onCompositionStart);
    root.addEventListener("compositionend", this.onCompositionEnd);
    const Observer = root.ownerDocument.defaultView?.ResizeObserver;
    this.resizeObserver = Observer ? new Observer(this.updateInsets) : null;
    this.resizeObserver?.observe(view.scrollDOM);
    this.updateInsets();
    this.schedule();
  }

  update(update: ViewUpdate) {
    if (
      (update.docChanged || update.selectionSet) &&
      update.transactions.some(
        (transaction) =>
          !transaction.isUserEvent("select.search") &&
          !transaction.isUserEvent("input.replace") &&
          ["input", "delete", "select", "undo", "redo"].some((kind) =>
            transaction.isUserEvent(kind),
          ),
      )
    ) {
      this.resumeCentering();
    }
  }

  destroy() {
    const root = this.view.dom;
    root.removeEventListener("focusin", this.onTableChange);
    root.removeEventListener("input", this.onTableChange);
    root.removeEventListener("compositionstart", this.onCompositionStart);
    root.removeEventListener("compositionend", this.onCompositionEnd);
    root.style.removeProperty("--qn-typewriter-half-height");
    this.resizeObserver?.disconnect();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
  }

  private isTableCell(target: EventTarget | null): target is HTMLTextAreaElement {
    return (
      target instanceof HTMLTextAreaElement &&
      target.classList.contains("cm-table-cell") &&
      this.view.contentDOM.contains(target)
    );
  }

  private onTableChange = (event: Event) => {
    if (!this.isTableCell(event.target)) return;
    if (event instanceof InputEvent && event.isComposing) return;
    this.resumeCentering();
  };

  private onCompositionStart = (event: CompositionEvent) => {
    if (this.isTableCell(event.target)) this.composingCell = event.target;
  };

  private onCompositionEnd = (event: CompositionEvent) => {
    if (event.target === this.composingCell) {
      this.composingCell = null;
      this.resumeCentering();
      return;
    }
    this.schedule();
  };

  private updateInsets = () => {
    const height = this.view.scrollDOM.clientHeight;
    if (height === this.previousHeight) return;
    this.previousHeight = height;
    this.view.dom.style.setProperty("--qn-typewriter-half-height", `${height / 2}px`);
    this.schedule();
  };

  private schedule() {
    // Hydration and layout changes should honor the saved reading position.
    if (this.preservePosition) return;
    const { doc, selection } = this.view.state;
    this.requested = { doc, selection };
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const requested = this.requested;
      this.requested = null;
      if (requested) this.center(requested);
    });
  }

  private resumeCentering() {
    this.preservePosition = false;
    this.schedule();
  }

  private center({ doc, selection }: { doc: Text; selection: EditorSelection }) {
    const view = this.view;
    const { state, scrollDOM } = view;
    if (
      !view.dom.isConnected ||
      view.compositionStarted ||
      state.doc !== doc ||
      !state.selection.eq(selection)
    )
      return;
    const active = view.root.activeElement;
    if (this.isTableCell(active)) {
      if (active === this.composingCell) return;
      const cell = active.getBoundingClientRect();
      const page = scrollDOM.getBoundingClientRect();
      scrollDOM.scrollTop += cell.top + cell.height / 2 - (page.top + scrollDOM.clientHeight / 2);
      return;
    }
    if (active !== view.contentDOM || !state.selection.main.empty) return;
    view.dispatch({
      effects: EditorView.scrollIntoView(state.selection.main.head, { y: "center" }),
    });
  }
}

const typewriterView = ViewPlugin.fromClass(TypewriterView);
const activatedTypewriterView = typewriterView.of(false);
const restoredTypewriterView = typewriterView.of(true);

export function writingViewExtensions(
  modes?: EditorWritingView,
  preservePosition = false,
): Extension {
  const extensions: Extension[] = [];
  if (modes?.focus) {
    extensions.push(EditorView.editorAttributes.of({ class: "qn-writing-focus" }), focusView);
  }
  if (modes?.typewriter) {
    extensions.push(
      EditorView.editorAttributes.of({ class: "qn-writing-typewriter" }),
      preservePosition ? restoredTypewriterView : activatedTypewriterView,
    );
  }
  return extensions;
}

import type { Text } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { tableCellAt } from "./markdown/table-widget";

interface PositionSample {
  doc: Text;
  position: number;
}

const MANUAL_SCROLL_WINDOW_MS = 350;

/** Report a position from the live selection, or from the top visible block while reading. */
export function outlinePositionTracking(onPosition: (position: number) => void) {
  return ViewPlugin.fromClass(
    class {
      private live = true;
      private preferCaret = false;
      private followViewport = false;
      private manualScrollUntil = 0;
      private last: PositionSample | null = null;

      constructor(private readonly view: EditorView) {
        view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
        view.scrollDOM.addEventListener("wheel", this.onWheel, { passive: true });
        view.scrollDOM.addEventListener("touchmove", this.onTouchMove, { passive: true });
        view.scrollDOM.addEventListener("pointerdown", this.onPointerDown, { passive: true });
        view.dom.addEventListener("focusin", this.onFocus);
        this.schedule();
      }

      update(update: ViewUpdate) {
        const editing = update.transactions.some((transaction) =>
          ["select", "input", "delete", "undo", "redo"].some((kind) =>
            transaction.isUserEvent(kind),
          ),
        );
        if (update.selectionSet || editing) this.schedule(true);
        else if (update.docChanged || update.viewportChanged || update.geometryChanged)
          this.schedule();
      }

      destroy() {
        this.live = false;
        this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
        this.view.scrollDOM.removeEventListener("wheel", this.onWheel);
        this.view.scrollDOM.removeEventListener("touchmove", this.onTouchMove);
        this.view.scrollDOM.removeEventListener("pointerdown", this.onPointerDown);
        this.view.dom.removeEventListener("focusin", this.onFocus);
      }

      private readonly onScroll = () => {
        if (performance.now() < this.manualScrollUntil) {
          this.followViewport = true;
          this.preferCaret = false;
          this.manualScrollUntil = 0;
        }
        this.schedule();
      };

      private markManualScroll() {
        this.manualScrollUntil = performance.now() + MANUAL_SCROLL_WINDOW_MS;
      }

      private readonly onWheel = (event: WheelEvent) => {
        if (event.deltaY && !event.ctrlKey && !event.metaKey && !event.defaultPrevented)
          this.markManualScroll();
      };

      private readonly onTouchMove = (event: TouchEvent) => {
        if (!event.defaultPrevented) this.markManualScroll();
      };

      private readonly onPointerDown = (event: PointerEvent) => {
        const scroller = this.view.scrollDOM;
        if (
          event.button !== 0 ||
          event.target !== scroller ||
          scroller.scrollHeight <= scroller.clientHeight
        )
          return;
        const contentLeft = scroller.getBoundingClientRect().left + scroller.clientLeft;
        if (event.clientX < contentLeft || event.clientX >= contentLeft + scroller.clientWidth)
          this.markManualScroll();
      };

      private readonly onFocus = (event: FocusEvent) => {
        if (tableCellAt(event.target)) this.schedule(true);
      };

      private schedule(preferCaret = false) {
        if (preferCaret) {
          this.preferCaret = true;
          this.followViewport = false;
          this.manualScrollUntil = 0;
        }
        this.view.requestMeasure({
          key: this,
          read: () => this.read(),
          write: (sample) => {
            if (!sample || !this.live || this.view.state.doc !== sample.doc) return;
            if (this.last?.doc === sample.doc && this.last.position === sample.position) return;
            this.last = sample;
            onPosition(sample.position);
          },
        });
      }

      private read(): PositionSample | null {
        const { view } = this;
        if (!this.live || !view.dom.isConnected) return null;
        const { doc, selection } = view.state;
        const cell = tableCellAt(view.root.activeElement);
        const caret =
          cell && view.contentDOM.contains(cell) ? view.posAtDOM(cell) : selection.main.head;
        const useCaret = this.preferCaret;
        this.preferCaret = false;
        if (useCaret) return { doc, position: caret };

        const scroller = view.scrollDOM;
        const top = scroller.getBoundingClientRect().top + scroller.clientTop - view.documentTop;
        const caretLine = view.lineBlockAt(caret);
        const position =
          !this.followViewport &&
          caretLine.bottom > top &&
          caretLine.top < top + scroller.clientHeight
            ? caret
            : view.lineBlockAtHeight(Math.max(0, top)).from;
        return { doc, position };
      }
    },
  );
}

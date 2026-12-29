import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  canDropMarkdownBlock,
  dragBlockAt,
  moveMarkdownBlockTo,
  type MarkdownDragBlock,
} from "./move-markdown-block";
import { flushActiveTableEdit } from "./table-widget";
import { LARGE_DOCUMENT } from "./document-text";
import "./block-drag.css";

interface Point {
  x: number;
  y: number;
}

interface Gesture {
  pointer: number;
  origin: Point;
  point: Point;
  source: MarkdownDragBlock;
  moved: boolean;
}

interface Drop {
  block: MarkdownDragBlock;
  side: "before" | "after";
}

const moveThreshold = 5;
const scrollThreshold = 38;
const gripSize = 20;
const blockWidget = ".cm-table-widget, [data-preview-kind], .qn-front-matter";

function pointOf(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

function within(point: Point, rect: DOMRect) {
  return (
    rect.left <= point.x && point.x < rect.right && rect.top <= point.y && point.y < rect.bottom
  );
}

class BlockDrag {
  private readonly owner: Document;
  private readonly window: Window;
  private readonly grip: HTMLButtonElement;
  private readonly edge: HTMLElement;
  private hover: Point | null = null;
  private offered: MarkdownDragBlock | null = null;
  private gesture: Gesture | null = null;
  private scrollFrame = 0;
  private typingTimer = 0;
  private destroyed = false;

  constructor(private readonly view: EditorView) {
    this.owner = view.dom.ownerDocument;
    this.window = this.owner.defaultView!;
    this.grip = this.owner.createElement("button");
    this.grip.type = "button";
    this.grip.tabIndex = -1;
    this.grip.className = "qn-block-drag-grip";
    this.grip.title = "拖动移动同层内容（键盘使用 Alt+↑/↓）";
    this.grip.setAttribute("aria-label", "拖动当前块");
    this.grip.hidden = true;
    this.edge = this.owner.createElement("div");
    this.edge.className = "qn-block-drag-edge";
    this.edge.hidden = true;
    this.edge.setAttribute("aria-hidden", "true");
    this.view.dom.append(this.grip, this.edge);

    this.grip.addEventListener("pointerdown", this.press);
    this.grip.addEventListener("lostpointercapture", this.cancelPointer);
    this.view.dom.addEventListener("pointermove", this.trackHover);
    this.view.dom.addEventListener("pointerleave", this.clearHover);
    this.view.dom.addEventListener("compositionstart", this.composition, true);
    this.view.dom.addEventListener("compositionend", this.composition, true);
    this.measure();
  }

  update(update: ViewUpdate) {
    if (this.gesture && !this.canMove(this.gesture.source)) this.stop();
    if (!this.gesture && update.selectionSet) this.hover = null;
    if (update.docChanged) {
      this.clearTypingTimer();
      if (!this.gesture && update.state.doc.length >= LARGE_DOCUMENT) {
        // Never offer a stale source. Recompute on a pause or the next pointer move.
        this.offered = null;
        this.grip.hidden = true;
        this.typingTimer = this.window.setTimeout(() => {
          this.typingTimer = 0;
          this.measure();
        }, 250);
      }
    }
    if (
      update.docChanged ||
      update.selectionSet ||
      update.focusChanged ||
      update.viewportChanged ||
      update.geometryChanged ||
      update.state.readOnly !== update.startState.readOnly
    )
      this.measure();
  }

  private clearTypingTimer() {
    if (this.typingTimer) this.window.clearTimeout(this.typingTimer);
    this.typingTimer = 0;
  }
  destroy() {
    this.destroyed = true;
    this.clearTypingTimer();
    this.stop();
    this.grip.removeEventListener("pointerdown", this.press);
    this.grip.removeEventListener("lostpointercapture", this.cancelPointer);
    this.view.dom.removeEventListener("pointermove", this.trackHover);
    this.view.dom.removeEventListener("pointerleave", this.clearHover);
    this.view.dom.removeEventListener("compositionstart", this.composition, true);
    this.view.dom.removeEventListener("compositionend", this.composition, true);
    this.grip.remove();
    this.edge.remove();
  }

  private canMove(block?: MarkdownDragBlock) {
    return (
      !this.destroyed &&
      this.view.dom.isConnected &&
      !this.view.state.readOnly &&
      this.view.state.facet(EditorView.editable) &&
      !this.view.compositionStarted &&
      (!block || block.document === this.view.state.doc)
    );
  }

  private trackHover = (event: PointerEvent) => {
    if (
      this.gesture ||
      event.buttons ||
      (event.target instanceof Node && this.grip.contains(event.target))
    )
      return;
    this.clearTypingTimer();
    this.hover = pointOf(event);
    this.measure();
  };

  private clearHover = () => {
    this.hover = null;
    this.measure();
  };

  private composition = (event: CompositionEvent) => {
    if (event.type === "compositionstart") {
      this.stop();
      this.offered = null;
      this.grip.hidden = true;
    }
    this.measure();
  };

  private blockAtPoint(point: Point, role: "source" | "target", viewport: DOMRect) {
    if (!within(point, viewport)) return null;
    const hit = this.owner.elementFromPoint?.(point.x, point.y);
    if (!hit || !this.view.contentDOM.contains(hit)) return null;
    const widget = hit.closest(blockWidget);
    if (role === "source" && widget?.matches(".cm-table-widget")) return null;
    if (widget) return dragBlockAt(this.view.state, this.view.posAtDOM(widget), role);

    const exact = this.view.posAtCoords(point);
    if (exact !== null) return dragBlockAt(this.view.state, exact, role);
    // A vertical drag can stay in the left padding beside the text.
    const height = point.y - this.view.documentTop;
    const line = this.view.lineBlockAtHeight(height);
    return line.top <= height && height < line.bottom
      ? dragBlockAt(this.view.state, line.from, role)
      : null;
  }

  private geometry(block: MarkdownDragBlock) {
    const start = this.view.lineBlockAt(block.from);
    const end = this.view.lineBlockAt(Math.max(block.from, block.to - 1));
    const top = this.view.documentTop;
    return {
      left:
        this.view.coordsAtPos(block.marker, 1)?.left ??
        this.view.contentDOM.getBoundingClientRect().left + 22,
      top: top + start.top,
      bottom: top + end.bottom,
    };
  }

  private dropAt(point: Point, source: MarkdownDragBlock, viewport: DOMRect): Drop | null {
    const block = this.blockAtPoint(point, "target", viewport);
    if (!block) return null;
    const { top, bottom } = this.geometry(block);
    const side = point.y < (top + bottom) / 2 ? "before" : "after";
    return canDropMarkdownBlock(source, block, side) ? { block, side } : null;
  }

  private measure() {
    if (this.destroyed || this.typingTimer) return;
    this.view.requestMeasure({
      key: this,
      read: () => {
        if (this.typingTimer || !this.canMove()) return null;
        const frame = this.view.dom.getBoundingClientRect();
        const viewport = this.view.scrollDOM.getBoundingClientRect();
        const gesture = this.gesture;
        const block =
          gesture?.source ??
          (this.hover
            ? this.blockAtPoint(this.hover, "source", viewport)
            : this.view.hasFocus
              ? dragBlockAt(this.view.state, this.view.state.selection.main.head)
              : null);
        const anchor = block && this.geometry(block);
        const grip =
          anchor &&
          anchor.left - viewport.left >= 12 &&
          anchor.bottom > viewport.top &&
          anchor.top < viewport.bottom;
        const drop = gesture?.moved ? this.dropAt(gesture.point, gesture.source, viewport) : null;
        const destination = drop && this.geometry(drop.block);
        const edge = destination && (drop.side === "before" ? destination.top : destination.bottom);
        return {
          block,
          gesture,
          drop,
          grip: grip
            ? {
                x: Math.max(viewport.left, anchor.left - gripSize - 3) - frame.left,
                y:
                  Math.max(viewport.top, Math.min(anchor.top + 2, viewport.bottom - gripSize)) -
                  frame.top,
                width: Math.min(gripSize, anchor.left - viewport.left - 1),
              }
            : null,
          edge:
            destination && edge !== null && edge >= viewport.top && edge <= viewport.bottom
              ? {
                  x: Math.max(viewport.left + 4, destination.left) - frame.left,
                  y: edge - frame.top,
                  right: frame.right - viewport.right + 12,
                }
              : null,
          scroll: gesture?.moved ? this.scrollAmount(gesture.point, viewport) : 0,
        };
      },
      write: (layout) => {
        if (this.destroyed) return;
        this.offered = layout?.grip ? layout.block : null;
        // Keep the captured element available while its source scrolls out of the viewport.
        this.grip.hidden = !layout?.grip && !layout?.gesture;
        if (layout?.grip) {
          this.grip.style.left = `${layout.grip.x}px`;
          this.grip.style.top = `${layout.grip.y}px`;
          this.grip.style.width = `${layout.grip.width}px`;
          this.grip.dataset.blockFrom = String(layout.block?.from);
        }
        this.edge.hidden = !layout?.edge;
        if (layout?.edge && layout.drop) {
          this.edge.style.left = `${layout.edge.x}px`;
          this.edge.style.top = `${layout.edge.y}px`;
          this.edge.style.right = `${layout.edge.right}px`;
          this.edge.dataset.placement = layout.drop.side;
        }
        this.window.cancelAnimationFrame(this.scrollFrame);
        if (layout?.scroll && this.gesture === layout.gesture) {
          this.scrollFrame = this.window.requestAnimationFrame(() => {
            if (this.gesture !== layout.gesture) return;
            const scroller = this.view.scrollDOM;
            const before = scroller.scrollTop;
            scroller.scrollTop += layout.scroll;
            if (scroller.scrollTop !== before) this.measure();
          });
        }
      },
    });
  }

  private scrollAmount(point: Point, viewport: DOMRect) {
    if (!within(point, viewport)) return 0;
    const top = point.y - viewport.top;
    const bottom = viewport.bottom - point.y;
    const distance = Math.min(top, bottom);
    return distance >= scrollThreshold
      ? 0
      : (top < bottom ? -1 : 1) * Math.ceil((scrollThreshold - distance) / 2);
  }

  private press = (event: PointerEvent) => {
    const source = this.offered;
    if (this.gesture || !source || !event.isPrimary || event.button !== 0 || !this.canMove(source))
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!flushActiveTableEdit(this.view, false) || !this.canMove(source)) {
      this.measure();
      return;
    }
    const origin = pointOf(event);
    this.gesture = { source, origin, point: origin, moved: false, pointer: event.pointerId };
    try {
      this.grip.setPointerCapture?.(event.pointerId);
    } catch {
      // Document listeners also handle synthetic pointers without capture.
    }
    this.owner.addEventListener("pointermove", this.move, true);
    this.owner.addEventListener("pointerup", this.release, true);
    this.owner.addEventListener("pointercancel", this.cancelPointer, true);
    this.owner.addEventListener("keydown", this.escape, true);
    this.window.addEventListener("blur", this.stop);
  };

  private move = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (!event.buttons || !this.canMove(gesture.source)) {
      this.stop();
      return;
    }
    gesture.point = pointOf(event);
    const { point, origin } = gesture;
    if (!gesture.moved && Math.hypot(point.x - origin.x, point.y - origin.y) < moveThreshold)
      return;
    gesture.moved = true;
    this.grip.classList.add("qn-block-dragging");
    event.preventDefault();
    this.measure();
  };

  private release = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    this.stop();
    if (!gesture.moved || event.button !== 0 || !this.canMove(gesture.source)) return;
    event.preventDefault();
    const drop = this.dropAt(
      pointOf(event),
      gesture.source,
      this.view.scrollDOM.getBoundingClientRect(),
    );
    if (
      drop &&
      flushActiveTableEdit(this.view, false) &&
      this.canMove(gesture.source) &&
      moveMarkdownBlockTo(this.view, gesture.source, drop.block, drop.side)
    )
      this.view.focus();
  };

  private cancelPointer = (event: PointerEvent) => {
    if (event.pointerId === this.gesture?.pointer) this.stop();
  };

  private escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.stop();
  };

  private stop = () => {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = null;
    this.hover = null;
    this.window.cancelAnimationFrame(this.scrollFrame);
    if (this.grip.hasPointerCapture?.(gesture.pointer))
      this.grip.releasePointerCapture(gesture.pointer);
    this.owner.removeEventListener("pointermove", this.move, true);
    this.owner.removeEventListener("pointerup", this.release, true);
    this.owner.removeEventListener("pointercancel", this.cancelPointer, true);
    this.owner.removeEventListener("keydown", this.escape, true);
    this.window.removeEventListener("blur", this.stop);
    this.grip.classList.remove("qn-block-dragging");
    this.edge.hidden = true;
    this.measure();
  };
}

export const markdownBlockDrag = ViewPlugin.fromClass(BlockDrag);

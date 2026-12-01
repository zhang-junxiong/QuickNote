import type { Text } from "@codemirror/state";
import type { TableMoveAxis } from "./table-model";
import "./table-reorder.css";

interface ReorderOptions {
  canStart(): boolean;
  document(): Text;
  select(axis: TableMoveAxis, index: number, document: Text): void;
  move(axis: TableMoveAxis, from: number, to: number, document: Text): void;
}

interface Drag {
  axis: TableMoveAxis;
  from: number;
  grip: HTMLButtonElement;
  document: Text;
  pointer: number;
  x: number;
  y: number;
  moved: boolean;
  target: number | null;
}

const widgetSelector = ".cm-table-widget";
const gripSelector = "[data-table-move-axis][data-table-move-index]";
const moveThreshold = 5;

function itemIndex(value: string | undefined, axis: TableMoveAxis): number | null {
  if (!value) return null;
  const index = Number(value);
  return Number.isInteger(index) && index >= (axis === "row" ? 1 : 0) ? index : null;
}

/** Pointer moves stay in the source table and defer document changes until the drop. */
export function bindTableReorder(root: HTMLElement, options: ReorderOptions) {
  const page = root.ownerDocument;
  const window = page.defaultView;
  let drag: Drag | null = null;
  let marked: HTMLElement[] = [];
  let markerClass = "";

  function clearMarker() {
    for (const element of marked) element.classList.remove(markerClass);
    marked = [];
  }

  function stop() {
    const current = drag;
    drag = null;
    if (current && root.hasPointerCapture?.(current.pointer)) {
      root.releasePointerCapture(current.pointer);
    }
    clearMarker();
    root.classList.remove("cm-table-reordering");
    page.removeEventListener("pointermove", pointerMove, true);
    page.removeEventListener("pointerup", pointerUp, true);
    page.removeEventListener("pointercancel", pointerCancel, true);
    page.removeEventListener("keydown", keyDown, true);
    window?.removeEventListener("blur", stop);
  }

  function targetAt(event: PointerEvent, axis: TableMoveAxis): number | null {
    const within = page.elementFromPoint(event.clientX, event.clientY);
    if (within?.closest(widgetSelector) !== root) return null;
    if (axis === "row") {
      return itemIndex(within.closest<HTMLElement>("tr[data-table-row]")?.dataset.tableRow, axis);
    }
    return itemIndex(
      within.closest<HTMLElement>(":is(th, td)[data-table-column]")?.dataset.tableColumn,
      axis,
    );
  }

  function highlight(target: number | null, current: Drag) {
    if (current.target === target) return;
    clearMarker();
    current.target = target;
    if (target === null || target === current.from) return;
    const side = target < current.from ? "before" : "after";
    markerClass = `cm-table-reorder-${current.axis}-${side}`;
    const selector =
      current.axis === "row"
        ? `tr[data-table-row="${target}"]`
        : `:is(th, td)[data-table-column="${target}"]`;
    marked = Array.from(root.querySelectorAll<HTMLElement>(selector));
    for (const element of marked) element.classList.add(markerClass);
  }

  function beyondThreshold(event: PointerEvent, current: Drag) {
    return Math.hypot(event.clientX - current.x, event.clientY - current.y) >= moveThreshold;
  }

  function pointerMove(event: PointerEvent) {
    const current = drag;
    if (current?.pointer !== event.pointerId) return;
    if (
      !event.buttons ||
      !root.isConnected ||
      !options.canStart() ||
      options.document() !== current.document
    ) {
      stop();
      return;
    }
    if (!current.moved) {
      if (!beyondThreshold(event, current)) return;
      current.moved = true;
      root.classList.add("cm-table-reordering");
    }
    event.preventDefault();
    highlight(targetAt(event, current.axis), current);
  }

  function pointerUp(event: PointerEvent) {
    const current = drag;
    if (current?.pointer !== event.pointerId) return;
    const target = current.moved ? targetAt(event, current.axis) : null;
    stop();
    if (!root.isConnected || !options.canStart() || options.document() !== current.document) return;
    if (current.moved) {
      event.preventDefault();
      if (target !== null && target !== current.from) {
        options.move(current.axis, current.from, target, current.document);
      }
      return;
    }
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      beyondThreshold(event, current) ||
      current.grip.disabled ||
      current.grip.closest(widgetSelector) !== root
    )
      return;
    // Pointer capture retargets the event to the widget. Only select the grip
    // still under the release point, not the adjacent insertion button.
    const hit =
      typeof page.elementFromPoint === "function"
        ? page.elementFromPoint(event.clientX, event.clientY)
        : event.target;
    if (hit instanceof Node && current.grip.contains(hit)) {
      event.preventDefault();
      options.select(current.axis, current.from, current.document);
    }
  }

  function pointerCancel(event: PointerEvent) {
    if (drag?.pointer === event.pointerId) stop();
  }

  function keyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  }

  function pointerDown(event: PointerEvent) {
    if (drag || event.button !== 0 || !event.isPrimary || !options.canStart()) return;
    const element = event.target;
    if (!(element instanceof Element)) return;
    const grip = element.closest<HTMLButtonElement>(gripSelector);
    if (!grip || grip.disabled || grip.closest(widgetSelector) !== root) return;
    const axis = grip.dataset.tableMoveAxis;
    if (axis !== "row" && axis !== "column") return;
    const from = itemIndex(grip.dataset.tableMoveIndex, axis);
    if (from === null) return;

    // Retain the editing cell's focus and its pending text until the drop is validated.
    event.preventDefault();
    event.stopPropagation();
    drag = {
      axis,
      from,
      grip,
      document: options.document(),
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      target: null,
    };
    try {
      root.setPointerCapture?.(event.pointerId);
    } catch {
      // A synthetic pointer may not be capturable. The document handlers remain available.
    }
    page.addEventListener("pointermove", pointerMove, true);
    page.addEventListener("pointerup", pointerUp, true);
    page.addEventListener("pointercancel", pointerCancel, true);
    page.addEventListener("keydown", keyDown, true);
    window?.addEventListener("blur", stop);
  }

  root.addEventListener("pointerdown", pointerDown);
  root.addEventListener("lostpointercapture", pointerCancel);
  return {
    active: () => drag !== null,
    destroy() {
      stop();
      root.removeEventListener("pointerdown", pointerDown);
      root.removeEventListener("lostpointercapture", pointerCancel);
    },
  };
}

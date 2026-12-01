// @vitest-environment jsdom

import { Text } from "@codemirror/state";
import { afterEach, expect, it, vi } from "vitest";
import { bindTableReorder } from "@/features/editor/markdown/table-reorder";

const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
  else Reflect.deleteProperty(document, "elementFromPoint");
});

function pointer(
  target: EventTarget,
  type: string,
  { pointerId = 1, isPrimary = true, ...options }: PointerEventInit = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    ...options,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: isPrimary },
  });
  target.dispatchEvent(event);
  return event;
}

function setup() {
  const root = document.body.appendChild(document.createElement("div"));
  root.className = "cm-table-widget";
  root.innerHTML =
    '<table><tbody><tr data-table-row="1"><th><div class="cm-table-edge-controls">' +
    '<button type="button" data-table-move-axis="row" data-table-move-index="1"><span>把手</span></button>' +
    '<button type="button" class="cm-table-insert-edge">+</button></div></th><td>甲</td></tr>' +
    '<tr data-table-row="2"><th></th><td>乙</td></tr></tbody></table>';
  const grip = root.querySelector<HTMLButtonElement>("[data-table-move-axis]")!;
  const insert = root.querySelector(".cm-table-insert-edge")!;
  const nextRow = root.querySelector('tr[data-table-row="2"]')!;
  const hitTest = vi.fn<() => Element | null>(() => grip);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest });
  const initial = Text.of(["初始笔记"]);
  let doc = initial;
  const canStart = vi.fn(() => true);
  const select = vi.fn();
  const move = vi.fn();
  const reorder = bindTableReorder(root, { canStart, document: () => doc, select, move });
  dispose = reorder.destroy;
  return {
    root,
    grip,
    insert,
    nextRow,
    hitTest,
    initial,
    canStart,
    select,
    move,
    reorder,
    replaceDocument: () => {
      doc = Text.of(["外部更新后的文档"]);
    },
  };
}

it("selects the original grip on primary release even when pointer capture retargets the event", () => {
  const { root, grip, hitTest, initial, select, move, reorder } = setup();
  expect(pointer(grip, "pointerdown", { clientX: 10 }).defaultPrevented).toBe(true);
  expect(reorder.active()).toBe(true);
  pointer(root, "pointermove", { clientX: 13 });
  hitTest.mockReturnValue(grip.firstElementChild);
  expect(pointer(root, "pointerup", { clientX: 13 }).defaultPrevented).toBe(true);
  expect(hitTest).toHaveBeenCalledWith(13, 0);
  expect(select).toHaveBeenCalledExactlyOnceWith("row", 1, initial);
  expect(move).not.toHaveBeenCalled();
  expect(reorder.active()).toBe(false);
});

it("moves once after crossing the threshold, and returning to the original grip never selects", () => {
  const { root, grip, nextRow, hitTest, initial, select, move } = setup();
  pointer(grip, "pointerdown");
  hitTest.mockReturnValue(nextRow);
  expect(pointer(root, "pointermove", { clientX: 6 }).defaultPrevented).toBe(true);
  expect(root.classList.contains("cm-table-reordering")).toBe(true);
  expect(nextRow.classList.contains("cm-table-reorder-row-after")).toBe(true);
  expect(pointer(root, "pointerup", { clientX: 6 }).defaultPrevented).toBe(true);
  expect(move).toHaveBeenCalledExactlyOnceWith("row", 1, 2, initial);
  expect(nextRow.classList.contains("cm-table-reorder-row-after")).toBe(false);

  pointer(grip, "pointerdown");
  pointer(root, "pointermove", { clientX: 6 });
  hitTest.mockReturnValue(grip);
  pointer(root, "pointerup");
  expect(select).not.toHaveBeenCalled();
  expect(move).toHaveBeenCalledTimes(1);
  expect(root.classList.contains("cm-table-reordering")).toBe(false);
});

it("ignores releases on the neighboring plus, stale widgets, or gestures canceled before drop", () => {
  const { root, grip, insert, hitTest, select, move, reorder, replaceDocument } = setup();
  pointer(grip, "pointerdown");
  hitTest.mockReturnValue(insert);
  expect(pointer(root, "pointerup").defaultPrevented).toBe(false);

  hitTest.mockReturnValue(grip);
  pointer(grip, "pointerdown");
  pointer(root, "pointerup", { clientX: 5 });
  pointer(grip, "pointerdown");
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  pointer(root, "pointerup");
  pointer(grip, "pointerdown");
  replaceDocument();
  pointer(root, "pointerup");

  pointer(grip, "pointerdown");
  grip.replaceWith(grip.cloneNode(true));
  pointer(root, "pointerup");
  expect(select).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  expect(reorder.active()).toBe(false);
});

it("requires the originating primary pointer and an editable target", () => {
  const { root, grip, canStart, select, reorder } = setup();
  pointer(grip, "pointerdown", { button: 2 });
  pointer(grip, "pointerdown", { isPrimary: false });
  expect(reorder.active()).toBe(false);
  pointer(grip, "pointerdown", { pointerId: 2 });
  pointer(root, "pointerup", { pointerId: 3 });
  expect(reorder.active()).toBe(true);
  pointer(root, "pointerup", { pointerId: 2, button: 2 });
  expect(reorder.active()).toBe(false);
  pointer(grip, "pointerdown");
  canStart.mockReturnValue(false);
  pointer(root, "pointerup");
  expect(select).not.toHaveBeenCalled();
});

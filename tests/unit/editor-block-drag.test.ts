// @vitest-environment jsdom

import { BlockType, EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";

const source = "第一段。\n\n第二段。\n\n第三段。";
let adapter: EditorAdapter | undefined;
const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
  else Reflect.deleteProperty(document, "elementFromPoint");
});

function open(initial = source) {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = (adapter = createCodeMirrorAdapter({ parent, initial }));
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  const frame = new DOMRect(0, 0, 500, 200);
  vi.spyOn(view.dom, "getBoundingClientRect").mockReturnValue(frame);
  vi.spyOn(view.scrollDOM, "getBoundingClientRect").mockReturnValue(frame);
  vi.spyOn(view, "documentTop", "get").mockReturnValue(0);
  vi.spyOn(view, "coordsAtPos").mockImplementation((position) => {
    const top = 24 * (view.state.doc.lineAt(position).number - 1);
    return { left: 40, right: 40, top, bottom: top + 24 };
  });
  vi.spyOn(view, "lineBlockAt").mockImplementation((position) => {
    const { from, to, number, length } = view.state.doc.lineAt(position);
    const top = 24 * (number - 1);
    return {
      from,
      to,
      length,
      top,
      bottom: top + 24,
      height: 24,
      type: BlockType.Text,
      widget: null,
      widgetLineBreaks: 0,
    };
  });
  vi.spyOn(view, "posAtCoords").mockImplementation(({ y }) => {
    const number = Math.min(view.state.doc.lines, Math.max(1, Math.floor(y / 24) + 1));
    return view.state.doc.line(number).from;
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => view.contentDOM,
  });
  const grip = view.dom.querySelector<HTMLButtonElement>(".qn-block-drag-grip")!;
  const edge = view.dom.querySelector<HTMLElement>(".qn-block-drag-edge")!;
  const pointer = (element: EventTarget, type: string, y: number, buttons = 0, x = 18) => {
    const event = new PointerEvent(type, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons,
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    });
    element.dispatchEvent(event);
    return event;
  };
  return { editor, view, grip, edge, pointer };
}

it("块拖动超过阈值才出现插入线，松开移动后一次撤销", async () => {
  const { editor, view, grip, edge, pointer } = open();
  const hover = pointer(view.contentDOM, "pointermove", 12, 0, 55);
  expect(hover.defaultPrevented).toBe(false);
  await vi.waitFor(() => expect(grip.hidden).toBe(false));
  expect(grip.dataset.blockFrom).toBe("0");

  expect(pointer(grip, "pointerdown", 12, 1).defaultPrevented).toBe(true);
  pointer(document, "pointermove", 14, 1);
  pointer(document, "pointerup", 14);
  expect(editor.getValue()).toBe(source);
  expect(edge.hidden).toBe(true);

  editor.focus();
  await vi.waitFor(() => expect(grip.hidden).toBe(false));
  pointer(grip, "pointerdown", 12, 1);
  pointer(document, "pointermove", 115, 1);
  await vi.waitFor(() => expect(edge.hidden).toBe(false));
  expect(edge.dataset.placement).toBe("after");
  expect(editor.getValue()).toBe(source);
  pointer(document, "pointerup", 115);
  expect(editor.getValue()).toBe("第二段。\n\n第三段。\n\n第一段。");
  expect(edge.hidden).toBe(true);
  editor.undo();
  expect(editor.getValue()).toBe(source);
});

it("块拖动响应 Esc 和文档变化，旧落点不触发移动", async () => {
  const { editor, view, grip, edge, pointer } = open();
  editor.focus();
  await vi.waitFor(() => expect(grip.hidden).toBe(false));
  const begin = async () => {
    pointer(grip, "pointerdown", 12, 1);
    pointer(document, "pointermove", 115, 1);
    await vi.waitFor(() => expect(edge.hidden).toBe(false));
  };
  await begin();
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(edge.hidden).toBe(true);
  pointer(document, "pointerup", 115);
  expect(editor.getValue()).toBe(source);

  await begin();
  editor.setValue(source + "\n\n较新的编辑。");
  expect(edge.hidden).toBe(true);
  pointer(document, "pointerup", 115);
  expect(editor.getValue()).toBe(source + "\n\n较新的编辑。");
});

it("长文输入立即隐藏旧拖动位置，移动指针或停顿后只使用当前版本", async () => {
  const body = source + "\n\n" + "普通段落。\n\n".repeat(9600);
  const { view, grip, pointer, editor } = open(body);
  editor.focus();
  pointer(view.contentDOM, "pointermove", 12, 0, 55);
  await vi.waitFor(() => expect(grip.hidden).toBe(false));
  view.dispatch({ changes: { from: 0, insert: "新" }, selection: { anchor: 1 } });
  expect(grip.hidden).toBe(true);
  pointer(view.contentDOM, "pointermove", 60, 0, 55);
  await vi.waitFor(() => expect(grip.hidden).toBe(false));
  expect(Number(grip.dataset.blockFrom)).toBe(view.state.doc.line(3).from);
  view.dispatch({ changes: { from: 0, insert: "再" }, selection: { anchor: 2 } });
  expect(grip.hidden).toBe(true);
  await vi.waitFor(() => expect(grip.hidden).toBe(false), { timeout: 2200 });
  expect(grip.dataset.blockFrom).toBe("0");
  expect(editor.getValue()).toBe("再新" + body);
});

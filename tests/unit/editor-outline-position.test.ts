// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";

const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
let adapter: EditorAdapter | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  if (!originalRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterEach(() => {
  adapter?.destroy();
  adapter = null;
  host?.remove();
  host = null;
});

afterAll(() => {
  if (!originalRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

function create(
  trackOutline: boolean,
  initial = Array.from({ length: 45 }, (_, index) => `# Section ${index + 1}`).join("\n"),
  mode: "source" | "inline" = "source",
) {
  host = document.body.appendChild(document.createElement("div"));
  const report = vi.fn<(position: number) => void>();
  adapter = createCodeMirrorAdapter({
    parent: host,
    initial,
    mode,
    trackOutline,
    onOutlinePosition: report,
  });
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  return { editor: adapter, view, report, initial };
}

it("reports the current selection during editing and restores a fresh sample after reload", async () => {
  const { editor, view, report, initial } = create(true);
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(0));

  const sectionPosition = initial.indexOf("# Section 2");
  editor.setSelection(sectionPosition, sectionPosition + 1);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(sectionPosition + 1));
  expect(view.state.selection.main.head).toBe(sectionPosition + 1);
  expect(editor.getValue()).toBe(initial);

  editor.setSelection(0);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(0));
  report.mockClear();
  editor.setValue("# Reloaded\n\nText");
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(0));
  expect(editor.getValue()).toBe("# Reloaded\n\nText");
});

it("opens tracking at the existing scrolled viewport and stops emitting when hidden", async () => {
  const { editor, view, report, initial } = create(false);
  const scroll = view.scrollDOM;
  const docTop = vi.spyOn(view, "documentTop", "get").mockReturnValue(-180);
  const measured = vi.spyOn(view, "lineBlockAtHeight");
  const expected = view.lineBlockAtHeight(180).from;
  expect(expected).toBeGreaterThan(0);
  expect(report).not.toHaveBeenCalled();
  editor.setOutlineTracking(true);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(expected));
  expect(measured).toHaveBeenCalledWith(180);

  docTop.mockReturnValue(-290);
  const next = view.lineBlockAtHeight(290).from;
  expect(next).toBeGreaterThan(expected);
  scroll.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(next));
  expect(view.state.selection.main.head).toBe(0);
  expect(editor.getValue()).toBe(initial);

  editor.setOutlineTracking(false);
  report.mockClear();
  scroll.dispatchEvent(new Event("scroll"));
  editor.setSelection(2);
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(report).not.toHaveBeenCalled();
});

it("follows an upward wheel scroll with a visible caret, and returns to caret for Ctrl+J and jumps", async () => {
  const { editor, view, report, initial } = create(true);
  const scroll = view.scrollDOM;
  Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 240 });
  const caret = initial.indexOf("# Section 12") + 3;
  editor.setSelection(caret);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(caret));

  const caretLine = view.lineBlockAt(caret);
  const viewportTop = caretLine.top - 70;
  expect(caretLine.bottom).toBeGreaterThan(viewportTop);
  expect(caretLine.top).toBeLessThan(viewportTop + scroll.clientHeight);
  vi.spyOn(view, "documentTop", "get").mockReturnValue(-viewportTop);
  const earlier = view.lineBlockAtHeight(viewportTop).from;
  expect(earlier).toBeLessThan(caretLine.from);
  scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -70, bubbles: true }));
  scroll.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(earlier));
  expect(view.state.selection.main.head).toBe(caret);

  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }),
  );
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(caret));
  expect(view.state.selection.main.head).toBe(caret);

  const newCaret = initial.indexOf("# Section 13");
  editor.setSelection(newCaret);
  scroll.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(newCaret));
  expect(editor.getValue()).toBe(initial);
});

it("reports the current table section when focus moves to a native cell input", async () => {
  const source = "# Section 1\n\n# Section 2\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
  const { view, report } = create(true, source, "inline");
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(0));
  const cell = await vi.waitFor(() => {
    const candidate = view.dom.querySelector<HTMLTextAreaElement>("textarea.cm-table-cell");
    expect(candidate).not.toBeNull();
    return candidate!;
  });
  cell.focus();
  expect(view.state.selection.main.head).toBe(0);
  const table = source.indexOf("| A | B |");
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(table));
  expect(view.state.doc.toString()).toBe(source);
});

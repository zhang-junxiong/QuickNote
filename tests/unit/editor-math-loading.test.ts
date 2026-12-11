// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
const runtime = vi.hoisted(() => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release, loads: 0 };
});
vi.mock("@/features/editor/markdown/math-runtime", async (original) => {
  runtime.loads += 1;
  await runtime.gate;
  return original();
});
const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
beforeAll(() => {
  if (!rects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
});
afterAll(() => {
  if (!rects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});
let adapter: EditorAdapter | undefined;
const additional: EditorAdapter[] = [];
afterEach(() => {
  adapter?.destroy();
  additional.splice(0).forEach((item) => item.destroy());
  document.body.replaceChildren();
});

it("does not load formulas for plain text, coalesces first use and ignores detached old previews", async () => {
  const parent = document.body.appendChild(document.createElement("div"));
  adapter = createCodeMirrorAdapter({ parent, initial: "普通合成笔记" });
  await Promise.resolve();
  expect(runtime.loads).toBe(0);
  const source = "正文 $x^2$ 和 $y^2$\n\n| 公式 |\n| --- |\n| $z^2$ |";
  adapter.setValue(source);
  await vi.waitFor(() => expect(runtime.loads).toBe(1));
  expect(adapter.getValue()).toBe(source);
  expect(parent.querySelectorAll("math")).toHaveLength(0);
  const otherParent = document.body.appendChild(document.createElement("div"));
  const other = createCodeMirrorAdapter({ parent: otherParent, initial: source });
  additional.push(other);
  other.setValue(source + "\n\n追加无关正文");
  other.setSelection(0);
  const removedParent = document.body.appendChild(document.createElement("div"));
  const removed = createCodeMirrorAdapter({ parent: removedParent, initial: source });
  removed.destroy();
  removedParent.remove();
  adapter.setValue("切换后的新笔记");
  runtime.release();
  const { loadMathRenderer } = await import("@/features/editor/markdown/math-render");
  expect(await loadMathRenderer()).toBe(true);
  await Promise.resolve();
  await vi.waitFor(() =>
    expect(otherParent.querySelectorAll(".cm-table-cell-preview math")).toHaveLength(1),
  );
  expect(other.getValue()).toBe(source + "\n\n追加无关正文");
  expect(removedParent.querySelectorAll("math")).toHaveLength(0);
  expect(adapter.getValue()).toBe("切换后的新笔记");
  expect(parent.querySelectorAll("math")).toHaveLength(0);
  adapter.setValue(source);
  adapter.setSelection(0);
  await vi.waitFor(() => {
    expect(parent.querySelectorAll(".qn-inline-formula math")).toHaveLength(2);
    expect(parent.querySelectorAll(".cm-table-cell-preview math")).toHaveLength(1);
  });
  expect(runtime.loads).toBe(1);
  const { tableClipboardPayload } = await import("@/features/editor/markdown/table-clipboard");
  const { clipboardHtmlToMarkdown } = await import("@/features/editor/markdown/rich-clipboard");
  const payload = tableClipboardPayload([["公式"], ["$z^2$"]], true, {});
  expect(payload.html).toContain("<math");
  expect(clipboardHtmlToMarkdown(payload.html, document)).toContain("$z^2$");
  adapter.setRenderMode("source");
  expect(adapter.getValue()).toBe(source);
  expect(parent.querySelectorAll("math")).toHaveLength(0);
});

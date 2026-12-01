// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter } from "@/features/editor/editor-adapter";
import { codeFenceLanguage } from "@/features/editor/markdown/code-fence-languages";

const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const originalBoundingRect = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getBoundingClientRect",
);
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let cleanup: (() => void) | undefined;

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  if (!originalBoundingRect)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!originalBoundingRect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

function open(initial: string, readOnly = false) {
  const parent = document.body.appendChild(document.createElement("div"));
  const adapter = createCodeMirrorAdapter({ parent, initial, readOnly });
  cleanup = () => {
    adapter.destroy();
    parent.remove();
  };
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!)!;
  const bodyStart = initial.indexOf("\n") + 1;
  adapter.setSelection(bodyStart, bodyStart);
  const button = (name: "lang" | "copy") => {
    const found = parent.querySelector<HTMLButtonElement>(`.cm-code-${name}`);
    if (!found) throw new Error(`Missing code header button: ${name}`);
    return found;
  };
  return { adapter, button, view };
}

function stubClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

function picker() {
  const input = document.querySelector<HTMLInputElement>(
    '.qn-code-language-picker input[role="combobox"]',
  );
  if (!input) throw new Error("Missing code language picker");
  return input;
}

function filter(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

function key(input: HTMLInputElement, key: string, extra: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, ...extra, bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  return event.defaultPrevented;
}

function choice(label: string) {
  const selected = [
    ...document.querySelectorAll<HTMLElement>('.qn-code-language-picker [role="option"]'),
  ].find((option) => option.textContent === label);
  if (!selected) throw new Error(`Missing language choice: ${label}`);
  return selected;
}

it("shows registered choices, filters aliases and replaces only the language in one undo", () => {
  const source = "  ~~~~  python\t title=example  \n  print('hello')\n  ~~~~";
  const { adapter, button, view } = open(source);
  const selection = adapter.getSelection();
  expect(button("lang").textContent).toBe("python");
  button("lang").click();
  const input = picker();
  expect(input.getAttribute("aria-label")).toBe("代码块语言");
  expect(document.activeElement).toBe(input);
  expect(choice("Python").getAttribute("aria-selected")).toBe("true");
  expect(choice("无语言")).toBeTruthy();
  expect(adapter.getSelection()).toEqual(selection);
  expect(adapter.getValue()).toBe(source);
  filter(input, "js");
  expect(choice("JavaScript").getAttribute("aria-selected")).toBe("true");
  expect(key(input, "Enter")).toBe(true);
  expect(document.querySelector(".qn-code-language-picker")).toBeNull();
  expect(adapter.getValue()).toBe(source.replace("python", "js"));
  expect(document.activeElement).toBe(view.contentDOM);
  expect(undo(view)).toBe(true);
  expect(adapter.getValue()).toBe(source);
  expect(redo(view)).toBe(true);
  expect(adapter.getValue()).toBe(source.replace("python", "js"));
});

it("uses Python for the py alias and keeps explicit plain text out of fuzzy matching", () => {
  const source = "~~~js title=demo\nprint('hello')\n~~~";
  const { adapter, button } = open(source);
  button("lang").click();
  const input = picker();
  filter(input, "py");
  expect(choice("Python").getAttribute("aria-selected")).toBe("true");
  expect(key(input, "Enter")).toBe(true);
  expect(adapter.getValue()).toBe(source.replace("~~~js", "~~~py"));
  expect(codeFenceLanguage("PY", true)?.name).toBe("Python");
  expect(codeFenceLanguage("text", true)).toBeNull();
  expect(codeFenceLanguage("plaintext", true)).toBeNull();
  expect(codeFenceLanguage("tex", true)?.name).toBe("LaTeX");
});

it("adds a custom language after existing padding and clears it without touching content", () => {
  const source = "`".repeat(4) + "  \nplain\n" + "`".repeat(4);
  const { adapter, button, view } = open(source);
  expect(button("lang").textContent).toBe("纯文本");
  button("lang").click();
  const entry = picker();
  filter(entry, "my-company-v2");
  expect(choice("自定义标记 my-company-v2").getAttribute("aria-selected")).toBe("true");
  key(entry, "Enter");
  expect(adapter.getValue()).toBe(source.replace("  \n", "  my-company-v2\n"));
  button("lang").click();
  choice("无语言").click();
  expect(adapter.getValue()).toBe(source);
  expect(document.activeElement).toBe(view.contentDOM);
});

it("clears highlighting without promoting the preserved suffix to a language", () => {
  const source = "~~~ bash\truby title=exercise\n echo\n~~~";
  const { adapter, button, view } = open(source);
  button("lang").click();
  const input = picker();
  filter(input, "");
  expect(key(input, "Enter")).toBe(true);
  expect(adapter.getValue()).toBe(source.replace("bash", "text"));
  expect(button("lang").textContent).toBe("纯文本");
  expect(undo(view)).toBe(true);
  expect(adapter.getValue()).toBe(source);
});

it("supports Escape, arrows and mouse choice without editing during native IME composition", () => {
  const source = "~~~ bash\necho\n~~~";
  const { adapter, button, view } = open(source);
  const initial = adapter.getSelection();
  button("lang").focus();
  button("lang").click();
  const input = picker();
  filter(input, "py");
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect(key(input, "Enter", { isComposing: true })).toBe(false);
  choice("Python").click();
  expect(adapter.getValue()).toBe(source);
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(key(input, "ArrowDown")).toBe(true);
  expect(picker().getAttribute("aria-activedescendant")).toBeTruthy();
  expect(key(input, "Escape")).toBe(true);
  expect(document.activeElement).toBe(button("lang"));
  expect(adapter.getSelection()).toEqual(initial);
  expect(undo(view)).toBe(false);

  button("lang").click();
  filter(picker(), "python");
  choice("Python").click();
  expect(adapter.getValue()).toBe(source.replace("bash", "python"));
});

it("ignores stale source or selection and removes the picker on a read-only lock", () => {
  const source = "~~~ bash\necho\n~~~";
  const { adapter, button, view } = open(source);
  button("lang").click();
  const input = picker();
  filter(input, "python");
  view.dispatch({ changes: { from: source.indexOf("echo"), insert: "new " } });
  key(input, "Enter");
  expect(adapter.getValue()).toBe(source.replace("echo", "new echo"));

  button("lang").click();
  const selection = picker();
  filter(selection, "python");
  view.dispatch({ selection: { anchor: adapter.getValue().indexOf("echo") } });
  key(selection, "Enter");
  expect(adapter.getValue()).toBe(source.replace("echo", "new echo"));

  button("lang").click();
  const locking = picker();
  adapter.setReadOnly(true);
  expect(document.querySelector(".qn-code-language-picker")).toBeNull();
  key(locking, "Enter");
  expect(adapter.getValue()).toBe(source.replace("echo", "new echo"));
});

it("allows read-only code copying with accessible success and denied-permission feedback", async () => {
  const source = "~~~ js\n  <tag>&\nlast\n~~~";
  const { adapter, button, view } = open(source, true);
  const writeText = vi
    .fn<(value: string) => Promise<void>>()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  stubClipboard(writeText);
  expect(button("lang").disabled).toBe(true);
  const copy = button("copy");
  copy.click();
  await vi.waitFor(() => expect(copy.textContent).toBe("已复制"));
  expect(writeText).toHaveBeenCalledWith("  <tag>&\nlast");
  expect(view.dom.textContent).toContain("代码已复制");

  copy.click();
  await vi.waitFor(() => expect(copy.textContent).toBe("复制失败"));
  expect(view.dom.textContent).toContain("无法复制代码，请检查剪贴板权限");
  adapter.setReadOnly(false);
  expect(button("lang").disabled).toBe(false);
  expect(adapter.getValue()).toBe(source);
});

it("copies the current code contents even when editing reuses the same header", async () => {
  const { button, view } = open("~~~ bash\nold command\n~~~");
  const copy = button("copy");
  const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
  stubClipboard(writeText);
  view.dispatch({ changes: { from: 9, to: 12, insert: "new" } });
  expect(button("copy")).toBe(copy);
  copy.click();
  await vi.waitFor(() => expect(copy.textContent).toBe("已复制"));
  expect(writeText).toHaveBeenCalledWith("new command");
});

it("keeps the current selection during IME and ignores detached widget events", () => {
  const { adapter, button, view } = open("~~~ js\nconst a = 1\n~~~");
  const selection = adapter.getSelection();
  const language = button("lang");
  const copy = button("copy");
  const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
  stubClipboard(writeText);
  const composer = vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
  language.click();
  expect(adapter.getSelection()).toEqual(selection);
  expect(view.dom.textContent).toContain("请完成当前输入后再编辑代码块语言");
  composer.mockRestore();

  adapter.setValue("新的笔记正文");
  expect(language.isConnected).toBe(false);
  language.click();
  copy.click();
  expect(writeText).not.toHaveBeenCalled();
  expect(adapter.getValue()).toBe("新的笔记正文");
});

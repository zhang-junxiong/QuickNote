// @vitest-environment jsdom

import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import {
  captureEditorFormatShortcut,
  editorFormatShortcutOverrides,
  formatShortcutEntries,
  getEditorFormatShortcut,
  matchEditorFormatShortcut,
  normalizeEditorFormatShortcuts,
  validateEditorFormatShortcuts,
} from "@/features/editor/format-shortcuts";

function key(key: string, options: KeyboardEventInit = {}) {
  return new KeyboardEvent("keydown", { key, cancelable: true, ...options });
}

it("retains the existing eight defaults, including shifted punctuation and number keys", () => {
  expect(
    formatShortcutEntries.map(({ action, defaultShortcut }) => [action, defaultShortcut]),
  ).toEqual([
    ["bold", "Ctrl+B"],
    ["italic", "Ctrl+I"],
    ["underline", "Ctrl+U"],
    ["strike", "Alt+Shift+5"],
    ["code", "Ctrl+Shift+`"],
    ["clearFormat", "Ctrl+\\"],
    ["link", "Ctrl+K"],
    ["table", "Ctrl+T"],
  ]);
  expect(matchEditorFormatShortcut(key("B", { ctrlKey: true }))).toBe("bold");
  expect(
    matchEditorFormatShortcut(
      key("~", {
        code: "Backquote",
        ctrlKey: true,
        shiftKey: true,
      }),
    ),
  ).toBe("code");
  expect(
    matchEditorFormatShortcut(
      key("(", {
        code: "Digit5",
        shiftKey: true,
        altKey: true,
      }),
    ),
  ).toBe("strike");
  expect(matchEditorFormatShortcut(key("%", { shiftKey: true, altKey: true }))).toBe("strike");
  expect(matchEditorFormatShortcut(key("\\", { ctrlKey: true }))).toBe("clearFormat");
});

it("uses the effective shortcut in a live facet and does not match its replaced default", () => {
  const state = EditorState.create({
    extensions: editorFormatShortcutOverrides.of({ bold: "Ctrl+Alt+J", table: "Ctrl+Shift+Y" }),
  });
  const shortcuts = state.facet(editorFormatShortcutOverrides);
  expect(getEditorFormatShortcut("bold", shortcuts)).toBe("Ctrl+Alt+J");
  expect(getEditorFormatShortcut("italic", shortcuts)).toBe("Ctrl+I");
  expect(matchEditorFormatShortcut(key("b", { ctrlKey: true }), shortcuts)).toBeNull();
  const custom = key("j", { ctrlKey: true, altKey: true });
  expect(matchEditorFormatShortcut(custom, shortcuts)).toBe("bold");
  custom.preventDefault();
  expect(matchEditorFormatShortcut(custom, shortcuts)).toBeNull();
});

it("records locale-aware keys and prevents IME, AltGraph, repeated recording and Windows keys", () => {
  expect(
    captureEditorFormatShortcut(
      key("a", {
        code: "KeyQ",
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
      }),
    ),
  ).toBe("Ctrl+Alt+Shift+A");
  expect(captureEditorFormatShortcut(key("F7", { ctrlKey: true, shiftKey: true }))).toBe(
    "Ctrl+Shift+F7",
  );
  expect(
    captureEditorFormatShortcut(
      key("+", {
        code: "Equal",
        ctrlKey: true,
        shiftKey: true,
      }),
    ),
  ).toBe("Ctrl+Shift+=");
  expect(
    captureEditorFormatShortcut(
      key("+", {
        code: "NumpadAdd",
        ctrlKey: true,
        shiftKey: true,
      }),
    ),
  ).toBeNull();
  expect(captureEditorFormatShortcut(key("p", { ctrlKey: true, isComposing: true }))).toBeNull();
  expect(captureEditorFormatShortcut(key("b", { ctrlKey: true, keyCode: 229 }))).toBeNull();
  expect(
    captureEditorFormatShortcut(key("Dead", { code: "Backquote", altKey: true, shiftKey: true })),
  ).toBeNull();
  expect(captureEditorFormatShortcut(key("b", { metaKey: true }))).toBeNull();
  expect(captureEditorFormatShortcut(key("b", { altKey: true }))).toBeNull();
  const altGraph = key("J", { ctrlKey: true, altKey: true });
  Object.defineProperty(altGraph, "getModifierState", {
    value: (modifier: string) => modifier === "AltGraph",
  });
  expect(captureEditorFormatShortcut(altGraph)).toBeNull();
  expect(matchEditorFormatShortcut(altGraph, { bold: "Ctrl+Alt+J" })).toBeNull();
  const held = key("b", { ctrlKey: true, repeat: true });
  expect(captureEditorFormatShortcut(held)).toBeNull();
  expect(matchEditorFormatShortcut(held)).toBe("bold");
});

it("rejects app, editor, system and configured quick-capture conflicts", () => {
  for (const used of [
    "Ctrl+Shift+E", // repeat export
    "Alt+Shift+P", // print preview
    "Ctrl+Shift+T", // reopen tab
    "Ctrl+Shift+[", // ordered list
    "Ctrl+Alt+P", // select content block
    "Ctrl+Shift+Alt+E", // delete style scope
    "Ctrl+Shift+Alt+L", // delete sentence or line
    "Ctrl+Shift+Alt+P", // delete content block
    "Ctrl+Alt+\\", // reference reading
    "Ctrl+V", // paste
    "Alt+Shift+F4", // close window
    "Ctrl+Shift+F10", // context menu
  ]) {
    expect(validateEditorFormatShortcuts({ bold: used })).toContain("已由");
  }
  expect(
    validateEditorFormatShortcuts({ bold: "Ctrl+Alt+J" }, "Option+CommandOrCtrl+KeyJ"),
  ).toContain("全局快记");
  expect(validateEditorFormatShortcuts({}, "Control+KeyB")).toContain("全局快记");
  expect(validateEditorFormatShortcuts({ link: "Ctrl+Alt+J" }, "Ctrl+Shift+J")).toBeNull();
});

it("detects duplicate and invalid bindings without blocking a whole-map swap", () => {
  expect(validateEditorFormatShortcuts({ bold: "Ctrl+I" })).toContain("都使用 Ctrl+I");
  expect(
    validateEditorFormatShortcuts({
      bold: "alt+ctrl+j",
      italic: "Ctrl+Alt+J",
    }),
  ).toContain("都使用 Ctrl+Alt+J");
  expect(validateEditorFormatShortcuts({ bold: "Ctrl+I", italic: "Ctrl+B" })).toBeNull();
  expect(validateEditorFormatShortcuts({ link: "Ctrl+Alt+F6" })).toBeNull();
  for (const value of ["Ctrl+Ctrl+B", "Shift+K", "Ctrl+", "Win+B", "", 8]) {
    expect(validateEditorFormatShortcuts({ bold: value })).toContain("需要使用");
  }
  expect(validateEditorFormatShortcuts({ unknown: "Ctrl+Alt+J" })).toContain("未知命令");
  expect(validateEditorFormatShortcuts([])).toContain("无法识别");
});

it("normalizes only valid sparse settings and clears cascaded collisions", () => {
  expect(normalizeEditorFormatShortcuts(null)).toEqual({});
  expect(normalizeEditorFormatShortcuts(Object.create({ bold: "Ctrl+Alt+J" }))).toEqual({});
  expect(
    normalizeEditorFormatShortcuts(
      {
        unknown: "Ctrl+Alt+Z",
        bold: "Ctrl+I",
        italic: "Ctrl+Shift+E",
        underline: "Ctrl+Alt+Y",
        strike: "Alt+Shift+5",
        code: false,
        clearFormat: "ctrl+alt+y",
        link: " Ctrl + Alt + F6 ",
        table: "Control+KeyJ",
      },
      "Ctrl+Alt+F6",
    ),
  ).toEqual({});
  expect(
    normalizeEditorFormatShortcuts({
      bold: "control+i",
      italic: "CTRL+b",
      strike: "alt+shift+5",
      table: "control+alt+F6",
    }),
  ).toEqual({ bold: "Ctrl+I", italic: "Ctrl+B", table: "Ctrl+Alt+F6" });
});

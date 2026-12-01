import { Facet } from "@codemirror/state";
import { documentPrintShortcut } from "@/features/export/print-shortcut";
import { structuralShortcutLabels } from "./markdown/structural-shortcuts";
import { referenceSplitShortcut } from "./reference-split-shortcut";

export const formatShortcutEntries = [
  { action: "bold", label: "加粗", defaultShortcut: "Ctrl+B" },
  { action: "italic", label: "斜体", defaultShortcut: "Ctrl+I" },
  { action: "underline", label: "下划线", defaultShortcut: "Ctrl+U" },
  { action: "strike", label: "删除线", defaultShortcut: "Alt+Shift+5" },
  { action: "code", label: "行内代码", defaultShortcut: "Ctrl+Shift+`" },
  { action: "clearFormat", label: "清除格式", defaultShortcut: "Ctrl+\\" },
  { action: "link", label: "插入或编辑链接", defaultShortcut: "Ctrl+K" },
  { action: "table", label: "插入或调整表格", defaultShortcut: "Ctrl+T" },
] as const;

type FormatShortcutEntry = (typeof formatShortcutEntries)[number];
export type EditorFormatShortcutAction = FormatShortcutEntry["action"];
export type EditorFormatShortcuts = Partial<Record<EditorFormatShortcutAction, string>>;

export const editorFormatShortcutOverrides = Facet.define<
  EditorFormatShortcuts,
  EditorFormatShortcuts
>({ combine: (values) => values[0] ?? {} });

const entryByAction = new Map(formatShortcutEntries.map((entry) => [entry.action, entry]));
const modifierOrder = ["Ctrl", "Alt", "Shift"] as const;
type Modifier = (typeof modifierOrder)[number];

const modifierNames: ReadonlyMap<string, Modifier> = new Map([
  ["ctrl", "Ctrl"],
  ["control", "Ctrl"],
  ["cmdorctrl", "Ctrl"],
  ["cmdorcontrol", "Ctrl"],
  ["commandorctrl", "Ctrl"],
  ["commandorcontrol", "Ctrl"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["shift", "Shift"],
]);

const punctuationByCode = new Map([
  ["BACKQUOTE", "`"],
  ["BACKSLASH", "\\"],
  ["BRACKETLEFT", "["],
  ["BRACKETRIGHT", "]"],
  ["SEMICOLON", ";"],
  ["QUOTE", "'"],
  ["COMMA", ","],
  ["PERIOD", "."],
  ["SLASH", "/"],
  ["MINUS", "-"],
  ["EQUAL", "="],
]);
const punctuation = new Set(punctuationByCode.values());
const shiftedKeys = new Map(
  [...')!@#$%^&*(~|{}:"<>?_+'].map((symbol, index) => [
    symbol,
    [..."0123456789`\\[];',./-="][index]!,
  ]),
);

const reserved = new Set([
  ...[
    "A",
    "C",
    "D",
    "F",
    "G",
    "H",
    "J",
    "L",
    "M",
    "N",
    "O",
    "P",
    "R",
    "S",
    "V",
    "W",
    "X",
    "Y",
    "Z",
    "[",
    "]",
    "=",
    "-",
    "/",
    ",",
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
  ].map((key) => `Ctrl+${key}`),
  ...[
    "C",
    "D",
    "E",
    "F",
    "G",
    "I",
    "K",
    "L",
    "M",
    "P",
    "Q",
    "R",
    "S",
    "T",
    "V",
    "W",
    "X",
    "Z",
    "[",
    "]",
    "\\",
    "=",
    "-",
    "0",
    "1",
    "2",
    "3",
  ].map((key) => `Ctrl+Shift+${key}`),
  "Ctrl+Alt+G",
  ...Object.values(structuralShortcutLabels),
  referenceSplitShortcut,
  "Alt+Shift+A",
  documentPrintShortcut,
]);

function normalizedKey(value: string): string | null {
  if (!/^[!-~]+$/.test(value)) return null;
  const key = value.toUpperCase();
  if (/^[A-Z0-9]$|^F(?:[1-9]|1[0-2])$/.test(key) || punctuation.has(key)) return key;
  if (/^KEY[A-Z]$/.test(key) || /^DIGIT[0-9]$/.test(key)) return key.at(-1)!;
  return punctuationByCode.get(key) ?? null;
}

function parseShortcut(value: string): string | null {
  const parts = value.trim().split("+");
  const key = normalizedKey(parts.pop()?.trim() ?? "");
  if (!key) return null;
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    const modifier = modifierNames.get(part.trim().toLowerCase());
    if (!modifier || modifiers.has(modifier)) return null;
    modifiers.add(modifier);
  }
  if (!modifiers.has("Ctrl") && !(modifiers.has("Alt") && modifiers.has("Shift"))) return null;
  return [...modifierOrder.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

function isReserved(shortcut: string): boolean {
  return (
    reserved.has(shortcut) ||
    (shortcut.endsWith("+F4") && shortcut.split("+").includes("Alt")) ||
    shortcut.endsWith("Shift+F10")
  );
}

function shortcutsObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function getEditorFormatShortcut(
  action: EditorFormatShortcutAction,
  overrides: EditorFormatShortcuts = {},
): string {
  return overrides[action] ?? entryByAction.get(action)!.defaultShortcut;
}

function shortcutForEvent(event: KeyboardEvent): string | null {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.getModifierState("AltGraph") ||
    !event.key ||
    ["Dead", "Process", "Unidentified"].includes(event.key) ||
    (!event.ctrlKey && !(event.altKey && event.shiftKey))
  )
    return null;

  // Use the typed letter for localized layouts. Shifted symbols use their
  // unshifted key code where the usual Ctrl+Shift/Alt+Shift defaults need it.
  const key =
    normalizedKey(event.key) ??
    (event.shiftKey && !event.code.startsWith("Numpad")
      ? (punctuationByCode.get(event.code.toUpperCase()) ??
        (/^Digit[0-9]$/.test(event.code) ? event.code.at(-1)! : shiftedKeys.get(event.key)))
      : null);
  if (!key) return null;
  return [
    ...(event.ctrlKey ? ["Ctrl"] : []),
    ...(event.altKey ? ["Alt"] : []),
    ...(event.shiftKey ? ["Shift"] : []),
    key,
  ].join("+");
}

export function captureEditorFormatShortcut(event: KeyboardEvent): string | null {
  return event.repeat ? null : shortcutForEvent(event);
}

export function matchEditorFormatShortcut(
  event: KeyboardEvent,
  overrides: EditorFormatShortcuts = {},
): EditorFormatShortcutAction | null {
  if (event.defaultPrevented) return null;
  const pressed = shortcutForEvent(event);
  return pressed
    ? (formatShortcutEntries.find(
        ({ action }) => getEditorFormatShortcut(action, overrides) === pressed,
      )?.action ?? null)
    : null;
}

export function validateEditorFormatShortcuts(
  overrides: unknown,
  globalShortcut?: string | null,
): string | null {
  const source = shortcutsObject(overrides);
  if (!source) return "无法识别快捷键设置。";
  const parsed: EditorFormatShortcuts = {};
  for (const [action, value] of Object.entries(source)) {
    const entry = entryByAction.get(action as EditorFormatShortcutAction);
    if (!entry) return "快捷键设置包含未知命令。";
    const shortcut = typeof value === "string" && parseShortcut(value);
    if (!shortcut) return `「${entry.label}」需要使用 Ctrl 或 Alt+Shift 加一个可用按键。`;
    if (isReserved(shortcut)) return `${shortcut} 已由编辑器、应用或系统使用。`;
    parsed[entry.action] = shortcut;
  }
  const quickCapture = globalShortcut ? parseShortcut(globalShortcut) : null;
  const assigned = new Map<string, string>();
  for (const { action, label } of formatShortcutEntries) {
    const shortcut = getEditorFormatShortcut(action, parsed);
    if (shortcut === quickCapture) return `${shortcut} 与全局快记快捷键冲突。`;
    const other = assigned.get(shortcut);
    if (other) return `「${label}」与「${other}」都使用 ${shortcut}。`;
    assigned.set(shortcut, label);
  }
  return null;
}

/** Ignore stale or invalid settings while keeping valid independent overrides. */
export function normalizeEditorFormatShortcuts(
  overrides: unknown,
  globalShortcut?: string | null,
): EditorFormatShortcuts {
  const source = shortcutsObject(overrides);
  const quickCapture = globalShortcut ? parseShortcut(globalShortcut) : null;
  const result: EditorFormatShortcuts = {};
  for (const { action, defaultShortcut } of formatShortcutEntries) {
    const value = source && Object.hasOwn(source, action) ? source[action] : undefined;
    const shortcut = typeof value === "string" && parseShortcut(value);
    if (
      shortcut &&
      shortcut !== defaultShortcut &&
      shortcut !== quickCapture &&
      !isReserved(shortcut)
    )
      result[action] = shortcut;
  }
  // Falling back to a default can uncover a second collision. Repeat until
  // every retained override is safe in the effective map, regardless of order.
  let changed: boolean;
  do {
    const counts = new Map<string, number>();
    for (const { action } of formatShortcutEntries) {
      const shortcut = getEditorFormatShortcut(action, result);
      counts.set(shortcut, (counts.get(shortcut) ?? 0) + 1);
    }
    changed = false;
    for (const { action } of formatShortcutEntries) {
      const shortcut = result[action];
      if (shortcut && (counts.get(shortcut) ?? 0) > 1) {
        delete result[action];
        changed = true;
      }
    }
  } while (changed);
  return result;
}

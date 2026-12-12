import type { TabEditorView } from "@/stores/note-session";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type ResumeMode = "off" | "last" | "tabs";
export interface ResumeTab {
  path: string;
  head: number;
  top: number;
  active: boolean;
  pinned: boolean;
  mode: "inline" | "source" | "reading";
}
const prefix = "quicknote.session.v1.";
const maxTabs = 48;
const coordinate = (n: number) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
const modeKey = (id: string) => prefix + id + ".mode";

export function readResumeMode(id: string): ResumeMode {
  try {
    const value = localStorage.getItem(modeKey(id));
    if (value === "last" || value === "tabs") return value;
  } catch {
    /* disabled */
  }
  return "off";
}

export function chooseResumeMode(id: string, mode: ResumeMode) {
  if (!id) return false;
  try {
    localStorage.setItem(modeKey(id), mode);
    if (mode !== "tabs") localStorage.removeItem(prefix + id);
    return true;
  } catch {
    return false;
  }
}

function validPath(path: string) {
  return (
    typeof path === "string" &&
    path.length < 4096 &&
    /\.(md|markdown)$/i.test(path) &&
    !/[\\:\p{Cc}]/u.test(path) &&
    path.split("/").every((p) => p && !p.startsWith("."))
  );
}

// Explicit allowlist. Never serialize EditorPositionSnapshot (includes undo text),
// note contents, workspace roots, paths outside the workspace, or window credentials.
function clean(tab: ResumeTab): ResumeTab {
  return {
    path: tab.path,
    head: coordinate(tab.head),
    top: coordinate(tab.top),
    active: tab.active === true,
    pinned: tab.pinned === true,
    mode: tab.mode === "reading" || tab.mode === "source" ? tab.mode : "inline",
  };
}
export function saveSessionTabs(id: string, tabs: ResumeTab[]) {
  const mode = readResumeMode(id);
  if (!id || mode === "off") return;
  const allowed = tabs.filter((t) => validPath(t.path));
  const active = allowed.find((t) => t.active) ?? allowed.at(-1);
  if (!active) {
    try {
      localStorage.removeItem(prefix + id);
    } catch {
      /* unavailable */
    }
    return;
  }
  const subset = mode === "last" ? [active] : allowed.slice(0, maxTabs);
  if (!subset.includes(active)) subset[subset.length - 1] = active;
  const data = subset.map((t) => clean({ ...t, active: t === active }));
  try {
    localStorage.setItem(prefix + id, JSON.stringify(data));
  } catch {
    /* writing notes remains available */
  }
}
export function readSessionTabs(id: string, known: Set<string>): ResumeTab[] {
  const mode = readResumeMode(id);
  if (!id || mode === "off") return [];
  try {
    const raw = localStorage.getItem(prefix + id);
    if (!raw || raw.length > 512 * 1024) return [];
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    const tabs: ResumeTab[] = [];
    const seen = new Set<string>();
    for (const t of entries.slice(0, maxTabs)) {
      if (!t || !validPath(t.path) || !known.has(t.path) || seen.has(t.path.toLowerCase()))
        continue;
      seen.add(t.path.toLowerCase());
      tabs.push(clean(t));
    }
    if (!tabs.length) return [];
    const current = tabs.find((t) => t.active) ?? tabs.at(-1)!;
    for (const tab of tabs) tab.active = tab === current;
    return mode === "last" ? [current] : tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  } catch {
    return [];
  }
}

export function tabViewFromDisk(tab: ResumeTab, content: string): TabEditorView {
  const length = content.replace(/\r\n?/g, "\n").length;
  return {
    mode: tab.mode === "source" ? "source" : "inline",
    reading: tab.mode === "reading",
    writingView: { focus: false, typewriter: false },
    position: {
      selection: EditorSelection.single(Math.min(length, tab.head)),
      scroll: EditorView.scrollIntoView(Math.min(length, tab.top), { y: "start", yMargin: 0 }),
      top: Math.min(length, tab.top),
    },
  };
}

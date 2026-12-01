import type { EditorNavigationPosition } from "./editor-adapter";
import type { ExternalReadingPoint } from "@/types/api";

export type NoteNavigationDirection = "back" | "forward";

export interface NoteNavigationLocation {
  readonly workspaceId: string;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly position: EditorNavigationPosition;
}

type NoteNavigationScope = Pick<NoteNavigationLocation, "workspaceId" | "workspaceRoot">;

type WorkspaceNavigationEntry = NoteNavigationScope & {
  readonly kind: "workspace";
  readonly location: NoteNavigationLocation;
};

export type NoteNavigationEntry =
  | NoteNavigationLocation
  | WorkspaceNavigationEntry
  | (NoteNavigationScope & { readonly kind: "external"; readonly target: ExternalReadingPoint });

export interface ReadingHistory<T> {
  readonly back: readonly T[];
  readonly forward: readonly T[];
}

export type NoteNavigationHistory = ReadingHistory<NoteNavigationEntry>;

const historyLimit = 30;

export function createReadingHistory<T>(): ReadingHistory<T> {
  return { back: [], forward: [] };
}

export function appendReadingEntry<T>(
  history: ReadingHistory<T>,
  direction: NoteNavigationDirection,
  entry: T,
): ReadingHistory<T> {
  return { ...history, [direction]: [...history[direction].slice(-(historyLimit - 1)), entry] };
}

export function recordReadingOrigin<T>(history: ReadingHistory<T>, origin: T): ReadingHistory<T> {
  return appendReadingEntry({ back: history.back, forward: [] }, "back", origin);
}

export function peekReadingEntry<T>(
  history: ReadingHistory<T>,
  direction: NoteNavigationDirection,
): T | undefined {
  return history[direction].at(-1);
}

/** Apply a traversal only while its captured destination remains the exact next entry. */
export function discardReadingEntry<T>(
  history: ReadingHistory<T>,
  direction: NoteNavigationDirection,
  expected: T,
): ReadingHistory<T> {
  if (!history[direction].length || peekReadingEntry(history, direction) !== expected)
    return history;
  return { ...history, [direction]: history[direction].slice(0, -1) };
}

export function completeReadingTraversal<T>(
  history: ReadingHistory<T>,
  direction: NoteNavigationDirection,
  expected: T,
  origin: T,
): ReadingHistory<T> {
  const next = discardReadingEntry(history, direction, expected);
  if (next === history) return history;
  const opposite = direction === "back" ? "forward" : "back";
  return appendReadingEntry(next, opposite, origin);
}

export function createNoteNavigationHistory(): NoteNavigationHistory {
  return createReadingHistory();
}

function normalizeRoot(root: string) {
  return root.replace(/[\\/]+$/, "").toLowerCase();
}

export function sameReadingWorkspace(left: NoteNavigationScope, right: NoteNavigationScope) {
  return (
    left.workspaceId === right.workspaceId &&
    normalizeRoot(left.workspaceRoot) === normalizeRoot(right.workspaceRoot)
  );
}

export function workspaceNavigationEntry(
  scope: NoteNavigationScope,
  location: NoteNavigationLocation,
): WorkspaceNavigationEntry {
  return {
    kind: "workspace",
    workspaceId: scope.workspaceId,
    workspaceRoot: scope.workspaceRoot,
    location,
  };
}

export function recordNoteNavigation(
  history: NoteNavigationHistory,
  origin: NoteNavigationEntry,
): NoteNavigationHistory {
  const latest = history.back.at(-1) ?? history.forward.at(-1);
  const previous =
    latest && sameReadingWorkspace(latest, origin) ? history : createNoteNavigationHistory();
  return recordReadingOrigin(previous, origin);
}

export function peekNoteNavigation(
  history: NoteNavigationHistory,
  direction: NoteNavigationDirection,
): NoteNavigationEntry | undefined {
  return peekReadingEntry(history, direction);
}

/** Apply a traversal only while the entry confirmed by the caller is still the next destination. */
export function completeNoteNavigation(
  history: NoteNavigationHistory,
  direction: NoteNavigationDirection,
  expected: NoteNavigationLocation | WorkspaceNavigationEntry,
  origin: NoteNavigationLocation,
): NoteNavigationHistory {
  if (!sameReadingWorkspace(expected, origin)) return history;
  const reciprocal =
    "kind" in expected ? workspaceNavigationEntry(expected.location, origin) : origin;
  return completeReadingTraversal(history, direction, expected, reciprocal);
}

export function discardNoteNavigation(
  history: NoteNavigationHistory,
  direction: NoteNavigationDirection,
  expected: NoteNavigationEntry,
): NoteNavigationHistory {
  return discardReadingEntry(history, direction, expected);
}

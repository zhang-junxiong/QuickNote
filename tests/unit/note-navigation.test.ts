import { describe, expect, it } from "vitest";
import {
  type NoteNavigationLocation,
  appendReadingEntry,
  completeNoteNavigation,
  completeReadingTraversal,
  createNoteNavigationHistory,
  createReadingHistory,
  discardNoteNavigation,
  discardReadingEntry,
  peekNoteNavigation,
  peekReadingEntry,
  recordNoteNavigation,
  recordReadingOrigin,
} from "@/features/editor/note-navigation";

function location(path: string, workspaceId = "ws-1", workspaceRoot = "D:\\Notes") {
  return {
    path,
    workspaceId,
    workspaceRoot,
    position: {} as NoteNavigationLocation["position"],
  } satisfies NoteNavigationLocation;
}

describe("shared reading history", () => {
  it.each(["back", "forward"] as const)(
    "appends a reciprocal %s entry without clearing the opposite stack",
    (direction) => {
      const opposite = direction === "back" ? "forward" : "back";
      const retained = { offset: 40 };
      const initial = appendReadingEntry(
        createReadingHistory<{ offset: number }>(),
        opposite,
        retained,
      );
      const positions = Array.from({ length: 35 }, (_, offset) => ({ offset }));
      const history = positions.reduce(
        (current, position) => appendReadingEntry(current, direction, position),
        initial,
      );
      expect(history[direction]).toEqual(positions.slice(-30));
      expect(history[opposite]).toBe(initial[opposite]);
      expect(history[opposite]).toEqual([retained]);
      expect(initial[direction]).toEqual([]);
    },
  );

  it("discards only the exact head of the requested stack and preserves the reciprocal stack", () => {
    const old = { token: "same" };
    const current = { token: "same" };
    const back = [{ token: "back" }];
    const history = { back, forward: [old, current] };
    expect(discardReadingEntry(history, "forward", old)).toBe(history);
    expect(discardReadingEntry(history, "forward", { ...current })).toBe(history);
    expect(discardReadingEntry(history, "back", current)).toBe(history);
    const next = discardReadingEntry(history, "forward", current);
    expect(next.forward).toEqual([old]);
    expect(next.back).toBe(back);
    const empty = createReadingHistory<undefined>();
    expect(discardReadingEntry(empty, "forward", undefined)).toBe(empty);
  });

  it("bounds both stacks and preserves their most recent entries", () => {
    const positions = Array.from({ length: 35 }, (_value, offset) => ({ offset }));
    const empty = createReadingHistory<{ offset: number }>();
    const filled = positions.reduce(recordReadingOrigin, empty);
    expect(filled.back).toEqual(positions.slice(-30));
    expect(empty).toEqual({ back: [], forward: [] });

    const target = positions[0]!;
    const origin = { offset: 40 };
    const history = { back: [target], forward: filled.back };
    const next = completeReadingTraversal(history, "back", target, origin);
    expect(next.back).toEqual([]);
    expect(next.forward).toEqual([...positions.slice(-29), origin]);
    expect(peekReadingEntry(next, "forward")).toBe(origin);
    expect(history.forward).toHaveLength(30);
  });

  it("accepts the exact expected entry and clears forward on an independent jump", () => {
    const first = { offset: 2 };
    const current = { offset: 4 };
    const history = recordReadingOrigin(createReadingHistory<typeof first>(), first);
    expect(completeReadingTraversal(history, "back", { ...first }, current)).toBe(history);
    const backward = completeReadingTraversal(history, "back", first, current);
    expect(backward).toEqual({ back: [], forward: [current] });
    expect(completeReadingTraversal(backward, "forward", current, first)).toEqual(history);
    expect(recordReadingOrigin(backward, { offset: 6 })).toEqual({
      back: [{ offset: 6 }],
      forward: [],
    });
  });
});

describe("note navigation history", () => {
  it("traverses in both directions and clears forward locations after a new jump", () => {
    const origin = location("起点.md");
    const first = location("下一章.md");
    const second = location("下一章.md");
    const empty = createNoteNavigationHistory();
    const jumped = recordNoteNavigation(recordNoteNavigation(empty, origin), first);

    expect(peekNoteNavigation(jumped, "back")).toBe(first);
    const backed = completeNoteNavigation(jumped, "back", first, second);
    expect(peekNoteNavigation(backed, "back")).toBe(origin);
    expect(peekNoteNavigation(backed, "forward")).toBe(second);
    const forwarded = completeNoteNavigation(backed, "forward", second, first);
    expect(peekNoteNavigation(forwarded, "back")).toBe(first);
    expect(peekNoteNavigation(forwarded, "forward")).toBeUndefined();

    expect(recordNoteNavigation(backed, first)).toEqual(jumped);
    expect(empty).toEqual({ back: [], forward: [] });
    expect(backed.forward).toEqual([second]);
  });

  it("ignores late completions and discards only the missing destination that was checked", () => {
    const origin = location("起点.md");
    const removed = location("已删除.md");
    const next = location("已删除.md");
    const earlier = recordNoteNavigation(
      recordNoteNavigation(createNoteNavigationHistory(), origin),
      removed,
    );
    const later = recordNoteNavigation(earlier, next);

    expect(completeNoteNavigation(later, "back", removed, origin)).toBe(later);
    expect(discardNoteNavigation(later, "back", removed)).toBe(later);
    expect(discardNoteNavigation(later, "back", next)).toEqual(earlier);
    expect(earlier.forward).toEqual([]);
  });

  it("isolates workspace IDs and root changes while treating Windows root casing as equivalent", () => {
    const origin = location("起点.md");
    const history = recordNoteNavigation(createNoteNavigationHistory(), origin);
    const same = location("下一章.md", "ws-1", "d:\\notes\\");
    expect(completeNoteNavigation(history, "back", origin, same).forward).toEqual([same]);

    for (const other of [location("起点.md", "ws-2"), location("起点.md", "ws-1", "D:\\Moved")]) {
      expect(completeNoteNavigation(history, "back", origin, other)).toBe(history);
      expect(recordNoteNavigation(history, other)).toEqual({ back: [other], forward: [] });
    }
  });

  it("bounds the history to the 30 newest locations", () => {
    const locations = Array.from({ length: 35 }, (_, index) => location(`${index}.md`));
    const history = locations.reduce(recordNoteNavigation, createNoteNavigationHistory());
    expect(history.back).toEqual(locations.slice(-30));
    expect(peekNoteNavigation(history, "back")).toBe(locations.at(-1));
  });
});

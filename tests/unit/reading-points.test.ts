import { expect, it } from "vitest";
import type { EditorNavigationPosition } from "@/features/editor/editor-adapter";
import { createReadingPoints } from "@/features/editor/reading-points";

function captured(line: number): EditorNavigationPosition {
  return { scrollPosition: { line } } as EditorNavigationPosition;
}

it("keeps each opaque token local to its owning view and consumes it only once", () => {
  const owner = createReadingPoints<EditorNavigationPosition>();
  const anotherWindow = createReadingPoints<EditorNavigationPosition>();
  const original = captured(5);
  const token = owner.remember(original);
  const token2 = owner.remember(original);
  expect(token).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  expect(token2).not.toBe(token);
  expect(anotherWindow.take(token)).toBeUndefined();
  expect(owner.peek(token)).toBe(original);
  expect(owner.peek(token)).toBe(original);
  expect(owner.take(token)).toBe(original);
  expect(owner.peek(token)).toBeUndefined();
  expect(owner.take(token)).toBeUndefined();
  expect(owner.take(token2)).toBe(original);
});

it("expires the oldest points at 60 and reuses capacity released by take", () => {
  const points = createReadingPoints<EditorNavigationPosition>();
  const locations = Array.from({ length: 62 }, (_, index) => captured(index));
  const tokens = locations.map((position) => points.remember(position));
  expect(points.take(tokens[0]!)).toBeUndefined();
  expect(points.take(tokens[1]!)).toBeUndefined();
  expect(points.take(tokens[10]!)).toBe(locations[10]);
  const retained = captured(62);
  const retainedToken = points.remember(retained);
  expect(points.take(tokens[2]!)).toBe(locations[2]);
  expect(points.take(tokens[61]!)).toBe(locations[61]);
  expect(points.take(retainedToken)).toBe(retained);
});

it("forgets abandoned tokens and clears prior document points", () => {
  const points = createReadingPoints<EditorNavigationPosition>();
  const discarded = points.remember(captured(1));
  const old = points.remember(captured(2));
  points.forget(discarded);
  expect(points.take(discarded)).toBeUndefined();
  points.clear();
  expect(points.take(old)).toBeUndefined();
  const current = captured(3);
  expect(points.take(points.remember(current))).toBe(current);
});

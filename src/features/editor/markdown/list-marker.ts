import type { Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

const bullets = ["•", "◦", "▪"];
const romanDigits: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function orderedLabel(ordinal: number, depth: number): string {
  if (depth === 0 || ordinal === 0) return String(ordinal);
  if (depth === 1) {
    let alpha = "";
    for (let value = ordinal; value > 0; value = Math.floor((value - 1) / 26)) {
      alpha = String.fromCharCode(97 + ((value - 1) % 26)) + alpha;
    }
    return alpha;
  }
  if (ordinal >= 4000) return String(ordinal);
  let remainder = ordinal;
  let roman = "";
  for (const [value, label] of romanDigits) {
    roman += label.repeat(Math.floor(remainder / value));
    remainder %= value;
  }
  return roman;
}

export function createListMarkerFormatter(doc: Text): (marker: SyntaxNode) => string | null {
  const ordinals = new Map<number, number>();

  function orderedNumber(item: SyntaxNode): number {
    let previous: SyntaxNode | null = item;
    let first = item;
    let offset = 0;
    while (previous) {
      if (previous.name === "ListItem") {
        const cached = ordinals.get(previous.from);
        if (cached !== undefined) return cached + offset;
        first = previous;
        offset += 1;
      }
      previous = previous.prevSibling;
    }
    const firstMark = first.getChild("ListMark");
    const start = firstMark
      ? Number.parseInt(doc.sliceString(firstMark.from, firstMark.to), 10)
      : 1;
    return start + offset - 1;
  }

  return (marker) => {
    const item = marker.parent;
    const list = item?.parent;
    if (item?.name !== "ListItem" || !list) return null;
    let depth = 0;
    for (let ancestor = list.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.name === "BulletList" || ancestor.name === "OrderedList") depth += 1;
    }
    if (list.name === "BulletList") return bullets[Math.min(depth, bullets.length - 1)]!;
    if (list.name !== "OrderedList") return null;
    const ordinal = orderedNumber(item);
    ordinals.set(item.from, ordinal);
    return orderedLabel(ordinal, depth) + doc.sliceString(marker.to - 1, marker.to);
  };
}

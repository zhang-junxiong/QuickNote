import type { Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";

export function isParagraphMetadataAt(doc: Text, position: number): boolean {
  if (position > maxFrontMatterLength) return false;
  const source = doc.sliceString(0, maxFrontMatterLength + 2);
  const opening = /^(?:\uFEFF)?---[ \t]*\n/.exec(source);
  if (!opening) return false;
  const header = scanFrontMatter(source);
  if (header) return position < header.to;

  const previous = source.slice(opening[0].length, position);
  if (/^---[ \t]*$/m.test(previous)) return false;
  // An unfinished metadata map is not a writing paragraph, even before the
  // YAML parser can recognize the closing line or a complete value.
  const firstEntry = previous
    .split("\n")
    .find((line) => line.trim() && !line.trimStart().startsWith("#"));
  return Boolean(firstEntry && /^[^ \t:#][^:\n]*:(?:[ \t]|$)/.test(firstEntry));
}

export function isOpenDisplayMathBefore(doc: Text, tree: Tree, position: number): boolean {
  let open = false;
  const lineStart = doc.lineAt(position).from;
  for (const marker of doc.sliceString(0, lineStart).matchAll(/^( {0,3})\$\$[ \t]*$/gm)) {
    const at = marker.index + marker[1]!.length;
    let node = tree.resolveInner(at, 1);
    while (node.parent && node.parent.name !== "Document") node = node.parent;
    if (node.name === "Paragraph" && node.parent?.name === "Document") open = !open;
  }
  return open;
}

/** Keep the writing line separated from the block and any neighboring block. */
export function planBlockParagraph(
  block: { from: number; to: number },
  doc: Text,
  side: "before" | "after",
): { anchor: number; changes?: { from: number; insert: string } } {
  const before = side === "before";
  const boundary = before ? block.from : block.to;
  const edge = doc.lineAt(boundary);
  const step = before ? -1 : 1;
  const lineAt = (number: number) => (number >= 1 && number <= doc.lines ? doc.line(number) : null);
  const blank = (text: string) => /^[ \t]*$/.test(text);
  const insert = (from: number, leading: number, trailing: number) => ({
    anchor: from + leading,
    changes: { from, insert: "\n".repeat(leading + trailing) },
  });
  const adjacent = lineAt(edge.number + step);
  if (!adjacent) return before ? insert(boundary, 0, 2) : insert(boundary, 2, 0);
  if (!blank(adjacent.text)) return before ? insert(boundary, 1, 2) : insert(boundary, 2, 1);

  // The first blank line belongs to the block separator. A line with padding can
  // separate blocks, but is unsuitable for typing because its indentation matters.
  const second = lineAt(adjacent.number + step);
  if (!second) return before ? insert(adjacent.from, 0, 1) : insert(adjacent.to, 1, 0);
  if (!blank(second.text)) return before ? insert(adjacent.to, 1, 1) : insert(second.from, 0, 2);

  for (
    let empty: ReturnType<typeof lineAt> = second;
    empty && blank(empty.text);
    empty = lineAt(empty.number + step)
  ) {
    const beyond = lineAt(empty.number + step);
    if (!empty.text && (!beyond || blank(beyond.text))) return { anchor: empty.from };
  }
  return before ? insert(second.to, 1, 0) : insert(second.from, 0, 1);
}

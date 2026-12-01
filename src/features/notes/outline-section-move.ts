import { scanFootnotes } from "@/features/editor/markdown/footnote-syntax";
import { referenceKey } from "@/features/editor/markdown/link-utils";
import { documentAnchorTargets, parseDocumentOutline } from "./document-outline";

export interface OutlineSectionMove {
  source: number;
  target: number;
  placement: "before" | "after";
}

type SectionMovePlan =
  | {
      status: "ok";
      from: number;
      to: number;
      insert: string;
      mapPosition(position: number): number;
      movedPosition: number;
    }
  | { status: "invalid" | "links-changed" | "would-change-markdown" };

type Outline = ReturnType<typeof parseDocumentOutline>;

interface Section {
  position: number;
  level: number;
  from: number;
  to: number;
  visible: boolean;
}

function rootBlocks(outline: Outline) {
  const blocks = [];
  for (let node = outline.tree.topNode.firstChild; node; node = node.nextSibling) blocks.push(node);
  return blocks;
}

function lineStart(markdown: string, position: number) {
  return position === 0 ? 0 : markdown.lastIndexOf("\n", position - 1) + 1;
}

// Leave the blank separator lines between sections in their original slots.
function sectionContentEnd(markdown: string, from: number, limit: number) {
  while (limit > from) {
    const end = markdown[limit - 1] === "\n" ? limit - 1 : limit;
    const start = lineStart(markdown, end);
    if (/[^ \t]/.test(markdown.slice(start, end))) return end;
    limit = start;
  }
  return from;
}

function siblingSections(markdown: string, outline: Outline) {
  const visible = new Set(outline.headings.map(({ position }) => position));
  const groups = new Map<string, Section[]>();
  const ancestors: Section[] = [];
  const closeSections = (level: number, boundary: number) => {
    while (ancestors.length && ancestors.at(-1)!.level >= level) {
      const section = ancestors.pop()!;
      section.to = sectionContentEnd(markdown, section.from, boundary);
    }
  };
  for (const node of rootBlocks(outline)) {
    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
    if (!heading) continue;
    const level = Number(heading[1]);
    const start = lineStart(markdown, node.from);
    const from = start === 0 && markdown.startsWith("\uFEFF") ? 1 : start;
    closeSections(level, from);
    const key = `${ancestors.at(-1)?.position ?? -1}:${level}`;
    const section = { position: node.from, level, from, to: from, visible: visible.has(node.from) };
    const group = groups.get(key);
    if (group) group.push(section);
    else groups.set(key, [section]);
    ancestors.push(section);
  }
  closeSections(0, markdown.length);
  return groups.values();
}

/** Source offsets for visible same-level siblings, including the heading itself. */
export function outlineSectionSiblings(
  markdown: string,
  outline = parseDocumentOutline(markdown),
): ReadonlyMap<number, readonly number[]> {
  const plain = markdown.replace(/\r\n?/g, "\n");
  const result = new Map<number, readonly number[]>();
  for (const siblings of siblingSections(plain, outline)) {
    const positions = siblings.filter(({ visible }) => visible).map(({ position }) => position);
    for (const position of positions) result.set(position, positions);
  }
  return result;
}

function referenceTargets({ source, tree }: Outline) {
  const result = new Map<string, number>();
  tree.iterate({
    enter({ name, node, from }) {
      if (name !== "LinkReference") return;
      const label = node.getChild("LinkLabel");
      if (!label || !node.getChild("URL")) return;
      const key = referenceKey(source.slice(label.from + 1, label.to - 1));
      if (key && !result.has(key)) result.set(key, from);
      return false;
    },
  });
  return result;
}

function preservesTargets<T>(
  before: ReadonlyMap<string, T>,
  after: ReadonlyMap<string, T>,
  position: (entry: T) => number,
  mapPosition: (position: number) => number,
) {
  if (before.size !== after.size) return false;
  for (const [key, old] of before) {
    const next = after.get(key);
    if (next === undefined || position(next) !== mapPosition(position(old))) return false;
  }
  return true;
}

function preservesLinks(
  before: Outline,
  after: Outline,
  mapPosition: (position: number) => number,
) {
  const original = documentAnchorTargets(before);
  const moved = documentAnchorTargets(after);
  const identity = (position: number) => position;
  if (
    !preservesTargets(original.named, moved.named, identity, mapPosition) ||
    !preservesTargets(original.positions, moved.positions, identity, mapPosition) ||
    !preservesTargets(referenceTargets(before), referenceTargets(after), identity, mapPosition)
  )
    return false;
  return preservesTargets(
    scanFootnotes(before.source).definitions,
    scanFootnotes(after.source).definitions,
    ({ from }) => from,
    mapPosition,
  );
}

export function planOutlineSectionMove(
  markdown: string,
  request: OutlineSectionMove,
): SectionMovePlan {
  if (
    request.source === request.target ||
    (request.placement !== "before" && request.placement !== "after")
  )
    return { status: "invalid" };
  const plain = markdown.replace(/\r\n?/g, "\n");
  const before = parseDocumentOutline(plain);
  const siblings = [...siblingSections(plain, before)].find((group) =>
    group.some(({ visible, position }) => visible && position === request.source),
  );
  const sourceIndex = siblings?.findIndex(({ position }) => position === request.source) ?? -1;
  const targetIndex =
    siblings?.findIndex(({ visible, position }) => visible && position === request.target) ?? -1;
  if (!siblings || sourceIndex < 0 || targetIndex < 0) return { status: "invalid" };

  const first = Math.min(sourceIndex, targetIndex);
  const last = Math.max(sourceIndex, targetIndex);
  const sections = siblings.slice(first, last + 1);
  const ordered = [...sections];
  const moved = ordered.splice(sourceIndex - first, 1)[0]!;
  const target = siblings[targetIndex]!;
  ordered.splice(ordered.indexOf(target) + Number(request.placement === "after"), 0, moved);
  if (ordered.every((section, index) => section === sections[index])) return { status: "invalid" };

  const from = sections[0]!.from;
  const to = sections.at(-1)!.to;
  const relocated = new Map<Section, number>();
  let insert = "";
  for (const [index, section] of ordered.entries()) {
    relocated.set(section, from + insert.length);
    insert += plain.slice(section.from, section.to);
    const next = sections[index + 1];
    if (next) insert += plain.slice(sections[index]!.to, next.from);
  }
  const mapPosition = (position: number) => {
    if (position < from || position > to) return position;
    for (const [index, section] of sections.entries()) {
      if (section.from <= position && position <= section.to) {
        return relocated.get(section)! + position - section.from;
      }
      const next = sections[index + 1];
      if (next && position < next.from) {
        const slot = ordered[index]!;
        return relocated.get(slot)! + slot.to - slot.from + position - section.to;
      }
    }
    return position;
  };

  const after = parseDocumentOutline(plain.slice(0, from) + insert + plain.slice(to));
  const expected = rootBlocks(before)
    .map((node) => ({ node, from: mapPosition(node.from), to: mapPosition(node.to) }))
    .sort((left, right) => left.from - right.from);
  const actual = rootBlocks(after);
  if (
    expected.length !== actual.length ||
    expected.some(({ node, from, to }, index) => {
      const candidate = actual[index]!;
      return (
        candidate.from !== from ||
        candidate.to !== to ||
        candidate.toTree().toString() !== node.toTree().toString()
      );
    })
  )
    return { status: "would-change-markdown" };
  if (!preservesLinks(before, after, mapPosition)) return { status: "links-changed" };
  return {
    status: "ok",
    from,
    to,
    insert,
    mapPosition,
    movedPosition: mapPosition(moved.position),
  };
}

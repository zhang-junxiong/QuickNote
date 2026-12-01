import type { NoteSummary } from "@/types/api";
import type { QuickOpenHeading } from "./document-outline";

const resultLimit = 50;
const fileNameOrder = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function quickOpenFileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

function searchable(value: string): string {
  return value.normalize("NFKC").replace(/\\/g, "/").toLowerCase();
}

function matchScore(value: string, query: string): number {
  if (value === query) return 0;
  if (value.startsWith(query)) return 1;
  if (value.includes(query)) return 2;
  let cursor = 0;
  for (const character of query) {
    const match = value.indexOf(character, cursor);
    if (match < 0) return Infinity;
    cursor = match + character.length;
  }
  return 3;
}

export function rankQuickOpenNotes(notes: readonly NoteSummary[], query: string): NoteSummary[] {
  const terms = searchable(query).trim().split(/\s+/).filter(Boolean);
  return notes
    .map((note) => {
      const path = searchable(note.relativePath);
      const fileName = quickOpenFileName(path).replace(/\.(?:md|markdown)$/i, "");
      const score = terms.reduce(
        (total, term) => total + Math.min(matchScore(fileName, term), 4 + matchScore(path, term)),
        0,
      );
      const recent = Date.parse(note.lastOpenedAt ?? "");
      return { note, score, recent: Number.isFinite(recent) ? recent : 0 };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort(
      (a, b) =>
        a.score - b.score ||
        b.recent - a.recent ||
        fileNameOrder.compare(a.note.relativePath, b.note.relativePath),
    )
    .slice(0, resultLimit)
    .map(({ note }) => note);
}

export function rankQuickOpenHeadings(
  headings: readonly QuickOpenHeading[],
  query: string,
): QuickOpenHeading[] {
  const terms = searchable(query).trim().split(/\s+/).filter(Boolean);
  return headings
    .map((heading) => {
      const label = searchable(heading.label);
      const context = searchable(heading.context ?? "");
      const score = terms.reduce(
        (total, term) => total + Math.min(matchScore(label, term), 4 + matchScore(context, term)),
        0,
      );
      return { heading, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => a.score - b.score || a.heading.position - b.heading.position)
    .slice(0, resultLimit)
    .map(({ heading }) => heading);
}

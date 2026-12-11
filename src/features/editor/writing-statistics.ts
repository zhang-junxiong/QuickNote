import type { EditorState, Text } from "@codemirror/state";
import { markdownWritingText } from "./markdown/markdown-readable-text-core";
import { tableInlinePlainText, tableLinkReferences } from "./markdown/table-inline-parser";

export interface WritingStatistics {
  readonly words: number;
  readonly characters: number;
  readonly sourceCharacters: number;
  readonly lines: number;
}

export interface WritingStatisticsSnapshot {
  readonly document: WritingStatistics;
  readonly selection: WritingStatistics | null;
}

export interface StatisticsRange {
  readonly from: number;
  readonly to: number;
}

export type StatisticsSelection =
  readonly StatisticsRange[] | { table: string | string[][] } | null;

export interface WritingStatisticsRequest {
  revision: number;
  markdown: string;
  selection: StatisticsSelection;
  draft: (StatisticsRange & { insert: string }) | null;
}

export interface WritingStatisticsResponse {
  revision: number;
  snapshot: WritingStatisticsSnapshot;
}

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const documentStatistics = new WeakMap<Text, WritingStatistics>();

function countWords(value: string) {
  let count = 0;
  // A Han character counts individually, including one next to a Latin word or number.
  const otherWords = value.replace(/\p{Script=Han}/gu, () => {
    count += 1;
    return " ";
  });
  for (const word of words.segment(otherWords)) {
    if (word.isWordLike) count += 1;
  }
  return count;
}

function countCharacters(value: string, ignoreWhitespace: boolean) {
  let count = 0;
  for (const { segment } of graphemes.segment(value)) {
    if (!ignoreWhitespace || !/^\s+$/u.test(segment)) count += 1;
  }
  return count;
}

export function countWritingText(raw: string, visible: string, lines?: number): WritingStatistics {
  return {
    words: countWords(visible),
    characters: countCharacters(visible, true),
    sourceCharacters: countCharacters(raw, false),
    lines: lines ?? (raw ? raw.split(/\r\n|\n|\r/u).length : 0),
  };
}

function mergedRanges(ranges: readonly StatisticsRange[], length: number): StatisticsRange[] {
  const ordered = ranges
    .map(({ from, to }) => ({ from: Math.max(0, from), to: Math.min(length, to) }))
    .filter(({ from, to }) => from < to)
    .sort((left, right) => left.from - right.from);
  const merged: StatisticsRange[] = [];
  for (const range of ordered) {
    const previous = merged.at(-1);
    if (previous && range.from <= previous.to) {
      merged[merged.length - 1] = { from: previous.from, to: Math.max(previous.to, range.to) };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

export function markdownWritingStatistics(
  state: EditorState,
  ranges?: readonly StatisticsRange[],
): WritingStatistics {
  const { doc } = state;
  if (!ranges) {
    const cached = documentStatistics.get(doc);
    if (cached) return cached;
    const result = countWritingText(
      state.sliceDoc(),
      doc.length ? markdownWritingText(state, 0, doc.length) : "",
      doc.length ? doc.lines : 0,
    );
    documentStatistics.set(doc, result);
    return result;
  }

  const result = { words: 0, characters: 0, sourceCharacters: 0, lines: 0 };
  let lastLine = 0;
  for (const { from, to } of mergedRanges(ranges, doc.length)) {
    const start = doc.lineAt(from).number;
    const end = doc.lineAt(to).number;
    const count = countWritingText(
      state.sliceDoc(from, to),
      markdownWritingText(state, from, to),
      Math.max(0, end - Math.max(lastLine + 1, start) + 1),
    );
    result.words += count.words;
    result.characters += count.characters;
    result.sourceCharacters += count.sourceCharacters;
    result.lines += count.lines;
    lastLine = end;
  }
  return result;
}

export function writingSelectionStatistics(
  state: EditorState,
  selection: StatisticsSelection,
): WritingStatistics | null {
  if (!selection) return null;
  if (!("table" in selection)) {
    const selected = markdownWritingStatistics(state, selection);
    return selected.sourceCharacters ? selected : null;
  }

  const references = tableLinkReferences(state.doc);
  const { table } = selection;
  if (typeof table === "string") {
    return countWritingText(table, tableInlinePlainText(table, references));
  }
  const raw = table.map((row) => row.join("\t")).join("\n");
  const rendered = table
    .map((row) => row.map((source) => tableInlinePlainText(source, references)).join("\t"))
    .join("\n");
  return countWritingText(raw, rendered, table.length);
}

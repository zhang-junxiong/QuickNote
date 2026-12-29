import { documentText } from "./document-text";
import { invertedEffects } from "@codemirror/commands";
import {
  ChangeSet,
  MapMode,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
  type ChangeDesc,
  type Extension,
  type Range,
  type Transaction,
} from "@codemirror/state";

export type LineEnding = "\n" | "\r\n" | "\r";

class OriginalEnding extends RangeValue {
  override startSide = 1;
  override endSide = 1;
  override mapMode = MapMode.TrackAfter;
  override point = true;

  constructor(readonly ending: LineEnding) {
    super();
  }
}

const values = {
  "\n": new OriginalEnding("\n"),
  "\r\n": new OriginalEnding("\r\n"),
  "\r": new OriginalEnding("\r"),
};

export interface LineEndingSnapshot {
  readonly preferred: LineEnding;
  readonly exceptions: RangeSet<OriginalEnding>;
}

const lf: LineEndingSnapshot = { preferred: "\n", exceptions: RangeSet.empty };

function readEndings(source: string): LineEndingSnapshot {
  if (!source.includes("\r")) return lf;
  const exceptions: Range<OriginalEnding>[] = [];
  let preferred: LineEnding | undefined;
  let collapsed = 0;
  for (const match of source.matchAll(/\r\n|[\r\n]/gu)) {
    const ending = match[0] as LineEnding;
    preferred ??= ending;
    if (ending !== preferred) exceptions.push(values[ending].range(match.index! - collapsed));
    collapsed += ending.length - 1;
  }
  return { preferred: preferred ?? "\n", exceptions: RangeSet.of(exceptions) };
}

const replaceEndings = StateEffect.define<LineEndingSnapshot>({
  map: (value, changes) => ({ ...value, exceptions: value.exceptions.map(changes) }),
});

interface RestoredEndings {
  readonly inverse: ChangeDesc;
  readonly positions: readonly Range<OriginalEnding>[];
}

const restoreExceptions = StateEffect.define<RestoredEndings>({
  map(value, changes) {
    if (changes.empty) return value;
    // Grouping joins the undo with the previous inverse ChangeSet. A plain
    // ChangeDesc instead rebases history over an unrecorded editor update.
    const grouped = changes instanceof ChangeSet;
    if (!grouped && changes.length !== value.inverse.length) return value;
    const restoredMapping = grouped ? changes : changes.mapDesc(value.inverse, true);
    const inverse = grouped ? value.inverse.composeDesc(changes) : value.inverse.mapDesc(changes);
    const result: Range<OriginalEnding>[] = [];
    for (const exception of value.positions) {
      const pos = restoredMapping.mapPos(exception.from, 1, MapMode.TrackAfter);
      if (pos !== null) result.push(exception.value.range(pos));
    }
    return result.length ? { inverse, positions: result } : undefined;
  },
});

function insertedExceptions(
  transaction: Transaction,
  positions: readonly Range<OriginalEnding>[],
): Range<OriginalEnding>[] {
  const restored: Range<OriginalEnding>[] = [];
  let index = 0;
  transaction.changes.iterChangedRanges((_oldFrom, _oldTo, from, to) => {
    while (positions[index] && positions[index]!.from < from) index += 1;
    for (; positions[index] && positions[index]!.from < to; index += 1) {
      const range = positions[index]!;
      if (transaction.newDoc.lineAt(range.from).to === range.from) restored.push(range);
    }
  });
  return restored;
}

const lineEndings = StateField.define<LineEndingSnapshot>({
  create: () => lf,
  update(value, transaction) {
    let exceptions = value.exceptions.map(transaction.changes);
    let { preferred } = value;
    for (const effect of transaction.effects) {
      if (effect.is(replaceEndings)) {
        ({ exceptions, preferred } = effect.value);
      } else if (effect.is(restoreExceptions)) {
        const restored = insertedExceptions(transaction, effect.value.positions);
        if (restored.length) exceptions = exceptions.update({ add: restored, sort: true });
      }
    }
    return preferred === value.preferred && exceptions === value.exceptions
      ? value
      : { preferred, exceptions };
  },
});

/** Its inverse restores exact separators removed by a normal document edit. */
function restoreDeletedEndings(transaction: Transaction) {
  const previous = transaction.startState.field(lineEndings).exceptions;
  if (!transaction.docChanged || previous === RangeSet.empty) return [];
  const removed: Range<OriginalEnding>[] = [];
  transaction.changes.iterChangedRanges((from, to) => {
    if (to === from) return;
    previous.between(from, to, (position, _end, value) => {
      if (from <= position && position < to) removed.push(value.range(position));
    });
  });
  return removed.length
    ? [restoreExceptions.of({ inverse: transaction.changes.invertedDesc, positions: removed })]
    : [];
}

/** Keep document positions LF-based; choose disk endings only when serializing. */
export function preserveLineEndings(initial: string, previous?: LineEndingSnapshot): Extension {
  return [
    lineEndings.init(() => previous ?? readEndings(initial)),
    invertedEffects.of(restoreDeletedEndings),
  ];
}

/** The caller reuses this immutable snapshot only with the same Markdown revision. */
export function captureLineEndings(state: EditorState): LineEndingSnapshot {
  return state.field(lineEndings, false) ?? lf;
}

/** Attach to authoritative replacement, or apply alone for an ending-only disk change. */
export function replaceLineEndings(source: string): StateEffect<LineEndingSnapshot> {
  return replaceEndings.of(readEndings(source));
}

export function sourceMarkdown(state: EditorState): string {
  const { doc } = state;
  const metadata = state.field(lineEndings, false);
  if (!metadata) return documentText(doc);
  const { preferred, exceptions } = metadata;
  if (exceptions === RangeSet.empty)
    return preferred === "\n" ? documentText(doc) : doc.sliceString(0, doc.length, preferred);

  const text = doc.iter();
  const markers = exceptions.iter();
  const result: string[] = [];
  let position = 0;
  let precedingLoneCr = false;
  while (!text.next().done) {
    if (!text.lineBreak) {
      result.push(text.value);
      if (text.value) precedingLoneCr = false;
    } else {
      while (markers.value && markers.from < position) markers.next();
      const ending = markers.from === position ? (markers.value?.ending ?? preferred) : preferred;
      // Adjacent CR and LF would decode as a single CRLF when the file reopens.
      result.push(precedingLoneCr && ending === "\n" ? "\r\n" : ending);
      precedingLoneCr = ending === "\r";
    }
    position += text.value.length;
  }
  return result.join("");
}

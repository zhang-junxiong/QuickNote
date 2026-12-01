import { isolateHistory } from "@codemirror/commands";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import {
  normalizeFootnoteLabel,
  scanFootnotes,
  type FootnoteDefinition,
  type FootnoteIndex,
  type FootnoteReference,
} from "./footnote-syntax";
import { maxFrontMatterLength, scanFrontMatter } from "./front-matter-syntax";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./paragraph-placement";

interface SourceEdit {
  from: number;
  to: number;
  insert: string;
}

function outerReferences(index: FootnoteIndex): FootnoteReference[] {
  const references: FootnoteReference[] = [];
  let definition = 0;
  for (const marker of index.markers) {
    if (marker.kind !== "reference") continue;
    while (index.definitionList[definition] && index.definitionList[definition]!.to <= marker.from)
      definition += 1;
    const block = index.definitionList[definition];
    if (!block || marker.to <= block.from) references.push(marker);
  }
  return references;
}

function occupiedKeys(index: FootnoteIndex): Set<string> {
  const keys = new Set([...index.definitions.keys(), ...index.references.keys()]);
  for (const definition of index.definitionList) {
    for (const key of scanFootnotes(definition.body).references.keys()) keys.add(key);
  }
  return keys;
}

function allocateLabels(incoming: FootnoteIndex, existing: FootnoteIndex) {
  const oldKeys = occupiedKeys(existing);
  const reserved = occupiedKeys(incoming);
  for (const key of oldKeys) reserved.add(key);
  const nextSuffix = new Map<string, number>();
  const renamed = new Map<string, string>();
  const labels = incoming.definitionList.map((definition) => {
    const { key, label } = definition;
    const first = incoming.definitions.get(key) === definition;
    if (first && !oldKeys.has(key)) return label;

    let suffix = nextSuffix.get(key) ?? 1;
    let candidate: string;
    let normalized: string;
    do {
      candidate = `${label}-copy${suffix === 1 ? "" : `-${suffix}`}`;
      normalized = normalizeFootnoteLabel(candidate);
      suffix += 1;
    } while (reserved.has(normalized));
    nextSuffix.set(key, suffix);
    reserved.add(normalized);
    if (first) renamed.set(key, candidate);
    return candidate;
  });
  return { labels, renamed };
}

function referenceEdits(references: FootnoteReference[], renamed: ReadonlyMap<string, string>) {
  return references.flatMap(({ key, from, to }): SourceEdit[] => {
    const label = renamed.get(key);
    return label ? [{ from: from + 2, to: to - 1, insert: label }] : [];
  });
}

function applySourceEdits(source: string, edits: SourceEdit[]): string {
  const parts: string[] = [];
  let offset = 0;
  for (const { from, to, insert } of edits.sort((left, right) => left.from - right.from)) {
    parts.push(source.slice(offset, from), insert);
    offset = to;
  }
  return parts.join("") + source.slice(offset);
}

function definitionStart(source: string, definition: FootnoteDefinition) {
  return source.lastIndexOf("\n", definition.from - 1) + 1;
}

function serializeDefinition(
  source: string,
  definition: FootnoteDefinition,
  label: string,
  renamed: ReadonlyMap<string, string>,
  transform: (text: string) => string,
) {
  const start = definitionStart(source, definition);
  const body = transform(
    applySourceEdits(
      definition.body,
      referenceEdits(outerReferences(scanFootnotes(definition.body)), renamed),
    ),
  );
  const physical = source.slice(definition.bodyFrom, definition.to).split("\n");
  const original = definition.body.split("\n");
  const lines = body.split("\n");
  if (physical.length !== lines.length || original.length !== lines.length) return null;
  for (const [index, line] of physical.entries()) {
    const content = original[index]!;
    if (!line.endsWith(content)) return null;
    lines[index] = line.slice(0, line.length - content.length) + lines[index]!;
  }
  const labelFrom = definition.from + 2;
  return {
    source:
      source.slice(start, labelFrom) +
      label +
      source.slice(labelFrom + definition.label.length, definition.bodyFrom) +
      lines.join("\n"),
    key: normalizeFootnoteLabel(label),
    body,
    indent: definition.from - start,
  };
}

function footnoteSeparator(source: string): string {
  if (!source || source.endsWith("\n\n")) return "";
  return source.endsWith("\n") ? "\n" : "\n\n";
}

/** Place pasted references at the selection and their definitions safely at the document tail. */
export function planFootnotePaste(
  state: EditorState,
  markdown: string,
  transform: (text: string) => string = (text) => text,
): TransactionSpec | "blocked" | null {
  markdown = markdown.replace(/\r\n?/g, "\n");
  const incoming = scanFootnotes(markdown);
  if (!incoming.definitionList.length) return null;
  const references = outerReferences(incoming);
  const bound = references.filter(({ key }) => incoming.definitions.has(key));
  if (!bound.length) return null;
  if (state.readOnly || state.selection.ranges.length !== 1) return "blocked";

  const target = state.doc.toString();
  const { from, to } = state.selection.main;
  const frontMatter = scanFrontMatter(target);
  if (
    frontMatter
      ? from <= frontMatter.to
      : isParagraphMetadataAt(state.doc, Math.min(state.doc.length, maxFrontMatterLength))
  ) {
    return "blocked";
  }
  const { labels, renamed } = allocateLabels(incoming, scanFootnotes(target));
  const removed = incoming.definitionList.map((definition): SourceEdit => ({
    from: definitionStart(markdown, definition),
    to: definition.to,
    insert: "",
  }));
  const body = transform(
    applySourceEdits(markdown, [...removed, ...referenceEdits(references, renamed)]).replace(
      /^\n+|\n+$/g,
      "",
    ),
  );
  const bodyChange = { from, to, insert: body };
  const pasted = state.changes(bodyChange).apply(state.doc);
  let suffix = footnoteSeparator(pasted.toString());
  const append = pasted.length + suffix.length;
  const expected = [];
  for (const [index, definition] of incoming.definitionList.entries()) {
    const block = serializeDefinition(markdown, definition, labels[index]!, renamed, transform);
    if (!block) return "blocked";
    const offset = pasted.length + suffix.length;
    expected.push({ ...block, from: offset + block.indent, to: offset + block.source.length });
    suffix += block.source + "\n\n";
  }
  suffix = suffix.slice(0, -2);

  const doc = pasted.append(state.toText(suffix));
  const source = doc.toString();
  if (
    isParagraphMetadataAt(doc, append) ||
    isOpenDisplayMathBefore(doc, quicknoteMarkdownParser.parse(source), append)
  ) {
    return "blocked";
  }
  const final = scanFootnotes(source);
  if (
    expected.some((block) => {
      const actual = final.definitions.get(block.key);
      return actual?.from !== block.from || actual.to !== block.to || actual.body !== block.body;
    })
  ) {
    return "blocked";
  }
  const imported = new Set(expected.map(({ key }) => key));
  const pastedReferences = outerReferences(scanFootnotes(body)).filter(({ key }) =>
    imported.has(key),
  );
  const liveReferences = new Map(
    outerReferences(final)
      .filter((reference) => imported.has(reference.key))
      .map((reference) => [reference.from, reference]),
  );
  if (
    pastedReferences.length !== bound.length ||
    pastedReferences.some((reference) => {
      const actual = liveReferences.get(from + reference.from);
      return actual?.key !== reference.key || actual.to !== from + reference.to;
    })
  ) {
    return "blocked";
  }
  return {
    changes:
      to === state.doc.length
        ? { ...bodyChange, insert: body + suffix }
        : [bodyChange, { from: state.doc.length, insert: suffix }],
    selection: { anchor: from + state.toText(body).length },
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste",
    scrollIntoView: true,
  };
}

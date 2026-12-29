import { documentText } from "./document-text";
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Prec, StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, type Command } from "@codemirror/view";
import {
  footnoteMarkerInIndex,
  scanFootnotes,
  type FootnoteDefinition,
  type FootnoteReference,
} from "./footnote-syntax";
import { scanFrontMatter } from "./front-matter-syntax";
import { scanMarkdownMath } from "./math-syntax";
import { flushActiveTableEdit } from "./table-widget";
import "./footnote-editor.css";

interface Origin {
  key: string;
  position: number;
}

const rememberOrigin = StateEffect.define<Origin>();
const footnotes = StateField.define<{ index: ReturnType<typeof scanFootnotes>; origin?: Origin }>({
  create: (state) => ({ index: scanFootnotes(documentText(state.doc)) }),
  update(value, transaction) {
    if (
      !transaction.docChanged &&
      !transaction.effects.some((effect) => effect.is(rememberOrigin))
    ) {
      return value;
    }
    let origin = value.origin;
    if (origin && transaction.docChanged) {
      origin = { ...origin, position: transaction.changes.mapPos(origin.position, 1) };
    }
    for (const effect of transaction.effects) {
      if (effect.is(rememberOrigin)) origin = effect.value;
    }
    return {
      index: transaction.docChanged ? scanFootnotes(documentText(transaction.newDoc)) : value.index,
      origin,
    };
  },
});

function footnoteState(state: EditorState) {
  return state.field(footnotes, false) ?? { index: scanFootnotes(documentText(state.doc)) };
}

export function documentFootnotes(state: EditorState) {
  return footnoteState(state).index;
}

export function footnoteMarkerAt(state: EditorState, position: number) {
  return footnoteMarkerInIndex(footnoteState(state).index, position);
}

/** Return true when this is footnote syntax, even when the destination is unavailable. */
export function jumpFootnoteAt(view: EditorView, position: number): boolean {
  const { index, origin } = footnoteState(view.state);
  const marker = footnoteMarkerInIndex(index, position);
  if (!marker) return false;
  if (view.compositionStarted || !flushActiveTableEdit()) {
    view.dispatch({ effects: EditorView.announce.of("请完成当前输入后再跳转脚注") });
    return true;
  }
  // Flushing a table may have rebuilt the text before this address.
  const current = footnoteState(view.state);
  const active = footnoteMarkerInIndex(current.index, position);
  if (!active || active.key !== marker.key || active.kind !== marker.kind) return true;
  const definition = current.index.definitions.get(active.key);
  const references = current.index.references.get(active.key) ?? [];
  let target: number | undefined;
  if (active.kind === "reference") {
    target = definition?.from;
  } else if (definition?.from === active.from) {
    const prior =
      origin?.key === active.key
        ? references.find((reference) => reference.from === current.origin?.position)
        : undefined;
    target = (prior ?? references[0])?.from;
  }
  if (target === undefined) {
    view.dispatch({
      effects: EditorView.announce.of(
        active.kind === "reference" ? "尚未找到脚注定义" : "没有可以返回的脚注引用",
      ),
    });
    return true;
  }
  const effects: StateEffect<unknown>[] = [
    EditorView.scrollIntoView(target, { y: "start", yMargin: 24 }),
  ];
  if (active.kind === "reference") {
    effects.push(rememberOrigin.of({ key: active.key, position: active.from }));
  }
  view.dispatch({ selection: { anchor: target }, effects });
  view.focus();
  return true;
}

type Marker = FootnoteReference | FootnoteDefinition;

function markerEnd(marker: Marker) {
  return marker.kind === "definition" ? marker.markerTo : marker.to;
}

class FootnoteWidget extends WidgetType {
  constructor(
    readonly marker: Marker,
    readonly number: number,
    readonly detail: string,
  ) {
    super();
  }

  eq(other: FootnoteWidget) {
    return (
      this.marker.from === other.marker.from &&
      this.marker.key === other.marker.key &&
      this.marker.kind === other.marker.kind &&
      this.number === other.number &&
      this.detail === other.detail
    );
  }

  toDOM(view: EditorView) {
    const { marker, number, detail } = this;
    const reference = marker.kind === "reference";
    const page = view.dom.ownerDocument;
    const root = page.createElement(reference ? "sup" : "span");
    root.className = reference ? "qn-footnote-ref" : "qn-footnote-definition";
    if (!reference) root.append(page.createTextNode(`[${number}] `));
    const button = page.createElement("button");
    button.type = "button";
    button.textContent = reference ? String(number) : "↩";
    button.title = reference ? detail || `跳到脚注 ${number}` : "返回脚注引用";
    button.setAttribute(
      "aria-label",
      reference ? `跳到脚注 ${number}` : `返回脚注 ${number} 的引用`,
    );
    button.addEventListener("click", () => {
      if (!root.isConnected || footnoteMarkerAt(view.state, marker.from)?.key !== marker.key)
        return;
      jumpFootnoteAt(view, marker.from);
    });
    root.append(button);
    return root;
  }
}

function inMarker(state: EditorState, marker: Marker): boolean {
  return (
    !state.readOnly &&
    state.selection.ranges.some(
      (range) => range.empty && range.head > marker.from && range.head < markerEnd(marker),
    )
  );
}

export function footnoteDecorations(
  state: EditorState,
  from: number,
  to: number,
): Range<Decoration>[] {
  const { index } = footnoteState(state);
  const ranges: Range<Decoration>[] = [];
  for (const marker of index.markers) {
    if (marker.from > to) break;
    const end = markerEnd(marker);
    if (end < from || inMarker(state, marker)) continue;
    const number = index.numbers.get(marker.key);
    const definition = index.definitions.get(marker.key);
    const duplicate = marker.kind === "definition" && definition?.from !== marker.from;
    if (number && definition && !duplicate) {
      const detail = definition.body.trim().replace(/\s+/gu, " ").slice(0, 240);
      ranges.push(
        Decoration.replace({ widget: new FootnoteWidget(marker, number, detail) }).range(
          marker.from,
          end,
        ),
      );
    } else if (!definition || duplicate) {
      ranges.push(
        Decoration.mark({
          class: "qn-footnote-unresolved",
          attributes: { title: duplicate ? "重复脚注，使用首次定义" : "尚未找到脚注定义" },
        }).range(marker.from, end),
      );
    }
  }
  return ranges;
}

function literalPlacement(state: EditorState, position: number, source: string) {
  const literal = new Set([
    "FencedCode",
    "CodeBlock",
    "InlineCode",
    "HTMLBlock",
    "HTMLTag",
    "URL",
    "LinkTitle",
    "Table",
  ]);
  let node = syntaxTree(state).resolveInner(position, 1);
  while (node.parent) {
    if (literal.has(node.name) && position < node.to) return true;
    node = node.parent;
  }
  return scanMarkdownMath(source).some((math) => math.from <= position && position < math.to);
}

function endsInOpenFence(state: EditorState): boolean {
  let node = syntaxTree(state).resolveInner(state.doc.length, -1);
  while (node.parent) {
    if (node.name === "FencedCode") return node.getChildren("CodeMark").length === 1;
    node = node.parent;
  }
  return false;
}

/** Insert a linked reference and an editable definition in one undoable change. */
export const insertFootnote: Command = (view) => {
  if (view.state.readOnly || view.compositionStarted || !flushActiveTableEdit()) return false;
  const { state } = view;
  const end = state.doc.length;
  const position = state.selection.main.to;
  const source = documentText(state.doc);
  const frontMatter = scanFrontMatter(source);
  if (frontMatter && position < frontMatter.nextLineFrom) return false;
  const marker = footnoteMarkerAt(state, position);
  if (
    literalPlacement(state, position, source) ||
    (marker && (marker.kind === "definition" || position > marker.from))
  )
    return false;
  if (endsInOpenFence(state)) {
    view.dispatch({ effects: EditorView.announce.of("请先闭合文末代码块再插入脚注") });
    return false;
  }
  const { index } = footnoteState(state);
  let number = 1;
  while (index.definitions.has(String(number)) || index.references.has(String(number))) number += 1;
  const reference = `[^${number}]`;
  const separator =
    position === end || !source.endsWith("\n") ? "\n\n" : source.endsWith("\n\n") ? "" : "\n";
  const definition = separator + reference + ": ";
  const changes =
    position === end
      ? [{ from: end, insert: reference + definition }]
      : [
          { from: position, insert: reference },
          { from: end, insert: definition },
        ];
  view.dispatch({
    changes,
    selection: { anchor: end + reference.length + definition.length },
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
    userEvent: "input.footnote",
  });
  view.focus();
  return true;
};

export const footnoteEditorSupport = [
  footnotes,
  Prec.high(
    keymap.of([
      {
        key: "Alt-Enter",
        run: (view) => jumpFootnoteAt(view, view.state.selection.main.head),
      },
    ]),
  ),
];

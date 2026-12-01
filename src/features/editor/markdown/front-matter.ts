import { isolateHistory } from "@codemirror/commands";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view";
import {
  maxFrontMatterLength,
  scanFrontMatter,
  type FrontMatterSource,
} from "./front-matter-syntax";
import { flushActiveTableEdit } from "./table-widget";
import "./front-matter.css";

function scanSource(state: EditorState) {
  return scanFrontMatter(
    state.doc.sliceString(0, Math.min(state.doc.length, 2 + maxFrontMatterLength)),
  );
}

export const frontMatterSources = StateField.define<FrontMatterSource | null>({
  create: scanSource,
  update(previous, transaction) {
    return transaction.docChanged ? scanSource(transaction.state) : previous;
  },
});

export function frontMatterSource(state: EditorState) {
  const source = state.field(frontMatterSources, false);
  return source === undefined ? scanSource(state) : source;
}

function editSource(view: EditorView, range: FrontMatterSource) {
  view.dispatch({
    selection: { anchor: range.bodyFrom },
    effects: EditorView.scrollIntoView(range.bodyFrom),
  });
  view.focus();
}

class FrontMatterWidget extends WidgetType {
  constructor(
    readonly range: FrontMatterSource,
    readonly editable: boolean,
  ) {
    super();
  }

  eq(other: FrontMatterWidget) {
    return (
      this.editable === other.editable &&
      this.range.to === other.range.to &&
      this.range.bodyFrom === other.range.bodyFrom &&
      this.range.yaml === other.range.yaml
    );
  }

  toDOM(view: EditorView) {
    const page = view.dom.ownerDocument;
    const root = page.createElement("div");
    root.className = "qn-front-matter";
    const details = page.createElement("details");
    const summary = page.createElement("summary");
    summary.textContent = "文档元数据";
    const contents = page.createElement("pre");
    contents.textContent = this.range.yaml;
    details.append(summary, contents);
    details.addEventListener("toggle", () => {
      if (root.isConnected) view.requestMeasure();
    });
    root.append(details);

    if (this.editable) {
      const edit = page.createElement("button");
      edit.type = "button";
      edit.textContent = "编辑";
      edit.setAttribute("aria-label", "编辑文档元数据");
      edit.addEventListener("click", () => {
        if (
          !root.isConnected ||
          view.state.readOnly ||
          view.compositionStarted ||
          !flushActiveTableEdit()
        )
          return;
        const current = frontMatterSource(view.state);
        if (current?.to === this.range.to && current.yaml === this.range.yaml)
          editSource(view, current);
      });
      root.append(edit);
    }
    return root;
  }
}

export function frontMatterDecorations(state: EditorState): Range<Decoration>[] {
  const range = frontMatterSource(state);
  if (!range) return [];
  if (
    !state.readOnly &&
    state.selection.ranges.some(({ head }) => head > range.from && head < range.to)
  )
    return [];
  return [
    Decoration.replace({
      block: true,
      widget: new FrontMatterWidget(range, !state.readOnly),
    }).range(range.from, range.to),
  ];
}

export const insertFrontMatter: Command = (view) => {
  if (view.state.readOnly || view.compositionStarted || !flushActiveTableEdit()) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const existing = frontMatterSource(state);
  if (existing) {
    editSource(view, existing);
    return true;
  }

  const from = state.sliceDoc(0, 1) === "\uFEFF" ? 1 : 0;
  const prefix = "---\ntitle: ";
  const title = "文档标题";
  const separator =
    state.doc.length > from && state.sliceDoc(from, from + 1) !== "\n" ? "\n\n" : "\n";
  const titleFrom = from + prefix.length;
  view.dispatch({
    changes: { from, insert: prefix + title + "\n---" + separator },
    selection: { anchor: titleFrom, head: titleFrom + title.length },
    annotations: isolateHistory.of("full"),
    userEvent: "input.front-matter",
    scrollIntoView: true,
  });
  return true;
};

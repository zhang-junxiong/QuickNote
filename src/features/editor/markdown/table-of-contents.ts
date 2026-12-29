import { documentText } from "./document-text";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view";
import {
  documentHeadingAnchors,
  documentHeadings,
  numberDocumentHeadings,
  type DocumentHeading,
} from "@/features/notes/document-outline";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { jumpEditorToPosition } from "../navigation-position";
import { inlineHeadingTextStart } from "./visible-search-text";
import { flushActiveTableEdit } from "./table-widget";
import { overlapsPreview, previewSources } from "./structured-preview";
import { headingNumberingEnabled } from "./heading-numbering";
import "./table-of-contents.css";

const markerLine = /^ {0,3}\[toc\][ \t]*$/im;
const editMarker = StateEffect.define<number>();
const emptyContents = "添加标题后，目录会自动更新。";

interface Marker {
  from: number;
  to: number;
}

function firstHeadingLevel(headings: DocumentHeading[]) {
  return headings.reduce((minimum, { level }) => Math.min(minimum, level), 6);
}

function scanContents(state: EditorState) {
  const source = documentText(state.doc);
  const markers: Marker[] = [];
  if (!markerLine.test(source)) return { markers, headings: [] };

  const tree = quicknoteMarkdownParser.parse(source);
  const previewBlocks = previewSources(state).blocks;
  let referenceFound = false;
  tree.iterate({
    enter({ name, node }) {
      if (name === "LinkReference") {
        const label = node.getChild("LinkLabel");
        if (
          label &&
          source
            .slice(label.from + 1, label.to - 1)
            .trim()
            .toLowerCase() === "toc"
        ) {
          referenceFound = true;
        }
      }
      if (name !== "Paragraph" || node.parent?.name !== "Document") return;
      const line = state.doc.lineAt(node.from);
      if (
        node.to <= line.to &&
        markerLine.test(line.text) &&
        !overlapsPreview(previewBlocks, line.from, line.to)
      ) {
        markers.push({ from: line.from, to: line.to });
      }
    },
  });

  // In Markdown, a document can explicitly define "[toc]" as a shortcut link.
  if (referenceFound) return { markers: [], headings: [] };
  return { markers, headings: markers.length ? documentHeadings(source) : [] };
}

class ContentsWidget extends WidgetType {
  constructor(
    readonly marker: Marker,
    readonly headings: DocumentHeading[],
    readonly editable: boolean,
    readonly numbers: ReadonlyMap<number, string> | null,
  ) {
    super();
  }

  eq(other: ContentsWidget) {
    return (
      this.editable === other.editable &&
      (this.numbers === null) === (other.numbers === null) &&
      this.marker.from === other.marker.from &&
      this.marker.to === other.marker.to &&
      this.headings.length === other.headings.length &&
      this.headings.every((heading, index) => {
        const next = other.headings[index];
        return (
          heading.position === next?.position &&
          heading.level === next.level &&
          heading.text === next.text
        );
      })
    );
  }

  toDOM(view: EditorView) {
    const document = view.dom.ownerDocument;
    const nav = document.createElement("nav");
    nav.className = "qn-document-contents";
    nav.setAttribute("aria-label", "文档目录");
    const header = document.createElement("div");
    header.className = "qn-document-contents-header";
    header.append("目录");
    nav.append(header);
    const canNavigate = () =>
      nav.isConnected && !view.compositionStarted && flushActiveTableEdit() && nav.isConnected;

    if (this.editable) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "qn-document-contents-edit";
      edit.textContent = "编辑标记";
      edit.title = "显示并编辑目录的 Markdown 标记";
      edit.addEventListener("click", () => {
        if (view.state.readOnly || !canNavigate()) return;
        view.dispatch({
          effects: editMarker.of(this.marker.from),
          selection: { anchor: this.marker.from, head: this.marker.to },
        });
        view.focus();
      });
      header.append(edit);
    }

    if (!this.headings.length) {
      const empty = document.createElement("p");
      empty.textContent = emptyContents;
      nav.append(empty);
      return nav;
    }

    const list = document.createElement("ol");
    const firstLevel = firstHeadingLevel(this.headings);
    for (const heading of this.headings) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const number = this.numbers?.get(heading.position);
      if (number) {
        const prefix = document.createElement("span");
        prefix.className = "qn-contents-number";
        prefix.setAttribute("aria-hidden", "true");
        prefix.style.userSelect = "none";
        prefix.style.fontVariantNumeric = "tabular-nums";
        prefix.textContent = number;
        button.setAttribute("aria-label", `${number} ${heading.text}`);
        button.append(prefix, " ", heading.text);
      } else button.textContent = heading.text;
      button.style.setProperty("--qn-contents-indent", String(heading.level - firstLevel));
      button.addEventListener("click", () => {
        if (!canNavigate()) return;
        const textStart = inlineHeadingTextStart(view.state, heading.position, true);
        jumpEditorToPosition(view, textStart ?? heading.position, true);
      });
      item.append(button);
      list.append(item);
    }
    nav.append(list);
    return nav;
  }
}

function decorateContents(
  state: EditorState,
  data: ReturnType<typeof scanContents>,
  editing: number | null,
) {
  const numbers =
    state.facet(headingNumberingEnabled) && data.markers.length
      ? numberDocumentHeadings(data.headings)
      : null;
  const decorations = Decoration.set(
    data.markers
      .filter(({ from }) => from !== editing)
      .map((marker) =>
        Decoration.replace({
          block: true,
          widget: new ContentsWidget(marker, data.headings, !state.readOnly, numbers),
        }).range(marker.from, marker.to),
      ),
  );
  return { data, editing, decorations };
}

export const tableOfContents = StateField.define<ReturnType<typeof decorateContents>>({
  create: (state) => decorateContents(state, scanContents(state), null),
  update(value, transaction) {
    const state = transaction.state;
    const data = transaction.docChanged ? scanContents(state) : value.data;
    let editing = value.editing === null ? null : transaction.changes.mapPos(value.editing, -1);
    for (const effect of transaction.effects) {
      if (effect.is(editMarker)) editing = effect.value;
    }
    const { from, to } = state.selection.main;
    if (editing === null && transaction.docChanged && transaction.isUserEvent("input.type")) {
      editing = data.markers.find((marker) => from >= marker.from && to <= marker.to)?.from ?? null;
    }
    if (editing !== null) {
      const row = state.doc.lineAt(editing);
      if (state.readOnly || from < row.from || to > row.to) editing = null;
    }
    if (
      !transaction.docChanged &&
      editing === value.editing &&
      state.readOnly === transaction.startState.readOnly &&
      state.facet(headingNumberingEnabled) === transaction.startState.facet(headingNumberingEnabled)
    ) {
      return value;
    }
    return decorateContents(state, data, editing);
  },
  provide: (field) => EditorView.decorations.from(field, ({ decorations }) => decorations),
});

export function contentsForClipboard(state: EditorState, from: number, to: number) {
  const field = state.field(tableOfContents, false);
  if (!field) return null;
  const markers = field.data.markers.filter(
    (marker) => marker.from >= from && marker.to <= to && marker.from !== field.editing,
  );
  if (!markers.length) return null;

  const { headings } = field.data;
  const targets = new Map<number, string>();
  const headingIds = new Map<number, string>();
  if (headings.length) {
    const anchors = documentHeadingAnchors(documentText(state.doc));
    for (const heading of headings) {
      const line = state.doc.lineAt(heading.position);
      if (line.from < from || line.to > to) continue;
      const anchor = anchors.get(heading.position);
      if (anchor) targets.set(heading.position, anchor);
    }
  }
  const first = firstHeadingLevel(headings);
  const nesting: number[] = [];
  const markdownItems = headings.map((heading) => {
    while (nesting.length && nesting[nesting.length - 1]! >= heading.level) nesting.pop();
    const indent = "  ".repeat(nesting.length);
    nesting.push(heading.level);
    const label = heading.text.replace(/[\\`*_{}[\]()#+\-.!|<>&]/g, "\\$&");
    const anchor = targets.get(heading.position);
    return indent + "- " + (anchor ? "[" + label + "](" + anchor + ")" : label);
  });
  const markdown =
    "**目录**\n\n" + (markdownItems.length ? markdownItems.join("\n") : emptyContents);
  const text =
    "目录\n" +
    (headings.length
      ? headings.map(({ text, level }) => "  ".repeat(level - first) + "• " + text).join("\n")
      : emptyContents);

  // The TOC replaces one source line with several lines in the rich clipboard snapshot.
  const extraLines = markdown.split("\n").length - 1;
  const origin = state.doc.lineAt(from).number;
  let markerIndex = 0;
  for (const [position, anchor] of targets) {
    while (markers[markerIndex] && markers[markerIndex]!.to < position) markerIndex += 1;
    const line = state.doc.lineAt(position).number - origin + markerIndex * extraLines;
    headingIds.set(line, decodeURIComponent(anchor.slice(1)));
  }

  return { replacements: markers.map((marker) => ({ ...marker, text, markdown })), headingIds };
}

const blockedInsertionBlocks = new Set([
  "FencedCode",
  "CodeBlock",
  "Table",
  "Blockquote",
  "BulletList",
  "OrderedList",
  "HTMLBlock",
  "LinkReference",
]);

export const insertTableOfContents: Command = (view) => {
  if (view.state.readOnly || view.compositionStarted || !flushActiveTableEdit()) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const position = state.selection.main.to;
  let block = quicknoteMarkdownParser.parse(documentText(state.doc)).resolveInner(position, -1);
  while (block.parent && block.parent.name !== "Document") block = block.parent;
  if (blockedInsertionBlocks.has(block.name)) return false;
  const line = state.doc.lineAt(block.name === "Document" ? position : block.to);
  const blank = !line.text.trim();
  const previousBlank = line.number === 1 || !state.doc.line(line.number - 1).text.trim();
  const nextBlank = line.number < state.doc.lines && !state.doc.line(line.number + 1).text.trim();
  const prefix = blank ? (previousBlank ? "" : "\n") : "\n\n";
  const insert = prefix + "[TOC]" + (nextBlank ? "\n" : "\n\n");
  const start = blank ? line.from : line.to;
  view.dispatch({
    changes: { from: start, to: line.to, insert },
    selection: { anchor: start + insert.length },
    userEvent: "input.toc",
    scrollIntoView: true,
  });
  return true;
};

import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  findClusterBreak,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { findTables } from "./table-model";
import { TableWidget } from "./table-widget";
import { tableLinkReferences } from "./table-inline";
import { ImageWidget } from "./image-widget";
import { resolveEditorMarkdownImage } from "./markdown-image-reference";
import { parseNoteImageTag } from "./note-image";
import { noteImageViewItem } from "./note-image-viewer";
import { CodeHeaderWidget, EmptyFenceWidget } from "./code-block-widget";
import { isLinkNode, isNavigableEditorLink, linkReferences, linkUrlFromNode } from "./link-utils";
import { createListMarkerFormatter } from "./list-marker";
import { tableOfContents } from "./table-of-contents";
import { headingNumberIndex } from "./heading-numbering";
import { adjustHeadingLevels } from "./heading-level";
import { inlineHeadingTextStart } from "./visible-search-text";
import { styledDeletionRange } from "./clear-format";
import { calloutDecorations, readEditorCallouts } from "./callout-editor";
import { frontMatterDecorations, frontMatterSource } from "./front-matter";
import { footnoteDecorations, footnoteMarkerAt } from "./footnote-editor";
import { typographicNodeTags } from "./typographic-syntax";
import { unescapeMarkdown } from "./markdown-readable-text";
import {
  overlapsPreview,
  previewDecorations,
  previewSources,
  structuredPreviewSources,
} from "./structured-preview";

const headingClass: Record<string, string> = {
  ATXHeading1: "cm-md-h1",
  ATXHeading2: "cm-md-h2",
  ATXHeading3: "cm-md-h3",
  ATXHeading4: "cm-md-h4",
  ATXHeading5: "cm-md-h5",
  ATXHeading6: "cm-md-h6",
  SetextHeading1: "cm-md-h1",
  SetextHeading2: "cm-md-h2",
};

const markClass: Record<string, string> = {
  StrongEmphasis: "cm-md-strong",
  Emphasis: "cm-md-em",
  Strikethrough: "cm-md-strike",
  InlineCode: "cm-md-inline-code",
  Highlight: "cm-md-highlight",
  Subscript: "cm-md-subscript",
  Superscript: "cm-md-superscript",
  Underline: "cm-md-underline",
};

const typographyTag: Readonly<Record<string, string | undefined>> = typographicNodeTags;

const lineClass: Record<string, string> = {
  Blockquote: "cm-md-quote",
  FencedCode: "cm-md-codeblock",
  CodeBlock: "cm-md-codeblock",
  HorizontalRule: "cm-md-hr",
};

export interface FenceInfo {
  start: number;
  openLineFrom: number;
  openLineTo: number;
  closeLineFrom: number | null;
  closeLineTo: number | null;
  closeMarkerFrom: number | null;
  firstBodyLine: number;
  lastBodyLine: number;
  complete: boolean;
  lang: string;
  marker: string;
}

function lastCodeLine(doc: Text, to: number): number {
  // At EOF an unterminated fence owns the trailing editable empty line. At
  // any other line boundary the parser's end is exclusive.
  const line = doc.lineAt(to);
  return to < doc.length && to === line.from ? line.number - 1 : line.number;
}

export function scanFences(state: EditorState, from = 0, to = state.doc.length): FenceInfo[] {
  const tree = syntaxTree(state);
  const fences: FenceInfo[] = [];
  const frontMatterEnd = frontMatterSource(state)?.nextLineFrom ?? 0;
  // Include a fence that starts above the viewport without treating its closing marker as an opener.
  tree.iterate({
    from,
    to,
    enter({ name, node }) {
      if (name !== "FencedCode") return;
      if (node.from < frontMatterEnd) return false;
      const [open, close] = node.getChildren("CodeMark");
      if (!open) return false;
      const openLine = state.doc.lineAt(open.from);
      const closeLine = close ? state.doc.lineAt(close.from) : null;
      const info = node.getChild("CodeInfo");
      fences.push({
        start: open.from,
        openLineFrom: openLine.from,
        openLineTo: openLine.to,
        closeLineFrom: closeLine?.from ?? null,
        closeLineTo: closeLine?.to ?? null,
        closeMarkerFrom: close?.from ?? null,
        firstBodyLine: openLine.number + 1,
        lastBodyLine: closeLine ? closeLine.number - 1 : lastCodeLine(state.doc, node.to),
        complete: Boolean(close) || node.to < tree.length || tree.length === state.doc.length,
        lang: info ? state.sliceDoc(info.from, info.to) : "",
        marker: state.sliceDoc(open.from, open.to),
      });
      return false;
    },
  });
  return fences;
}

export interface InlineRenderOptions {
  notePath: string;
  workspaceId?: string | null;
  externalDocumentId?: string | null;
}

/** 只构建 block widget 的装饰集，供 StateField 与单元测试共用。 */
export function buildBlockDecorations(
  state: EditorState,
  from: number,
  to: number,
  notePath = "",
): DecorationSet {
  const blocks = previewSources(state).blocks;
  const ranges: Array<Range<Decoration>> = [
    ...frontMatterDecorations(state),
    ...previewDecorations(state, blocks, from, to),
  ];
  const tables = findTables(state, from, to).filter(
    (table) => !overlapsPreview(blocks, table.start, table.end),
  );
  const referenceStamp = tables.length ? JSON.stringify(tableLinkReferences(state.doc)) : "";
  for (const table of tables) {
    ranges.push(
      Decoration.replace({
        widget: new TableWidget(
          table.start,
          state.sliceDoc(table.start, table.end),
          referenceStamp,
          notePath,
        ),
        block: true,
      }).range(table.start, table.end),
    );
  }
  return Decoration.set(ranges, true);
}

const BLOCK_WINDOW_MARGIN = 5000;
const refreshBlockDecorations = StateEffect.define<{ from: number; to: number }>();

function createBlockField(notePath: string) {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, transaction) {
      const mapped = value.map(transaction.changes);
      for (const effect of transaction.effects) {
        if (effect.is(refreshBlockDecorations)) {
          return buildBlockDecorations(
            transaction.state,
            effect.value.from,
            effect.value.to,
            notePath,
          );
        }
      }
      return mapped;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

function createBlockViewportPlugin() {
  return ViewPlugin.fromClass(
    class {
      private scheduled = false;
      private destroyed = false;
      constructor(private readonly view: EditorView) {
        this.schedule();
      }
      update(update: ViewUpdate) {
        const previewChanged =
          (update.selectionSet || update.state.readOnly !== update.startState.readOnly) &&
          (previewSources(update.state).blocks.length > 0 ||
            Boolean(frontMatterSource(update.state)));
        if (update.docChanged || update.viewportChanged || update.geometryChanged || previewChanged)
          this.schedule();
      }
      destroy() {
        this.destroyed = true;
      }
      private schedule() {
        if (this.scheduled) return;
        this.scheduled = true;
        requestAnimationFrame(() => {
          this.scheduled = false;
          if (this.destroyed || !this.view.dom.isConnected) return;
          const { from, to } = this.view.viewport;
          this.view.dispatch({
            effects: refreshBlockDecorations.of({
              from: Math.max(0, from - BLOCK_WINDOW_MARGIN),
              to: Math.min(this.view.state.doc.length, to + BLOCK_WINDOW_MARGIN),
            }),
          });
        });
      }
    },
  );
}

const listMarkerClass = "cm-md-list-marker";
const hiddenHeadingSyntax = Decoration.replace({});

class ListMarkerWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }

  eq(other: ListMarkerWidget) {
    return this.label === other.label;
  }

  toDOM(view: EditorView) {
    const marker = view.dom.ownerDocument.createElement("span");
    marker.className = listMarkerClass;
    marker.textContent = this.label;
    return marker;
  }

  ignoreEvent() {
    return false;
  }
}

class MarkdownEntityWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: MarkdownEntityWidget) {
    return this.text === other.text;
  }

  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement("span");
    span.textContent = this.text;
    return span;
  }

  ignoreEvent() {
    return false;
  }
}

class PrintPageBreakWidget extends WidgetType {
  toDOM(view: EditorView) {
    const marker = view.dom.ownerDocument.createElement("span");
    marker.className = "cm-md-page-break";
    marker.textContent = "分页符";
    return marker;
  }

  ignoreEvent() {
    return false;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly checked: boolean,
    readonly readOnly: boolean,
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget) {
    return (
      this.from === other.from && this.checked === other.checked && this.readOnly === other.readOnly
    );
  }

  private refresh(input: HTMLInputElement) {
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.setAttribute("aria-label", this.checked ? "标为未完成" : "标为完成");
  }

  toDOM(view: EditorView) {
    const input = view.dom.ownerDocument.createElement("input");
    input.type = "checkbox";
    input.className = "cm-md-task";
    this.refresh(input);
    input.addEventListener("change", () => {
      const { state } = view;
      const position = Number(input.dataset.from);
      const marker = syntaxTree(state).resolveInner(position + 1);
      if (
        !input.isConnected ||
        state.readOnly ||
        view.compositionStarted ||
        marker.name !== "TaskMarker" ||
        marker.from !== position
      ) {
        input.checked = /^\[[xX]\]$/.test(state.sliceDoc(position, position + 3));
        return;
      }
      view.dispatch({
        changes: { from: position + 1, to: position + 2, insert: input.checked ? "x" : " " },
        userEvent: "input.task",
      });
    });
    input.dataset.from = String(this.from);
    return input;
  }

  updateDOM(input: HTMLInputElement) {
    input.dataset.from = String(this.from);
    this.refresh(input);
    return true;
  }
}

/** 构建行内装饰。纯函数，测试可验证 doc 不被修改。 */
export function buildInlineDecorations(
  state: EditorState,
  from: number,
  to: number,
  options: InlineRenderOptions,
): DecorationSet {
  const previews = previewSources(state);
  const structuredBlocks = previews.blocks.filter((range) => range.to >= from && range.from <= to);
  const tables = findTables(state, from, to).filter(
    (table) => !overlapsPreview(structuredBlocks, table.start, table.end),
  );
  const inlineMath = previews.inline.filter(
    (range) =>
      range.to >= from &&
      range.from <= to &&
      !tables.some((table) => table.start < range.to && range.from < table.end),
  );
  const callouts = readEditorCallouts(state, from, to);
  const footnotes = footnoteDecorations(state, from, to).filter(
    (range) => !tables.some((table) => table.start < range.to && range.from < table.end),
  );
  const ranges: Array<Range<Decoration>> = [
    ...previewDecorations(state, inlineMath, from, to),
    ...calloutDecorations(state, from, to, callouts),
    ...footnotes,
  ];
  const seenLines = new Set<string>();
  const fences = scanFences(state, from, to);
  const formatListMarker = createListMarkerFormatter(state.doc);
  const headingNumbers = state.field(headingNumberIndex, false);
  const tree = syntaxTree(state);
  // Keep headings rendered even when a toolbar or outline action places the caret at a boundary.
  const editingCarets = state.readOnly
    ? []
    : state.selection.ranges.filter(
        ({ empty, head }) => empty && inlineHeadingTextStart(state, head) === null,
      );
  const caretTouches = (start: number, end: number) =>
    editingCarets.some(({ head }) => head >= start && head <= end);

  const addLine = (position: number, className: string, attributes?: Record<string, string>) => {
    const line = state.doc.lineAt(position);
    const key = `${line.from}:${className}`;
    if (seenLines.has(key)) return;
    seenLines.add(key);
    ranges.push(Decoration.line({ class: className, attributes }).range(line.from));
  };

  const addLineRange = (start: number, end: number, className: string) => {
    let position = start;
    while (position <= end) {
      const line = state.doc.lineAt(position);
      addLine(line.from, className);
      if (line.to >= end) break;
      position = line.to + 1;
    }
  };

  const viewportFirstLine = state.doc.lineAt(from).number;
  const viewportLastLine = state.doc.lineAt(to).number;
  const addCodeBodyLines = (first: number, last: number) => {
    const start = Math.max(first, viewportFirstLine);
    const end = Math.min(last, viewportLastLine);
    if (start > end) return;
    const digits = Math.max(3, String(last - first + 1).length);
    for (let number = start; number <= end; number += 1) {
      addLine(state.doc.line(number).from, "qn-code-body-line", {
        "data-code-line-number": String(number - first + 1),
        style: `--qn-code-line-digits: ${digits}`,
      });
    }
  };

  const inTable = (position: number) =>
    tables.some((table) => position >= table.start && position <= table.end);

  // 代码块：隐藏围栏字符，保留代码行直接编辑。
  for (const fence of fences) {
    if (structuredBlocks.some((block) => fence.start >= block.from && fence.start <= block.to))
      continue;
    addCodeBodyLines(fence.firstBodyLine, fence.lastBodyLine);
    const editingLanguage =
      !state.readOnly &&
      state.selection.ranges.some(
        ({ from, to, empty }) =>
          !empty && from >= fence.start + fence.marker.length && to <= fence.openLineTo,
      );
    if (
      fence.complete &&
      from <= fence.openLineTo &&
      !editingLanguage &&
      !caretTouches(fence.openLineFrom, fence.openLineTo)
    ) {
      ranges.push(
        Decoration.replace({
          widget: new CodeHeaderWidget(fence.lang, fence.start, state.readOnly),
        }).range(fence.start, fence.openLineTo),
      );
    }
    if (
      fence.closeMarkerFrom !== null &&
      fence.closeLineFrom !== null &&
      fence.closeLineTo !== null &&
      fence.closeLineFrom <= to &&
      from <= fence.closeLineTo &&
      !caretTouches(fence.closeLineFrom, fence.closeLineTo)
    ) {
      ranges.push(
        Decoration.replace({
          widget: new EmptyFenceWidget(),
        }).range(fence.closeMarkerFrom, fence.closeLineTo),
      );
    }
  }

  let headingEnd = -1;
  const hideMarker = (from: number, to: number) =>
    ranges.push((from < headingEnd ? hiddenHeadingSyntax : Decoration.replace({})).range(from, to));
  let references: ReturnType<typeof linkReferences> | undefined;
  tree.iterate({
    from,
    to,
    enter: (node) => {
      const name = node.name;
      if (
        inlineMath.some((formula) => node.from >= formula.from && node.to <= formula.to) ||
        structuredBlocks.some((block) => node.from >= block.from && node.to <= block.to) ||
        callouts.some(({ markerFrom, markerTo }) => node.from >= markerFrom && node.to <= markerTo)
      )
        return false;
      if (name === "Table" || name.startsWith("Table")) return false;
      if (inTable(node.from)) return undefined;
      if (name === "Escape" || name === "Entity") {
        if (state.readOnly || !caretTouches(node.from + 1, node.to - 1)) {
          if (name === "Escape") {
            hideMarker(node.from, node.from + 1);
          } else {
            const source = state.sliceDoc(node.from, node.to);
            const text = unescapeMarkdown(source);
            if (text !== source) {
              ranges.push(
                Decoration.replace({ widget: new MarkdownEntityWidget(text) }).range(
                  node.from,
                  node.to,
                ),
              );
            }
          }
        }
        return false;
      }
      if (name === "PrintPageBreak") {
        if (state.readOnly || !caretTouches(node.from, node.to)) {
          ranges.push(
            Decoration.replace({ widget: new PrintPageBreakWidget() }).range(node.from, node.to),
          );
        }
        return false;
      }
      const heading = headingClass[name];
      if (heading) {
        headingEnd = node.to;
        const number = headingNumbers?.get(node.from);
        addLine(node.from, heading, number ? { "data-qn-heading-number": number } : undefined);
        const [marker, closing] = node.node.getChildren("HeaderMark");
        if (!marker) return;
        if (name.startsWith("Setext")) {
          addLineRange(
            Math.max(from, node.from),
            Math.min(to, state.doc.lineAt(marker.from).from - 1),
            heading,
          );
          hideMarker(marker.from, marker.to);
        } else {
          const body = state.sliceDoc(marker.to, closing?.from ?? node.to);
          const start = marker.to + /^[ \t]*/.exec(body)![0].length;
          hideMarker(marker.from, start);
          if (closing) {
            const end = Math.max(start, closing.from - /[ \t]*$/.exec(body)![0].length);
            hideMarker(end, node.to);
          }
        }
        return undefined;
      }

      if (name === "Image" || name === "QuickNoteImage") {
        if (caretTouches(node.from, node.to)) return false;
        const source = state.sliceDoc(node.from, node.to);
        const image =
          name === "Image" ? resolveEditorMarkdownImage(state, source) : parseNoteImageTag(source);
        const fallback =
          !image && name === "Image"
            ? source.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)$/)
            : null;
        const display =
          image ??
          (fallback && {
            alt: fallback[1]!,
            src: fallback[2]!,
            title: fallback[3] ?? "",
            width: null,
          });
        if (display) {
          let withinLink = false;
          for (let parent = node.node.parent; parent; parent = parent.parent) {
            if (parent.name !== "Link" && parent.name !== "Image") continue;
            withinLink = true;
            break;
          }
          const item =
            image &&
            noteImageViewItem(
              image,
              node.from,
              options.notePath,
              options.workspaceId ?? null,
              options.externalDocumentId ?? null,
            );
          const external = options.externalDocumentId != null;
          ranges.push(
            Decoration.replace({
              widget: new ImageWidget(
                display,
                options.notePath,
                node.from,
                node.to,
                Boolean(
                  image &&
                  options.notePath &&
                  !state.readOnly &&
                  !withinLink &&
                  (!external || item),
                ),
                options.workspaceId ?? null,
                Boolean(item),
                Boolean(item) && !state.readOnly && !external,
                external ? (item?.url ?? null) : undefined,
              ),
            }).range(node.from, node.to),
          );
          return false;
        }
        return undefined;
      }

      if (
        isLinkNode(name) ||
        (name === "URL" && /^Paragraph$/.test(node.node.parent?.name ?? ""))
      ) {
        if (footnoteMarkerAt(state, node.from)) return false;
        if (name === "Link" && !node.node.getChild("URL")) {
          references ??= linkReferences(state, tree);
        }
        const url = linkUrlFromNode(state, node.node, references);
        if (!url) return;
        const safe = isNavigableEditorLink(options.notePath, url);
        ranges.push(
          Decoration.mark({
            class: safe ? "cm-md-link" : "cm-md-link cm-md-link-danger",
            attributes: safe ? { "data-href": url } : { title: url, "data-href": url },
          }).range(node.from, node.to),
        );
        if (!caretTouches(node.from, node.to)) {
          let child = node.node.firstChild;
          while (child) {
            if (
              child.name === "LinkMark" ||
              (name === "Link" && ["URL", "LinkTitle", "LinkLabel"].includes(child.name))
            ) {
              hideMarker(child.from, child.to);
            }
            child = child.nextSibling;
          }
        }
        return undefined;
      }

      if (name === "QuoteMark") {
        const line = state.doc.lineAt(node.from);
        if (!caretTouches(line.from, line.to)) {
          let end = node.to;
          if (state.sliceDoc(end, end + 1) === " ") end += 1;
          ranges.push(Decoration.replace({}).range(node.from, end));
        }
        return undefined;
      }

      if (name === "ListMark") {
        const label = formatListMarker(node.node);
        if (label !== null && !caretTouches(node.from, node.to)) {
          const decoration =
            label === state.sliceDoc(node.from, node.to)
              ? Decoration.mark({ class: listMarkerClass })
              : Decoration.replace({ widget: new ListMarkerWidget(label) });
          ranges.push(decoration.range(node.from, node.to));
        }
        return undefined;
      }

      if (name === "TaskMarker") {
        const checked = /^\[[xX]\]$/.test(state.sliceDoc(node.from, node.to));
        const widget = new TaskCheckboxWidget(node.from, checked, state.readOnly);
        ranges.push(Decoration.replace({ widget }).range(node.from, node.to));
        return undefined;
      }

      const mark = markClass[name];
      if (mark) {
        ranges.push(
          Decoration.mark({ class: mark, tagName: typographyTag[name] }).range(node.from, node.to),
        );
        return undefined;
      }

      if (
        name === "EmphasisMark" ||
        name === "CodeMark" ||
        name === "StrikethroughMark" ||
        name === "TypographicMark" ||
        name === "TypographicEscape"
      ) {
        const parent = node.node.parent;
        if (parent && parent.name !== "FencedCode" && !caretTouches(parent.from, parent.to)) {
          hideMarker(node.from, node.to);
        }
        return undefined;
      }

      const className = lineClass[name];
      if (className) {
        addLineRange(Math.max(node.from, from), Math.min(node.to, to), className);
      }
      if (name === "CodeBlock") {
        addCodeBodyLines(state.doc.lineAt(node.from).number, lastCodeLine(state.doc, node.to));
      }
      return undefined;
    },
  });

  return Decoration.set(ranges, true);
}

function createInlinePlugin(options: InlineRenderOptions) {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations = Decoration.none;
      headingMarkers = Decoration.none;
      constructor(view: EditorView) {
        this.render(view);
      }
      private render(view: EditorView) {
        this.decorations = buildInlineDecorations(
          view.state,
          view.viewport.from,
          view.viewport.to,
          options,
        );
        this.headingMarkers = this.decorations.update({
          filter: (_a, _b, d) => d === hiddenHeadingSyntax,
        });
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.state.readOnly !== update.startState.readOnly ||
          update.startState.field(headingNumberIndex, false) !==
            update.state.field(headingNumberIndex, false) ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.render(update.view);
        }
      }
    },
    { decorations: (view) => view.decorations },
  );
  // At the first visible character, the hidden heading prefix and opening bold marks
  // occupy the same screen position. Keep Backspace from splitting a formatting pair.
  function atHeadingStart(view: EditorView, backspace: boolean) {
    const { state } = view;
    const range = state.selection.main;
    if (!range.empty || state.selection.ranges.length !== 1 || view.compositionStarted)
      return false;
    const line = state.doc.lineAt(range.head);
    const start = inlineHeadingTextStart(state, range.head);
    if (start === null || start <= line.from || range.head > start) return false;
    if (backspace) {
      if (state.readOnly) return false;
      const changes = adjustHeadingLevels(state, [line.number], { level: 0 });
      if (changes.length) view.dispatch({ changes, userEvent: "delete.backward" });
    } else if (line.number > 1) {
      view.dispatch({
        selection: EditorSelection.cursor(state.doc.line(line.number - 1).to),
        scrollIntoView: true,
        userEvent: "select",
      });
    }
    return true;
  }
  // A deletion next to an invisible delimiter should reach the adjacent visible character.
  function deleteHeadingCharacter(view: EditorView, forward: boolean) {
    const { state } = view;
    const range = state.selection.main;
    const markers = view.plugin(plugin)?.headingMarkers;
    if (
      !markers?.size ||
      !range.empty ||
      state.selection.ranges.length !== 1 ||
      state.readOnly ||
      view.compositionStarted
    )
      return false;
    const line = state.doc.lineAt(range.head);
    const skip = (pos: number, right: boolean) => {
      while (right ? pos < line.to : pos > line.from) {
        const ch = right ? pos : pos - 1;
        const previous = pos;
        markers.between(ch, ch + 1, (from, to) => {
          if (from <= ch && ch < to) pos = right ? to : from;
        });
        if (previous === pos) break;
      }
      return pos;
    };
    const edge = skip(range.head, forward);
    const next = line.from + findClusterBreak(line.text, edge - line.from, forward);
    if (edge === next) return edge !== range.head;
    const from = Math.min(edge, next);
    const to = Math.max(edge, next);
    // Keep normal deletion except at a hidden marker or the final glyph in a formatted span.
    if (edge === range.head && (skip(from, false) === from || skip(to, true) === to)) return false;
    const changes = styledDeletionRange(state.doc.toString(), syntaxTree(state), { from, to });
    view.dispatch({ changes, userEvent: forward ? "delete.forward" : "delete.backward" });
    return true;
  }
  return [
    plugin,
    EditorView.atomicRanges.of((view) => view.plugin(plugin)?.headingMarkers ?? Decoration.none),
    Prec.high(
      keymap.of([
        { key: "ArrowLeft", run: (view) => atHeadingStart(view, false) },
        {
          key: "Backspace",
          run: (view) => atHeadingStart(view, true) || deleteHeadingCharacter(view, false),
        },
        { key: "Delete", run: (view) => deleteHeadingCharacter(view, true) },
      ]),
    ),
  ];
}

export function createInlineRenderExtension(options: InlineRenderOptions) {
  return [
    structuredPreviewSources,
    createBlockField(options.notePath),
    createBlockViewportPlugin(),
    headingNumberIndex,
    createInlinePlugin(options),
    tableOfContents,
  ];
}

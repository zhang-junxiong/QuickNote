import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { findTables } from "./table-model";
import { TableWidget } from "./table-widget";
import { ImageWidget } from "./image-widget";
import { CodeHeaderWidget, EmptyFenceWidget } from "./code-block-widget";
import { isSafeExternalUrl } from "./link-utils";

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
  TaskMarker: "cm-md-task",
};

const lineClass: Record<string, string> = {
  Blockquote: "cm-md-quote",
  FencedCode: "cm-md-codeblock",
  CodeBlock: "cm-md-codeblock",
  HorizontalRule: "cm-md-hr",
};

export interface FenceInfo {
  start: number;
  end: number;
  openLineFrom: number;
  openLineTo: number;
  closeLineFrom: number | null;
  closeLineTo: number | null;
  lang: string;
  code: string;
  marker: string;
}

export function scanFences(state: EditorState, from = 0, to = state.doc.length): FenceInfo[] {
  const fences: FenceInfo[] = [];
  let number = state.doc.lineAt(Math.max(0, Math.min(from, state.doc.length))).number;
  while (number <= state.doc.lines) {
    const line = state.doc.line(number);
    if (line.from > to) break;
    const open = line.text.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (!open) {
      number += 1;
      continue;
    }
    const marker = open[2] ?? "```";
    const fenceChar = marker[0] ?? "`";
    let closeNumber = -1;
    for (
      let candidateNumber = number + 1;
      candidateNumber <= state.doc.lines;
      candidateNumber += 1
    ) {
      const candidate = state.doc.line(candidateNumber).text.match(/^\s*(`{3,}|~{3,})\s*$/);
      const candidateMarker = candidate?.[1] ?? "";
      if (
        candidate &&
        candidateMarker[0] === fenceChar &&
        candidateMarker.length >= marker.length
      ) {
        closeNumber = candidateNumber;
        break;
      }
    }
    const lastNumber = closeNumber === -1 ? state.doc.lines : closeNumber;
    const codeLines: string[] = [];
    for (let codeNumber = number + 1; codeNumber < lastNumber; codeNumber += 1) {
      codeLines.push(state.doc.line(codeNumber).text);
    }
    const closeLine = closeNumber === -1 ? null : state.doc.line(closeNumber);
    fences.push({
      start: line.from,
      end: state.doc.line(lastNumber).to,
      openLineFrom: line.from,
      openLineTo: line.to,
      closeLineFrom: closeLine?.from ?? null,
      closeLineTo: closeLine?.to ?? null,
      lang: (open[3] ?? "").trim(),
      code: codeLines.join("\n"),
      marker,
    });
    number = lastNumber + 1;
  }
  return fences;
}

export interface InlineRenderOptions {
  notePath: string;
}

/** 只构建 block widget 的装饰集，供 StateField 与单元测试共用。 */
export function buildBlockDecorations(state: EditorState, from: number, to: number): DecorationSet {
  const ranges: Array<Range<Decoration>> = [];
  for (const table of findTables(state, from, to)) {
    ranges.push(
      Decoration.replace({
        widget: new TableWidget(table.start, state.sliceDoc(table.start, table.end)),
        block: true,
      }).range(table.start, table.end),
    );
  }
  return Decoration.set(ranges, true);
}

const BLOCK_WINDOW_MARGIN = 5000;
const refreshBlockDecorations = StateEffect.define<{ from: number; to: number }>();

function createBlockField() {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, transaction) {
      const mapped = value.map(transaction.changes);
      for (const effect of transaction.effects) {
        if (effect.is(refreshBlockDecorations)) {
          return buildBlockDecorations(transaction.state, effect.value.from, effect.value.to);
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
        if (update.docChanged || update.viewportChanged || update.geometryChanged) this.schedule();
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

function imageMatch(text: string) {
  return text.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)$/);
}

/** 构建行内装饰。纯函数，测试可验证 doc 不被修改。 */
export function buildInlineDecorations(
  state: EditorState,
  from: number,
  to: number,
  options: InlineRenderOptions,
): DecorationSet {
  const ranges: Array<Range<Decoration>> = [];
  const seenLines = new Set<string>();
  const tables = findTables(state, from, to);
  const fences = scanFences(state, from, to);
  const selectionTouches = (start: number, end: number) =>
    state.selection.ranges.some((range) => range.from <= end && range.to >= start);

  const addLine = (position: number, className: string) => {
    const line = state.doc.lineAt(position);
    const key = `${line.from}:${className}`;
    if (seenLines.has(key)) return;
    seenLines.add(key);
    ranges.push(Decoration.line({ class: className }).range(line.from));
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

  const inTable = (position: number) =>
    tables.some((table) => position >= table.start && position <= table.end);

  // 代码块：隐藏围栏字符，保留代码行直接编辑。
  for (const fence of fences) {
    addLineRange(fence.openLineFrom, fence.closeLineTo ?? fence.end, "cm-md-codeblock");
    const openLine = state.doc.lineAt(fence.openLineFrom);
    if (!selectionTouches(openLine.from, openLine.to)) {
      ranges.push(
        Decoration.replace({
          widget: new CodeHeaderWidget(fence.lang, fence.code, fence.start),
        }).range(openLine.from, openLine.to),
      );
    }
    if (fence.closeLineFrom !== null && fence.closeLineTo !== null) {
      const closeLine = state.doc.lineAt(fence.closeLineFrom);
      if (!selectionTouches(closeLine.from, closeLine.to)) {
        ranges.push(
          Decoration.replace({
            widget: new EmptyFenceWidget(),
          }).range(closeLine.from, closeLine.to),
        );
      }
    }
  }

  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const name = node.name;
      if (name === "Table" || name.startsWith("Table")) return false;
      if (inTable(node.from)) return undefined;
      const heading = headingClass[name];
      if (heading) {
        addLine(node.from, heading);
        const line = state.doc.lineAt(node.from);
        if (name.startsWith("ATX")) {
          if (!selectionTouches(line.from, line.to)) {
            const match = line.text.match(/^(#{1,6})(\s+)/);
            if (match) {
              ranges.push(
                Decoration.replace({}).range(line.from, line.from + (match[0]?.length ?? 0)),
              );
            }
          }
        } else if (line.number < state.doc.lines) {
          const underline = state.doc.line(line.number + 1);
          if (!selectionTouches(node.from, node.to)) {
            ranges.push(Decoration.replace({}).range(underline.from, underline.to));
          }
        }
        return undefined;
      }

      if (name === "Image") {
        if (selectionTouches(node.from, node.to)) return false;
        const match = imageMatch(state.sliceDoc(node.from, node.to));
        if (match) {
          ranges.push(
            Decoration.replace({
              widget: new ImageWidget(
                match[1] ?? "",
                match[2] ?? "",
                match[3] ?? "",
                options.notePath,
                node.from,
              ),
            }).range(node.from, node.to),
          );
          return false;
        }
        return undefined;
      }

      if (name === "Link") {
        const urlNode = node.node.getChild("URL");
        if (!urlNode) return;
        let url = state.sliceDoc(urlNode.from, urlNode.to).trim();
        if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1);
        if (!url) return;
        const safe = isSafeExternalUrl(url);
        ranges.push(
          Decoration.mark({
            class: safe ? "cm-md-link" : "cm-md-link cm-md-link-danger",
            attributes: { title: url, "data-href": url },
          }).range(node.from, node.to),
        );
        if (!selectionTouches(node.from, node.to)) {
          let child = node.node.firstChild;
          while (child) {
            if (child.name === "LinkMark" || child.name === "URL" || child.name === "LinkTitle") {
              ranges.push(Decoration.replace({}).range(child.from, child.to));
            }
            child = child.nextSibling;
          }
        }
        return undefined;
      }

      if (name === "QuoteMark") {
        const line = state.doc.lineAt(node.from);
        if (!selectionTouches(line.from, line.to)) {
          let end = node.to;
          if (state.sliceDoc(end, end + 1) === " ") end += 1;
          ranges.push(Decoration.replace({}).range(node.from, end));
        }
        return undefined;
      }

      const mark = markClass[name];
      if (mark) {
        ranges.push(Decoration.mark({ class: mark }).range(node.from, node.to));
        return undefined;
      }

      if (name === "EmphasisMark" || name === "CodeMark" || name === "StrikethroughMark") {
        const parent = node.node.parent;
        if (parent && !selectionTouches(parent.from, parent.to)) {
          ranges.push(Decoration.replace({}).range(node.from, node.to));
        }
        return undefined;
      }

      const className = lineClass[name];
      if (className) {
        addLineRange(node.from, Math.min(node.to, to), className);
      }
      return undefined;
    },
  });

  return Decoration.set(ranges, true);
}

function createInlinePlugin(options: InlineRenderOptions) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildInlineDecorations(
          view.state,
          view.viewport.from,
          view.viewport.to,
          options,
        );
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = buildInlineDecorations(
            update.view.state,
            update.view.viewport.from,
            update.view.viewport.to,
            options,
          );
        }
      }
    },
    { decorations: (view) => view.decorations },
  );
}

export function createInlineRenderExtension(options: InlineRenderOptions) {
  return [createBlockField(), createBlockViewportPlugin(), createInlinePlugin(options)];
}

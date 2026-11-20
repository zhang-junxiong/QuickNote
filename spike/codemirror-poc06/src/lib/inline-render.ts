import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { findTables, tableToMarkdown } from "./table-model";
import { TableWidget } from "./table-widget";
import { ImageWidget } from "./image-widget";
import { CodeBlockWidget } from "./code-block-widget";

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
  Link: "cm-md-link",
  URL: "cm-md-url",
  TaskMarker: "cm-md-task",
};

const lineClass: Record<string, string> = {
  Blockquote: "cm-md-quote",
  FencedCode: "cm-md-codeblock",
  CodeBlock: "cm-md-codeblock",
  Table: "cm-md-table",
  TableHeader: "cm-md-table-head",
  TableRow: "cm-md-table-row",
  HorizontalRule: "cm-md-hr",
};

interface FenceInfo {
  start: number;
  end: number;
  lang: string;
  code: string;
}

/** 逐行扫描围栏代码块，供 StateField 构建 block widget；不做语法树全量解析。 */
function scanFences(state: EditorState, from = 0, to = state.doc.length): FenceInfo[] {
  const fences: FenceInfo[] = [];
  let number = state.doc.lineAt(Math.max(0, from)).number;
  while (number <= state.doc.lines) {
    const line = state.doc.line(number);
    if (line.from > to) break;
    const open = line.text.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (!open) {
      number += 1;
      continue;
    }
    const marker = open[2];
    const fenceChar = marker[0];
    const minLength = marker.length;
    let closeNumber = -1;
    for (let n = number + 1; n <= state.doc.lines; n += 1) {
      const candidate = state.doc.line(n).text.match(/^(\s*)(`{3,}|~{3,})\s*$/);
      if (candidate && candidate[2][0] === fenceChar && candidate[2].length >= minLength) {
        closeNumber = n;
        break;
      }
    }
    const lastNumber = closeNumber === -1 ? state.doc.lines : closeNumber;
    const codeLines: string[] = [];
    for (let n = number + 1; n < lastNumber; n += 1) {
      codeLines.push(state.doc.line(n).text);
    }
    fences.push({
      start: line.from,
      end: state.doc.line(lastNumber).to,
      lang: open[3].trim(),
      code: codeLines.join("\n"),
    });
    number = lastNumber + 1;
  }
  return fences;
}

/**
 * Block 装饰只能由 StateField 提供（CM6 约束）。
 * 只构建视口附近窗口内的 block widget，避免 1MB 文档每次输入全量重算。
 */
function buildBlockDecorations(state: EditorState, from: number, to: number): DecorationSet {
  const ranges: Array<Range<Decoration>> = [];
  for (const table of findTables(state, from, to)) {
    ranges.push(
      Decoration.widget({
        widget: new TableWidget(table.start, tableToMarkdown(table)),
        block: true,
        side: 1,
      }).range(table.end),
    );
  }
  for (const fence of scanFences(state, from, to)) {
    ranges.push(
      Decoration.widget({
        widget: new CodeBlockWidget(fence.lang, fence.code, fence.start),
        block: true,
        side: -1,
      }).range(fence.start),
    );
  }
  return Decoration.set(ranges, true);
}

const BLOCK_WINDOW_MARGIN = 5000;

const refreshBlockDecorations = StateEffect.define<{ from: number; to: number }>();

export const blockRenderField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    const mapped = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(refreshBlockDecorations)) {
        return buildBlockDecorations(tr.state, effect.value.from, effect.value.to);
      }
    }
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const blockViewportPlugin = ViewPlugin.fromClass(
  class {
    private scheduled = false;
    private destroyed = false;
    constructor(private readonly view: EditorView) {
      this.schedule();
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.schedule();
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

function buildInlineDecorations(view: EditorView): DecorationSet {
  const ranges: Array<Range<Decoration>> = [];
  const seenLines = new Set<string>();
  const { from, to } = view.viewport;
  const state = view.state;
  const selectionTouches = (start: number, end: number) =>
    state.selection.ranges.some((range) => range.from <= end && range.to >= start);

  const addLine = (pos: number, cls: string) => {
    const line = state.doc.lineAt(pos);
    const key = `${line.from}:${cls}`;
    if (seenLines.has(key)) return;
    seenLines.add(key);
    ranges.push(Decoration.line({ class: cls }).range(line.from));
  };

  // 表格源码行样式（block widget 在 StateField 中提供）
  for (const table of findTables(state, from, to)) {
    for (let pos = table.start; pos <= table.end; ) {
      const line = state.doc.lineAt(pos);
      addLine(line.from, "cm-md-table");
      if (line.to >= table.end) break;
      pos = line.to + 1;
    }
  }

  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const name = node.name;
      if (headingClass[name]) {
        addLine(node.from, headingClass[name]);
        return;
      }
      if (name === "Image") {
        if (selectionTouches(node.from, node.to)) return false;
        const text = state.sliceDoc(node.from, node.to);
        const match = text.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
        if (match) {
          ranges.push(
            Decoration.replace({
              widget: new ImageWidget(match[1], match[2], match[3] ?? ""),
            }).range(node.from, node.to),
          );
          return false;
        }
        return;
      }
      if (name === "FencedCode") {
        const end = Math.min(node.to, to);
        let pos = node.from;
        while (pos <= end) {
          const line = state.doc.lineAt(pos);
          addLine(line.from, "cm-md-codeblock");
          if (line.to >= end) break;
          pos = line.to + 1;
        }
        return;
      }
      if (lineClass[name]) {
        const end = Math.min(node.to, to);
        let pos = node.from;
        while (pos <= end) {
          const line = state.doc.lineAt(pos);
          addLine(line.from, lineClass[name]);
          if (line.to >= end) break;
          pos = line.to + 1;
        }
        return;
      }
      if (name === "EmphasisMark" || name === "CodeMark" || name === "StrikethroughMark") {
        const parent = node.node.parent;
        if (parent && !selectionTouches(parent.from, parent.to)) {
          ranges.push(Decoration.replace({}).range(node.from, node.to));
        }
        return;
      }
      if (markClass[name]) {
        ranges.push(Decoration.mark({ class: markClass[name] }).range(node.from, node.to));
      }
    },
  });

  return Decoration.set(ranges, true);
}

const inlineRenderPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildInlineDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = buildInlineDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export const inlineRenderExtension = [blockRenderField, blockViewportPlugin, inlineRenderPlugin];

export function docString(state: EditorState): string {
  return state.doc.toString();
}

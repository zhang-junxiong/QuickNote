import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";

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

function buildDecorations(view: EditorView): DecorationSet {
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

  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const name = node.name;
      if (headingClass[name]) {
        addLine(node.from, headingClass[name]);
        return;
      }
      if (lineClass[name]) {
        // 代码块/表格/引用按行加背景或边框，不修改任何字符
        const end = Math.min(node.to, to);
        let pos = node.from;
        while (pos <= end) {
          addLine(pos, lineClass[name]);
          const line = state.doc.lineAt(pos);
          if (line.to >= end || line.to === line.from) break;
          pos = line.to + 1;
        }
        return;
      }
      if (name === "EmphasisMark" || name === "CodeMark" || name === "StrikethroughMark") {
        // 光标不在该节点内时隐藏标记，行为类似 Typora；仅影响显示，不修改 doc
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

export const inlineRenderExtension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

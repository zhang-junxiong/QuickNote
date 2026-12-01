import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { calloutLabels, type CalloutKind } from "./callouts";
import { overlapsPreview, previewSources } from "./structured-preview";
import { flushActiveTableEdit, tableCellAt } from "./table-widget";
import { frontMatterSource } from "./front-matter";
import { PRINT_PAGE_BREAK } from "./page-break-syntax";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./paragraph-placement";

const literalBlocks = ["FencedCode", "CodeBlock", "HTMLBlock", "LinkReference", "Table"];
const blockedBlocks = new Set([...literalBlocks, "Blockquote", "BulletList", "OrderedList"]);
const blockedInline = new Set([...literalBlocks, "InlineCode", "Image", "Link", "Autolink"]);

function topBlock(
  state: EditorState,
  position: number,
  side: -1 | 1 = -1,
  tree = syntaxTree(state),
) {
  let block = tree.resolveInner(position, side);
  while (block.parent && block.parent.name !== "Document") block = block.parent;
  return block;
}

function inPreview(state: EditorState, from: number, to: number) {
  const { inline, blocks } = previewSources(state);
  const header = frontMatterSource(state);
  return (
    (header !== null && from <= header.to) ||
    overlapsPreview(inline, from, to) ||
    overlapsPreview(blocks, from, to)
  );
}

export const insertInlineFormula: Command = (view) => {
  if (view.state.readOnly || view.compositionStarted || !flushActiveTableEdit()) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const { from, to } = state.selection.main;
  if (inPreview(state, from, to)) return false;
  for (let node = syntaxTree(state).resolveInner(from, 1); node.parent; node = node.parent) {
    if (blockedInline.has(node.name)) return false;
  }
  const formula = state.sliceDoc(from, to) || "x^2";
  if (/[\r\n$]/.test(formula) || formula.trim() !== formula) return false;

  view.dispatch({
    changes: { from, to, insert: "$" + formula + "$" },
    selection: { anchor: from + 1, head: from + 1 + formula.length },
    annotations: isolateHistory.of("full"),
    userEvent: "input.formula",
    scrollIntoView: true,
  });
  return true;
};

function blockInsertionTarget(view: EditorView) {
  const { state } = view;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    state.selection.ranges.length !== 1
  )
    return null;
  const { from, to } = state.selection.main;
  const block = topBlock(state, to);
  if (blockedBlocks.has(block.name) || inPreview(state, from, to)) return null;
  const line = state.doc.lineAt(block.name === "Document" ? to : block.to);
  return { state, block, line };
}

function insertBlock(opener: string, source: string, closer = "", bodyPrefix = ""): Command {
  return (view) => {
    if (view.state.readOnly || view.compositionStarted || !flushActiveTableEdit()) return false;
    const target = blockInsertionTarget(view);
    if (!target) return false;
    const { state, line } = target;
    const blank = !line.text.trim();
    const previousBlank = line.number === 1 || !state.doc.line(line.number - 1).text.trim();
    const nextBlank = line.number < state.doc.lines && !state.doc.line(line.number + 1).text.trim();
    const startsWithBom = line.from === 0 && line.text.startsWith("\uFEFF");
    const prefix = !blank || startsWithBom ? "\n\n" : previousBlank ? "" : "\n";
    const start = blank ? line.from + Number(startsWithBom) : line.to;
    const header = prefix + opener + "\n" + bodyPrefix;
    const ending = (closer ? "\n" + closer : "") + (nextBlank ? "\n" : "\n\n");
    const bodyStart = start + header.length;
    view.dispatch({
      changes: {
        from: start,
        to: line.to,
        insert: header + source + ending,
      },
      selection: { anchor: bodyStart, head: bodyStart + source.length },
      annotations: isolateHistory.of("full"),
      userEvent: "input.preview-block",
      scrollIntoView: true,
    });
    return true;
  };
}

export const insertFormulaBlock = insertBlock("$$", "\\frac{a}{b}", "$$");

export function canInsertCallout(view: EditorView): boolean {
  if (!view.dom.isConnected || tableCellAt(view.root.activeElement)) return false;
  const target = blockInsertionTarget(view);
  if (!target) return false;
  const { state, block } = target;
  const { from, to } = state.selection.main;
  if (
    isParagraphMetadataAt(state.doc, from) ||
    isOpenDisplayMathBefore(state.doc, syntaxTree(state), from)
  )
    return false;
  const first = topBlock(state, from, 1);
  if (from === to) {
    if (blockedBlocks.has(first.name) && first.from <= from && from < first.to) return false;
    const previews = previewSources(state);
    return ![...previews.blocks, ...previews.inline].some(
      (range) => range.from <= from && from < range.to,
    );
  }
  return first.name === block.name && first.from === block.from && first.to === block.to;
}

export function insertCalloutBlock(view: EditorView, kind: CalloutKind = "note"): boolean {
  if (!Object.hasOwn(calloutLabels, kind) || !canInsertCallout(view)) return false;
  return insertBlock(`> [!${kind.toUpperCase()}]`, "提示内容", "", "> ")(view);
}

export const insertMermaidBlock = insertBlock(
  "```mermaid",
  "flowchart TD\n  A[开始] --> B[结束]",
  "```",
);

export const insertPrintPageBreak: Command = (view) => {
  if (
    view.state.readOnly ||
    view.compositionStarted ||
    tableCellAt(view.root.activeElement) ||
    !flushActiveTableEdit(view, false)
  )
    return false;

  const { state } = view;
  const { doc, selection } = state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;
  const position = selection.main.head;
  if (inPreview(state, position, position)) return false;
  const tree = ensureSyntaxTree(state, doc.length, 40);
  if (!tree) return false;
  const before = topBlock(state, position, -1, tree);
  const after = topBlock(state, position, 1, tree);
  if ([before, after].some(({ name }) => blockedBlocks.has(name) || name === "PrintPageBreak"))
    return false;
  const block = before.name === "Document" ? after : before;
  const line = doc.lineAt(block.name === "Document" ? position : block.to);
  const blank = !line.text.trim();
  const previousBlank = line.number === 1 || !doc.line(line.number - 1).text.trim();
  const startsWithBom = blank && line.from === 0 && line.text.startsWith("\uFEFF");
  const prefix = !blank || startsWithBom ? "\n\n" : previousBlank ? "" : "\n";
  const start = blank ? line.from + Number(startsWithBom) : line.to;
  let suffix = "\n\n";
  let advance = 0;
  if (line.number < doc.lines) {
    const next = doc.line(line.number + 1);
    // Reuse available blank separators and put the caret after them so that
    // typing cannot attach prose directly to the HTML marker.
    if (blank) {
      suffix = "\n";
      advance = line.to - start + 1;
    } else if (next.number < doc.lines && !next.text.trim()) {
      suffix = "";
      advance = next.to - start + 1;
    } else {
      suffix = "\n";
      advance = 1;
    }
  }
  const insert = prefix + PRINT_PAGE_BREAK + suffix;
  view.dispatch({
    changes: { from: start, insert },
    selection: { anchor: start + insert.length + advance },
    annotations: isolateHistory.of("full"),
    userEvent: "input.pageBreak",
    scrollIntoView: true,
  });
  return true;
};

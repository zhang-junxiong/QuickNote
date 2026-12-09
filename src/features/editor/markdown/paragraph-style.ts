import { isolateHistory } from "@codemirror/commands";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { ChangeSpec, EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { documentFootnotes } from "./footnote-editor";
import { listStyleChanges, selectedLineNumbers } from "./editing-shortcuts";
import { adjustHeadingLevels } from "./heading-level";
import { frontMatterSource } from "./front-matter";
import { previewSources } from "./structured-preview";

export const paragraphStyles = [
  { id: "body", label: "正文", shortcut: "Ctrl+0" },
  ...Array.from({ length: 6 }, (_, i) => ({
    id: "h" + (i + 1),
    label: "标题 " + (i + 1),
    shortcut: "Ctrl+" + (i + 1),
  })),
  { id: "ordered", label: "有序列表", shortcut: "Ctrl+Shift+[" },
  { id: "bullet", label: "无序列表", shortcut: "Ctrl+Shift+]" },
];

export type ParagraphStyle = { id: string; label: string };
const protectedBlocks: Record<string, string> = {
  FencedCode: "代码块",
  CodeBlock: "代码块",
  Table: "表格",
  Blockquote: "引用",
  HTMLBlock: "HTML 区块",
  LinkReference: "链接定义",
  HorizontalRule: "分隔线",
};
const block = (label: string): ParagraphStyle => ({ id: "protected", label });
const isList = (id: string) => id === "ordered" || id === "bullet";

// Inline editing already knows the display blocks. Source mode shares the same
// result across caret moves, including in a multi-line selection.
type ProtectedRange = { from: number; to: number; label: string };
const blockCache = new WeakMap<Text, ProtectedRange[]>();
function protectedRanges(state: EditorState) {
  const cached = blockCache.get(state.doc);
  if (cached) return cached;
  const ranges: ProtectedRange[] = [];
  const meta = frontMatterSource(state);
  if (meta) ranges.push({ from: meta.from, to: meta.to, label: "文档属性" });
  for (const r of previewSources(state).blocks) {
    ranges.push({ from: r.from, to: r.to, label: r.kind === "math" ? "公式块" : "图表" });
  }
  for (const def of documentFootnotes(state).definitionList) {
    ranges.push({ from: def.from, to: def.to, label: "脚注定义" });
  }
  blockCache.set(state.doc, ranges);
  return ranges;
}

function lineStyle(state: EditorState, number: number): ParagraphStyle {
  const line = state.doc.line(number);
  const indent = /^\s*/.exec(line.text)![0].length;
  const pos = line.from + indent;
  if (!syntaxTreeAvailable(state, line.to)) return block("识别段落中");
  const structural = protectedRanges(state).find((r) => r.from <= line.to && line.from < r.to);
  if (structural) return block(structural.label);
  if (/^ *\[toc\] *$/i.test(line.text)) return block("文档目录");
  const tree = syntaxTree(state);
  let node: SyntaxNode | null = tree.resolve(pos, pos === line.to ? -1 : 1);
  let list = "";
  let depth = 0;
  let heading = "";
  let task = false;
  while (node) {
    const locked = protectedBlocks[node.name];
    if (locked) return block(locked);
    const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
    if (match) heading = match[1]!;
    if (node.name === "ListItem" && !depth) task = !!node.getChild("Task");
    if (node.name === "OrderedList" || node.name === "BulletList") {
      if (!depth) list = node.name === "OrderedList" ? "ordered" : "bullet";
      depth++;
    }
    node = node.parent;
  }
  if (heading) return { id: "h" + heading, label: "标题 " + heading };
  if (task) return block("任务列表 · 第 " + depth + " 层");
  if (depth) {
    // A continuation has no marker of its own. Keep the enclosing item's number intact.
    if (!/^(?:\d{1,9}[.)]|[-+*])(?:\s|$)/.test(line.text.slice(indent)))
      return { id: "body", label: "正文 · 列表内" };
    return {
      id: list,
      label: (list === "ordered" ? "有序列表" : "无序列表") + " · 第 " + depth + " 层",
    };
  }
  return { id: "body", label: "正文" };
}

export function currentParagraphStyle(state: EditorState): ParagraphStyle {
  const lines = selectedLineNumbers(state);
  const first = lineStyle(state, lines[0]!);
  for (let i = 1; i < lines.length; i++) {
    if (lineStyle(state, lines[i]!).label !== first.label) return block("混合段落");
  }
  return first;
}

export function applyParagraphStyle(view: EditorView, target: string): boolean {
  const { state } = view;
  if (state.readOnly || view.compositionStarted || !paragraphStyles.some((s) => s.id === target))
    return false;
  const current = currentParagraphStyle(state).id;
  if (current === "protected") return false;
  if (current === target) return true;
  let working = state;
  let changes = state.changes([]);
  const stage = (edits: ChangeSpec[]) => {
    const next = working.changes(edits);
    if (next.empty) return false;
    changes = changes.compose(next);
    working = working.update({ changes: next, selection: working.selection.map(next, 1) }).state;
    return true;
  };
  if (isList(current) && !isList(target)) {
    if (!stage(listStyleChanges(working, current === "ordered"))) return false;
  } else if (current.startsWith("h") && !target.startsWith("h")) {
    if (!stage(adjustHeadingLevels(working, selectedLineNumbers(working), { level: 0 })))
      return false;
  }
  if (isList(target) && !stage(listStyleChanges(working, target === "ordered"))) return false;
  if (
    target.startsWith("h") &&
    !stage(
      adjustHeadingLevels(working, selectedLineNumbers(working), {
        level: Number(target.slice(1)),
      }),
    )
  )
    return false;
  if (changes.empty) return false;
  view.dispatch({
    changes,
    selection: working.selection,
    annotations: isolateHistory.of("full"),
    userEvent: "input.format",
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

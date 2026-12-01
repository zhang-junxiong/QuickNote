import { isolateHistory } from "@codemirror/commands";
import {
  DocInput,
  ensureSyntaxTree,
  getIndentation,
  IndentContext,
  indentString,
  indentUnit,
} from "@codemirror/language";
import { EditorState, Text, type ChangeSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { parser as markdownParser } from "@lezer/markdown";
import { fencedCodeAt } from "./code-fence-content";
import { codeFenceLanguage } from "./code-fence-languages";
import { withFrontMatter } from "./front-matter-parser";
import { quicknoteMarkdownExtensions } from "./markdown-extensions";

const indentLanguages = new Set(["JavaScript", "JSX", "TypeScript", "TSX", "JSON", "CSS"]);
const literalNodes = new Set(["String", "TemplateString", "BlockComment", "Comment", "JSXText"]);
const parseBudget = 40;
const maxCodeLength = 100_000;
const maxCodeLines = 2_000;
const maxIndentColumns = 512;

function openingPadding(doc: Text, fence: SyntaxNode): number | null {
  if (fence.parent?.name === "Document") {
    const line = doc.lineAt(fence.from);
    const prefix = doc.sliceString(line.from, fence.from);
    return /^ {0,3}$/.test(prefix) ? prefix.length : null;
  }

  // Ask the Markdown parser for the opener's actual container base. Raw column
  // counts would conflate the list/quote prefix with the fence's own padding.
  let padding: number | null = null;
  const parser = withFrontMatter(
    markdownParser.configure(quicknoteMarkdownExtensions).configure({
      parseBlock: [
        {
          name: "MeasureCodeFencePadding",
          before: "FencedCode",
          parse(context, line) {
            if (context.lineStart + line.pos === fence.from) {
              const prefix = line.text.slice(line.basePos, line.pos);
              if (/^ {0,3}$/.test(prefix)) padding = prefix.length;
            }
            return false;
          },
        },
      ],
    }),
  );
  const end = doc.lineAt(fence.from).to;
  const parse = parser.startParse(new DocInput(doc.slice(0, end)));
  const deadline = performance.now() + parseBudget;
  do {
    if (parse.advance()) return padding;
  } while (performance.now() < deadline);
  return null;
}

function codeLines(doc: Text, fence: SyntaxNode, first: number, last: number, padding: number) {
  const ranges = fence.getChildren("CodeText");
  const lines: { from: number; text: string; missingPadding: number }[] = [];
  let rangeIndex = 0;
  for (let number = first; number <= last; number++) {
    const line = doc.line(number);
    while (ranges[rangeIndex] && ranges[rangeIndex]!.to <= line.from) rangeIndex++;
    const range = ranges[rangeIndex];
    if (!range || range.from >= line.to || range.to < line.to) {
      // Markup for an empty quote/list continuation isn't part of the code.
      lines.push({ from: line.to, text: "", missingPadding: 0 });
      continue;
    }
    const start = Math.max(line.from, range.from);
    const margin = /^ */.exec(doc.sliceString(start, Math.min(line.to, start + padding)))![0];
    const from = start + margin.length;
    const missingPadding = padding - margin.length;
    const text = doc.sliceString(from, line.to);
    // A Markdown tab can straddle the container/padding boundary. Without a
    // separately addressable prefix, replacing it could change the container.
    if (
      doc.sliceString(line.from, start).includes("\t") ||
      (missingPadding && text.startsWith("\t"))
    )
      return null;
    lines.push({ from, text, missingPadding });
  }
  return lines;
}

function insideLiteral(tree: Tree, from: number): boolean {
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (node.from < from && from < node.to && literalNodes.has(node.name)) return true;
  }
  return false;
}

function syntaxTokens(tree: Tree, doc: Text): string[] {
  const tokens: string[] = [];
  tree.iterate({
    enter(node) {
      tokens.push(node.name);
      if (!node.node.firstChild || literalNodes.has(node.name)) {
        tokens.push(doc.sliceString(node.from, node.to));
        return false;
      }
      return true;
    },
    leave() {
      tokens.push("");
    },
  });
  return tokens;
}

function indentChanges(
  code: EditorState,
  lines: NonNullable<ReturnType<typeof codeLines>>,
  first: number,
  last: number,
): ChangeSpec[] | null {
  const tree = ensureSyntaxTree(code, code.doc.length, parseBudget);
  if (!tree) return null;
  const updated = new Map<number, number>();
  const context = new IndentContext(code, {
    overrideIndentation: (from) => updated.get(from) ?? -1,
  });
  const codeChanges: ChangeSpec[] = [];
  const changes: ChangeSpec[] = [];
  for (let index = first; index <= last; index++) {
    const line = code.doc.line(index + 1);
    const current = /^[ \t]*/.exec(line.text)![0];
    if (current.length === line.length || insideLiteral(tree, line.from)) continue;
    const columns = getIndentation(context, line.from);
    if (columns == null || columns < 0 || columns > maxIndentColumns) continue;
    const indent = indentString(code, columns);
    if (indent === current) continue;
    const { from, missingPadding } = lines[index]!;
    updated.set(line.from, columns);
    codeChanges.push({ from: line.from, to: line.from + current.length, insert: indent });
    // Fill any ragged leading margin first so Markdown will retain the desired
    // code indentation instead of stripping part of the newly inserted spaces.
    changes.push({ from, to: from + current.length, insert: " ".repeat(missingPadding) + indent });
  }
  if (!changes.length) return [];

  // Indentation may change a meaningful token (for example JSX text) or a
  // grammar's interpretation of an incomplete snippet. Leave such code alone.
  const updatedCode = code.update({ changes: codeChanges }).state;
  const updatedTree = ensureSyntaxTree(updatedCode, updatedCode.doc.length, parseBudget);
  if (!updatedTree) return null;
  const previous = syntaxTokens(tree, code.doc);
  const next = syntaxTokens(updatedTree, updatedCode.doc);
  return previous.length === next.length && previous.every((token, index) => token === next[index])
    ? changes
    : null;
}

type CodeIndentScope = "selection" | "block";

/** Capture a single fence before a menu takes focus or its language loads. */
export function prepareFencedCodeIndent(
  view: EditorView,
  scope: CodeIndentScope,
): ((isCurrent?: () => boolean) => Promise<boolean>) | null {
  const state = view.state;
  const { doc, selection } = state;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.compositionStarted ||
    selection.ranges.length !== 1
  )
    return null;
  const { from, to, empty } = selection.main;
  const last = empty ? to : to - 1;
  const fence = fencedCodeAt(state, from);
  if (!fence || last > fence.to || fence.to - fence.from > maxCodeLength) return null;
  const info = fence.getChild("CodeInfo");
  if (!info) return null;
  const name = doc.sliceString(info.from, info.to).split(/\s+/, 1)[0]!;
  const language = codeFenceLanguage(name);
  if (!language || !indentLanguages.has(language.name)) return null;

  const marks = fence.getChildren("CodeMark");
  const firstLine = doc.lineAt(marks[0]!.from).number + 1;
  const closing = marks[1];
  const lastLine = closing ? doc.lineAt(closing.from).number - 1 : doc.lineAt(fence.to).number;
  if (lastLine < firstLine || lastLine - firstLine + 1 > maxCodeLines) return null;
  const start = scope === "block" ? firstLine : doc.lineAt(from).number;
  const end = scope === "block" ? lastLine : doc.lineAt(last).number;
  if (start < firstLine || end > lastLine) return null;

  return async (isCurrent = () => true) => {
    const current = () =>
      isCurrent() &&
      view.dom.isConnected &&
      !view.state.readOnly &&
      view.state.facet(EditorView.editable) &&
      !view.compositionStarted &&
      view.state.doc === doc &&
      view.state.selection.eq(selection, true);
    if (!current()) return false;
    let support;
    try {
      support = language.support ?? (await language.load());
    } catch {
      return false;
    }
    if (!current()) return false;
    const padding = openingPadding(doc, fence);
    if (padding === null) return false;
    const lines = codeLines(doc, fence, firstLine, lastLine, padding);
    if (!lines) return false;
    const code = EditorState.create({
      doc: Text.of(lines.map(({ text }) => text)),
      extensions: [
        support,
        EditorState.tabSize.of(state.tabSize),
        indentUnit.of(state.facet(indentUnit)),
      ],
    });
    const edits = indentChanges(code, lines, start - firstLine, end - firstLine);
    if (!edits?.length) return edits !== null;

    const ready = view.state;
    const changes = ready.changes(edits);
    const mappedSelection = selection.map(changes, 1);
    const operation = ready.update({
      changes,
      selection: mappedSelection,
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
      userEvent: "input.codeIndent",
    });
    if (
      !operation.docChanged ||
      !operation.newDoc.eq(changes.apply(doc)) ||
      !operation.newSelection.eq(mappedSelection, true)
    )
      return false;
    const expectedEnd = changes.mapPos(fence.to);
    const next = operation.state;
    if (!ensureSyntaxTree(next, Math.min(expectedEnd + 1, next.doc.length), parseBudget))
      return false;
    const after = fencedCodeAt(next, changes.mapPos(fence.from));
    if (!after || after.to !== expectedEnd || after.from !== changes.mapPos(fence.from))
      return false;
    const afterMarks = after.getChildren("CodeMark");
    if (
      marks.length !== afterMarks.length ||
      marks.some((mark, index) => changes.mapPos(mark.from) !== afterMarks[index]?.from)
    )
      return false;
    if (!current() || view.state !== ready) return false;
    view.dispatch(operation);
    return true;
  };
}

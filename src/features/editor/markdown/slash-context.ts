import { DocInput, ensureSyntaxTree, language } from "@codemirror/language";
import { Text, type EditorState } from "@codemirror/state";
import { TreeFragment } from "@lezer/common";
import { isOpenDisplayMathBefore, isParagraphMetadataAt } from "./paragraph-placement";
import { previewSources } from "./structured-preview";

const parseBudgetMs = 20;
const slash = Text.of(["/"]);
const ordinaryBlank = /^ {0,3}$/;

/** Check the original, editable blank line before the native slash input. */
export function canTriggerSlashInsert(state: EditorState, position: number): boolean {
  const { doc, selection } = state;
  if (
    state.readOnly ||
    selection.ranges.length !== 1 ||
    !selection.main.empty ||
    selection.main.head !== position
  )
    return false;
  const line = doc.lineAt(position);
  if (
    position !== line.to ||
    !ordinaryBlank.test(line.text) ||
    isParagraphMetadataAt(doc, line.from)
  )
    return false;

  const markdown = state.facet(language);
  if (!markdown) return false;
  // A single blank Markdown line has no surrounding syntax to reclassify '/'.
  if (markdown.name === "markdown" && doc.lines === 1) return true;
  const { parser } = markdown;
  // Include the next physical line: it can turn the slash into a Setext
  // heading or part of a continued paragraph, even at the end of a viewport.
  const through = line.number < doc.lines ? doc.line(line.number + 1).to : doc.length;
  const parsed = ensureSyntaxTree(state, through, parseBudgetMs);
  if (!parsed || parsed.topNode.name !== "Document") return false;
  if (
    previewSources(state).blocks.some(({ from, to }) => from <= line.from && line.from < to) ||
    isOpenDisplayMathBefore(doc, parsed, line.from)
  )
    return false;

  // Probe the actual grammar without dispatching or running EditorState fields.
  const fragments = TreeFragment.applyChanges(
    TreeFragment.addTree(parsed, [], parsed.length < doc.length),
    [{ fromA: position, toA: position, fromB: position, toB: position + 1 }],
  );
  const update = parser.startParse(new DocInput(doc.replace(position, position, slash)), fragments);
  update.stopAt(through + 1);
  const deadline = performance.now() + parseBudgetMs;
  do {
    const tree = update.advance();
    if (!tree) continue;
    if (tree.length < through + 1) return false;
    const node = tree.resolveInner(position, 1);
    return (
      node.name === "Paragraph" &&
      node.parent?.name === "Document" &&
      node.from === position &&
      node.to === position + 1
    );
  } while (performance.now() < deadline);
  return false;
}

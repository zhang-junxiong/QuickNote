import {
  Parser,
  Tree,
  parseMixed,
  type Input,
  type PartialParse,
  type SyntaxNode,
} from "@lezer/common";
import { parser, type MarkdownConfig } from "@lezer/markdown";

// Lezer recognizes a task at the start of any paragraph inside a list item.
// GFM only gives that meaning to the first block. A later [x] can be a reference.
const ordinaryMarker = parser.parse("[x]").topNode.firstChild!;
const paragraphType = ordinaryMarker.type;
const referenceLink = ordinaryMarker.firstChild!.toTree();

class CorrectedListItem extends Parser {
  constructor(
    private readonly item: Tree,
    private readonly end: number,
  ) {
    super();
  }

  createParse(): PartialParse {
    const result = this.item;
    let limit: number | null = null;
    return {
      parsedPos: this.end,
      get stoppedAt() {
        return limit;
      },
      stopAt(pos) {
        if (limit !== null && pos > limit) throw new RangeError("Cannot move stoppedAt forward");
        limit = pos;
      },
      advance: () => result,
    };
  }
}

function ordinaryParagraph(task: SyntaxNode, checked: boolean): Tree {
  const children: Tree[] = [];
  const positions: number[] = [];
  for (let child = task.firstChild; child; child = child.nextSibling) {
    if (child.name === "TaskMarker" && !checked) continue;
    // The rest of the inline tree already has the right offsets and quote marks.
    children.push(child.name === "TaskMarker" ? referenceLink : child.toTree());
    positions.push(child.from - task.from);
  }
  return new Tree(paragraphType, children, positions, task.to - task.from);
}

function isLaterParagraph(task: SyntaxNode): boolean {
  let previous = task.prevSibling;
  // Quotation markers and link definitions do not create rendered list-item blocks.
  while (previous?.name === "QuoteMark" || previous?.name === "LinkReference") {
    previous = previous.prevSibling;
  }
  return previous?.name !== "ListMark";
}

const containers = new Set(["ListItem", "BulletList", "OrderedList", "Blockquote"]);

function correctChildren(node: SyntaxNode, input: Input): Tree | null {
  const replacements = new Map<number, Tree>();
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "Task" && node.name === "ListItem" && isLaterParagraph(child)) {
      const checked = input.read(child.from + 1, child.from + 2) !== " ";
      replacements.set(child.from, ordinaryParagraph(child, checked));
    } else if (containers.has(child.name)) {
      const corrected = correctChildren(child, input);
      if (corrected) replacements.set(child.from, corrected);
    }
  }
  if (!replacements.size) return null;
  const children: Tree[] = [],
    positions: number[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    children.push(replacements.get(child.from) ?? child.toTree());
    positions.push(child.from - node.from);
  }
  const tree = node.toTree();
  return new Tree(tree.type, children, positions, tree.length, tree.propValues);
}

const correctTaskParagraphs = parseMixed((node, input) => {
  if (node.name !== "ListItem") return null;
  const item = node.node;
  if (!item.getChildren("Task").some(isLaterParagraph)) return null;
  // Mount the correction on the item: editing an earlier sibling may turn the same
  // unchanged [x] paragraph from a task into a reference or back into a task.
  const corrected = correctChildren(item, input);
  return corrected ? { parser: new CorrectedListItem(corrected, item.to) } : null;
});

export const firstParagraphTasks: MarkdownConfig = {
  wrap(inner, input, fragments, ranges) {
    // A later list paragraph starts on a new physical line after only
    // indentation and any enclosing blockquote markers. A list marker on that
    // line instead opens a fresh item. Only use the line check on whole input.
    const range = ranges[0];
    if (
      !input.lineChunks &&
      fragments.length === 0 &&
      ranges.length === 1 &&
      range?.from === 0 &&
      range.to === input.length &&
      !/^[ \t>]*\[[ xX]\][ \t]/m.test(input.read(0, input.length))
    )
      return inner;
    return correctTaskParagraphs(inner, input, fragments, ranges);
  },
};

import { Facet, StateField, type EditorState } from "@codemirror/state";
import { documentHeadings, numberDocumentHeadings } from "@/features/notes/document-outline";

export const headingNumberingEnabled = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

const emptyNumbers: ReadonlyMap<number, string> = new Map();

function readHeadingNumbers(state: EditorState): ReadonlyMap<number, string> {
  return state.facet(headingNumberingEnabled)
    ? numberDocumentHeadings(documentHeadings(state.doc.toString()))
    : emptyNumbers;
}

export const headingNumberIndex = StateField.define<ReadonlyMap<number, string>>({
  create: readHeadingNumbers,
  update(numbers, transaction) {
    return transaction.docChanged ||
      transaction.startState.facet(headingNumberingEnabled) !==
        transaction.state.facet(headingNumberingEnabled)
      ? readHeadingNumbers(transaction.state)
      : numbers;
  },
});

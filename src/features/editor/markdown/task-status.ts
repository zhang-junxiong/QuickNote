import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { ChangeSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { previewSources } from "./structured-preview";

export function toggleTaskStatus(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly || view.compositionStarted) return false;
  const { doc, selection } = state;
  const scopes = selection.ranges.map((range) => ({
    from: doc.lineAt(range.from).from,
    to: doc.lineAt(range.empty ? range.to : range.to - 1).to,
  }));
  const tree = ensureSyntaxTree(state, scopes.at(-1)!.to, 40);
  if (!tree) return false;

  const protectedBlocks = previewSources(state).blocks;
  const markers = new Map<number, boolean>();
  for (const scope of scopes) {
    tree.iterate({
      ...scope,
      enter({ name, from, to }) {
        if (name !== "TaskMarker" || from < scope.from || to > scope.to) return;
        if (protectedBlocks.some((block) => block.from < to && from < block.to)) return;
        markers.set(from + 1, state.sliceDoc(from + 1, to - 1) !== " ");
      },
    });
  }
  if (!markers.size) return false;

  const complete = [...markers.values()].some((checked) => !checked);
  const insert = complete ? "x" : " ";
  const changes: ChangeSpec[] = [];
  for (const [from, checked] of markers) {
    if (checked !== complete) changes.push({ from, to: from + 1, insert });
  }
  view.dispatch({
    changes,
    selection,
    annotations: isolateHistory.of("full"),
    userEvent: "input.task",
  });
  return true;
}

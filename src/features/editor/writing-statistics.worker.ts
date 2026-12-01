import { EditorState } from "@codemirror/state";
import {
  markdownWritingStatistics,
  writingSelectionStatistics,
  type WritingStatisticsRequest,
  type WritingStatisticsResponse,
} from "./writing-statistics";

let markdown = "";
let state = EditorState.create();
let draft = null as WritingStatisticsRequest["draft"];
let countedState = state;

self.addEventListener("message", (event: MessageEvent<WritingStatisticsRequest>) => {
  const request = event.data;
  if (request.markdown !== markdown) {
    markdown = request.markdown;
    state = EditorState.create({ doc: markdown });
    draft = null;
    countedState = state;
  }
  const next = request.draft;
  if (next?.from !== draft?.from || next?.to !== draft?.to || next?.insert !== draft?.insert) {
    countedState = next ? state.update({ changes: next }).state : state;
    draft = next;
  }
  self.postMessage({
    revision: request.revision,
    snapshot: {
      document: markdownWritingStatistics(countedState),
      selection: writingSelectionStatistics(state, request.selection),
    },
  } satisfies WritingStatisticsResponse);
});

import type { EditorState, Text } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { activeTableStatistics, tableCellAt } from "./markdown/table-widget";
import {
  markdownWritingStatistics,
  writingSelectionStatistics,
  type StatisticsSelection,
  type WritingStatistics,
  type WritingStatisticsRequest,
  type WritingStatisticsResponse,
  type WritingStatisticsSnapshot,
} from "./writing-statistics";

const documentDelay = 120;
const selectionDelay = 24;
const backgroundThreshold = 32 * 1024;

type Draft = WritingStatisticsRequest["draft"];
type PendingCount = Omit<WritingStatisticsRequest, "markdown"> & { state: EditorState };
type DocumentCount = {
  document: Text;
  draft: Draft;
  statistics: WritingStatistics;
};

function sameDraft(a: Draft, b: Draft): boolean {
  if (!a || !b) return a === b;
  return a.from === b.from && a.to === b.to && a.insert === b.insert;
}

function sameCount(a: WritingStatistics | null, b: WritingStatistics | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.words === b.words &&
    a.characters === b.characters &&
    a.sourceCharacters === b.sourceCharacters &&
    a.lines === b.lines
  );
}

export function writingStatisticsTracking(report: (value: WritingStatisticsSnapshot) => void) {
  return ViewPlugin.fromClass(
    class {
      private documentTimer: number | null = null;
      private selectionTimer: number | null = null;
      private documentCache: DocumentCount | null = null;
      private emitted: WritingStatisticsSnapshot | null = null;
      private composing = false;
      private tableHasPriority = false;
      private revision = 0;
      private worker: Worker | null = null;
      private workerFailed = false;
      private counting = false;
      private pending: PendingCount | null = null;
      private readonly document: Document;

      constructor(private readonly view: EditorView) {
        this.document = view.dom.ownerDocument;
        view.dom.addEventListener("input", this.onInput, true);
        view.dom.addEventListener("compositionstart", this.onCompositionStart, true);
        view.dom.addEventListener("compositionend", this.onCompositionEnd, true);
        view.dom.addEventListener("focusin", this.onFocus, true);
        view.dom.addEventListener("focusout", this.scheduleSelection, true);
        view.dom.addEventListener("select", this.onCellSelection, true);
        view.dom.addEventListener("keyup", this.onCellSelection, true);
        view.dom.addEventListener("pointerup", this.onCellSelection, true);
        this.document.addEventListener("selectionchange", this.onNativeSelectionChange);
        this.scheduleDocument(0);
      }

      update(update: ViewUpdate) {
        if (update.selectionSet && !this.focusedCell()) this.tableHasPriority = false;
        if (update.docChanged) this.scheduleDocument(documentDelay);
        else if (update.selectionSet || (update.transactions.length && this.focusedCell()))
          this.scheduleSelection();
      }

      destroy() {
        this.clearDocumentTimer();
        this.clearSelectionTimer();
        this.stopWorker();
        const dom = this.view.dom;
        dom.removeEventListener("input", this.onInput, true);
        dom.removeEventListener("compositionstart", this.onCompositionStart, true);
        dom.removeEventListener("compositionend", this.onCompositionEnd, true);
        dom.removeEventListener("focusin", this.onFocus, true);
        dom.removeEventListener("focusout", this.scheduleSelection, true);
        dom.removeEventListener("select", this.onCellSelection, true);
        dom.removeEventListener("keyup", this.onCellSelection, true);
        dom.removeEventListener("pointerup", this.onCellSelection, true);
        this.document.removeEventListener("selectionchange", this.onNativeSelectionChange);
      }

      private focusedCell() {
        const active = this.view.root.activeElement;
        return (
          active instanceof HTMLTextAreaElement &&
          this.view.contentDOM.contains(active) &&
          tableCellAt(active) === active
        );
      }

      private onInput = (event: Event) => {
        if (
          event.target instanceof HTMLTextAreaElement &&
          tableCellAt(event.target) === event.target
        ) {
          this.scheduleDocument(documentDelay);
        }
      };

      private onFocus = (event: FocusEvent) => {
        if (event.target === this.view.contentDOM) this.tableHasPriority = false;
        else if (this.focusedCell()) this.tableHasPriority = true;
        this.scheduleSelection();
      };

      private onCellSelection = (event: Event) => {
        if (tableCellAt(event.target)) this.scheduleSelection();
      };

      private onNativeSelectionChange = () => {
        if (this.focusedCell()) this.scheduleSelection();
      };

      private onCompositionStart = () => {
        this.composing = true;
        this.invalidate();
      };

      private onCompositionEnd = () => {
        this.composing = false;
        this.scheduleDocument(documentDelay);
      };

      private clearDocumentTimer() {
        if (this.documentTimer !== null) window.clearTimeout(this.documentTimer);
        this.documentTimer = null;
      }

      private clearSelectionTimer() {
        if (this.selectionTimer !== null) window.clearTimeout(this.selectionTimer);
        this.selectionTimer = null;
      }

      private scheduleDocument(delay: number) {
        this.invalidate();
        this.clearSelectionTimer();
        this.clearDocumentTimer();
        this.documentTimer = window.setTimeout(() => {
          this.documentTimer = null;
          this.publish();
        }, delay);
      }

      private scheduleSelection = () => {
        if (this.documentTimer !== null || this.selectionTimer !== null) return;
        this.invalidate();
        this.selectionTimer = window.setTimeout(() => {
          this.selectionTimer = null;
          this.publish();
        }, selectionDelay);
      };

      private invalidate() {
        this.revision += 1;
        this.pending = null;
      }

      private stopWorker() {
        if (this.worker) {
          this.worker.onmessage = null;
          this.worker.onerror = null;
          this.worker.terminate();
        }
        this.worker = null;
        this.counting = false;
        this.pending = null;
      }

      private onWorkerError = () => {
        // Keep editing responsive even when this environment does not support the worker.
        this.workerFailed = true;
        this.stopWorker();
      };

      private onWorkerResult = ({ data }: MessageEvent<WritingStatisticsResponse>) => {
        this.counting = false;
        if (data.revision === this.revision && this.view.dom.isConnected)
          this.report(data.snapshot);
        const pending = this.pending;
        this.pending = null;
        if (pending) this.countInBackground(pending);
      };

      private countInBackground({ state, ...request }: PendingCount) {
        if (this.workerFailed) return;
        if (this.counting) {
          // A fast editor can produce many requests before a single large count finishes.
          this.pending = { state, ...request };
          return;
        }
        try {
          if (!this.worker) {
            this.worker = new Worker(new URL("./writing-statistics.worker.ts", import.meta.url), {
              type: "module",
            });
            this.worker.onmessage = this.onWorkerResult;
            this.worker.onerror = this.onWorkerError;
          }
          this.counting = true;
          this.worker.postMessage({
            ...request,
            markdown: state.sliceDoc(),
          } satisfies WritingStatisticsRequest);
        } catch {
          this.onWorkerError();
        }
      }

      private publish() {
        const { view } = this;
        if (!view.dom.isConnected || this.composing || view.compositionStarted) return;
        const state = view.state;
        const table = activeTableStatistics(view);
        if (table?.composing) return;
        const draft = table?.change ?? null;
        let selection: StatisticsSelection = null;
        if (table) {
          this.tableHasPriority = true;
          if (table.selection !== null) selection = { table: table.selection };
        } else if (!this.tableHasPriority) {
          selection = state.selection.ranges
            .filter(({ empty }) => !empty)
            .map(({ from, to }) => ({ from, to }));
        }
        if (state.doc.length + (draft?.insert.length ?? 0) >= backgroundThreshold) {
          this.countInBackground({ state, draft, selection, revision: this.revision });
          return;
        }

        let document = this.documentCache;
        if (!document || document.document !== state.doc || !sameDraft(document.draft, draft)) {
          const countedState = draft
            ? state.update({ changes: draft, filter: false }).state
            : state;
          document = {
            document: state.doc,
            draft,
            statistics: markdownWritingStatistics(countedState),
          };
          this.documentCache = document;
        }
        this.report({
          document: document.statistics,
          selection: writingSelectionStatistics(state, selection),
        });
      }

      private report(snapshot: WritingStatisticsSnapshot) {
        if (
          this.emitted &&
          sameCount(this.emitted.document, snapshot.document) &&
          sameCount(this.emitted.selection, snapshot.selection)
        )
          return;
        this.emitted = snapshot;
        report(snapshot);
      }
    },
  );
}

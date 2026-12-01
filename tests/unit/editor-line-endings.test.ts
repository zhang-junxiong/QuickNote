import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { expect, it } from "vitest";
import {
  captureLineEndings,
  preserveLineEndings,
  replaceLineEndings,
  sourceMarkdown,
  type LineEndingSnapshot,
} from "@/features/editor/markdown/line-endings";

function open(raw: string, snapshot?: LineEndingSnapshot) {
  const editor = {
    state: EditorState.create({
      doc: raw,
      extensions: [history(), preserveLineEndings(raw, snapshot)],
    }),
    dispatch(transaction: Transaction) {
      editor.state = transaction.state;
    },
    update(...specs: TransactionSpec[]) {
      editor.dispatch(editor.state.update(...specs));
    },
    source() {
      return sourceMarkdown(editor.state);
    },
  };
  return editor;
}

it.each([
  ["A\n\nB\n", "\n"],
  ["\uFEFF甲\r\n\r\n🧪\r\n", "\r\n"],
  ["A\r\rB\r", "\r"],
  ["\uFEFF甲\r\n🧪\n丙\r丁\r\n\n", "\r\n"],
  ["甲", "\n"],
])("round-trips exact serialized separators for %j", (raw, preferred) => {
  const editor = open(raw);
  expect(editor.source()).toBe(raw);
  expect(editor.state.doc.toString()).toBe(raw.replace(/\r\n?/g, "\n"));
  expect(captureLineEndings(editor.state).preferred).toBe(preferred);
});

it("maps surviving exceptions over inserts, keeps UTF-16 positions, defaults paste to first separator", () => {
  const editor = open("🧪A\r\nB\nC\rD");
  editor.update({
    changes: [
      { from: 2, insert: "进\r行\n" },
      { from: 6, insert: "·" },
    ],
    userEvent: "input.paste",
  });
  expect(editor.source()).toBe("🧪进\r\n行\r\nA\r\nB\n·C\rD");
  expect(undo(editor)).toBe(true);
  expect(editor.source()).toBe("🧪A\r\nB\nC\rD");
  expect(redo(editor)).toBe(true);
  expect(editor.source()).toBe("🧪进\r\n行\r\nA\r\nB\n·C\rD");
});

it("keeps the first input preference after all original newlines are deleted, including remount", () => {
  const editor = open("甲\r\n乙\r丙");
  editor.update({ changes: { from: 0, to: editor.state.doc.length, insert: "独行" } });
  expect(editor.source()).toBe("独行");
  expect(captureLineEndings(editor.state).preferred).toBe("\r\n");
  const remount = open(editor.source(), captureLineEndings(editor.state));
  remount.update({ changes: { from: 2, insert: "\n续行" } });
  expect(remount.source()).toBe("独行\r\n续行");
});

it("restores removed exceptions from composed sequential and grouped deletions through undo/redo", () => {
  const raw = "a\nb\r\n\rc";
  const composed = open(raw);
  composed.update(
    { changes: { from: 3, to: 4 }, userEvent: "delete.forward" },
    { changes: { from: 3, to: 4 }, sequential: true },
  );
  expect(composed.source()).toBe("a\nbc");
  expect(undo(composed)).toBe(true);
  expect(composed.source()).toBe(raw);
  expect(redo(composed)).toBe(true);
  expect(composed.source()).toBe("a\nbc");

  const grouped = open(raw);
  for (const time of [10, 20]) {
    grouped.update({
      changes: { from: 3, to: 4 },
      userEvent: "delete.forward",
      annotations: Transaction.time.of(time),
    });
  }
  expect(grouped.source()).toBe("a\nbc");
  expect(undo(grouped)).toBe(true);
  expect(grouped.source()).toBe(raw);
  expect(redo(grouped)).toBe(true);
  expect(grouped.source()).toBe("a\nbc");
});

it("preserves blank rows between lone CR and LF without destructive CRLF collapse", () => {
  const editor = open("A\nB\rC");
  editor.update({ changes: { from: 4, insert: "\n" } });
  expect(editor.source()).toBe("A\nB\r\r\nC");
  expect(open(editor.source()).state.doc.eq(editor.state.doc)).toBe(true);
  expect(undo(editor)).toBe(true);
  expect(editor.source()).toBe("A\nB\rC");
  expect(redo(editor)).toBe(true);
  const remount = open(editor.source(), captureLineEndings(editor.state));
  remount.update({ changes: { from: 3, to: 4 } });
  expect(remount.source()).toBe("A\nB\nC");
});

it("applies authoritative exact metadata even when normalized content is identical", () => {
  const editor = open("甲\r\n🐾\r\n乙");
  const doc = editor.state.doc;
  editor.update({
    effects: replaceLineEndings("甲\n🐾\r乙"),
    annotations: Transaction.addToHistory.of(false),
  });
  expect(editor.state.doc).toBe(doc);
  expect(editor.source()).toBe("甲\n🐾\r乙");
  expect(captureLineEndings(editor.state).preferred).toBe("\n");

  editor.update({
    changes: { from: 0, to: editor.state.doc.length, insert: "新\r\n内容\n结束" },
    effects: replaceLineEndings("新\r\n内容\n结束"),
    annotations: Transaction.addToHistory.of(false),
  });
  expect(editor.source()).toBe("新\r\n内容\n结束");
});

it("restores a deleted last separator after a nonhistorical edit away from it", () => {
  const editor = open("A\nB\r\n");
  editor.update({
    changes: { from: 3, to: 4 },
    annotations: isolateHistory.of("full"),
    userEvent: "delete.forward",
  });
  editor.update({
    changes: { from: 0, insert: "前" },
    annotations: Transaction.addToHistory.of(false),
  });
  expect(undo(editor)).toBe(true);
  expect(editor.source()).toBe("前A\nB\r\n");
});

it.each(["unrecorded-prefix", "slash-cleanup"])(
  "restores exceptions past the live document end when %s rebases the undo",
  (action) => {
    const raw = "开头\n" + "保留位置".repeat(12) + "\r\n末尾";
    const editor = open(raw);
    editor.update({
      changes: { from: 3, to: editor.state.doc.length },
      annotations: isolateHistory.of("full"),
      userEvent: "delete.forward",
    });
    if (action === "slash-cleanup") {
      editor.update({ changes: { from: 3, insert: "/action" }, userEvent: "input.type" });
      editor.update({
        changes: { from: 3, to: 10 },
        annotations: Transaction.addToHistory.of(false),
      });
    } else {
      editor.update({
        changes: { from: 0, insert: "前" },
        annotations: Transaction.addToHistory.of(false),
      });
    }
    expect(undo(editor)).toBe(true);
    expect(editor.source()).toBe((action === "unrecorded-prefix" ? "前" : "") + raw);
  },
);

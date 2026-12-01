import { language } from "@codemirror/language";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { canTriggerSlashInsert } from "@/features/editor/markdown/slash-context";

function atCaret(example: string, readOnly = false) {
  const position = example.indexOf("◇");
  const state = createEditorState(example.replace("◇", ""), { readOnly }).update({
    selection: { anchor: position },
  }).state;
  return { state, position };
}

it.each([
  "◇",
  "   ◇",
  "前文\n\n◇\n\n后文",
  "# 标题\n◇",
  "```txt\n文字\n```\n◇",
  "---\n\n◇",
  "---\n标题: 笔记\n---\n◇",
  "$$\na+b\n$$\n\n◇",
  "| 甲 | 乙 |\n| --- | --- |\n\n◇",
  "> 引用\n\n◇",
  "- 列表项\n\n◇",
  "◇\n\n下一段",
])("allows an ordinary standalone blank line %j", (example) => {
  const { state, position } = atCaret(example);
  expect(canTriggerSlashInsert(state, position)).toBe(true);
  expect(state.doc.toString()).toBe(example.replace("◇", ""));
});

it("does not spend the syntax parsing budget opening slash on the first blank line", () => {
  const { state, position } = atCaret("◇");
  const parse = vi.spyOn(state.facet(language)!.parser, "startParse");
  try {
    expect(canTriggerSlashInsert(state, position)).toBe(true);
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
});

it.each([
  "已有内容◇",
  "  ◇ ",
  "\t◇",
  "    ◇",
  "\u3000◇",
  "上行正文\n◇",
  "◇\n下行正文",
  "◇\n---\n\n后文",
  "```txt\n◇\n```",
  "```txt\n第一行\n\n◇",
  "    缩进代码\n◇\n    继续运行",
  "~~~mermaid\ngraph TD\n◇\n~~~",
  "> 引用\n◇",
  "- 列表项\n  ◇",
  "- 列表项\n\n  ◇\n  第二段",
  "| 甲 | 乙 |\n| --- | --- |\n◇",
  "---\n标题: 笔记\n◇\n标签: 身份\n---",
  "---\n标题: [未闭合\n\n◇",
  "$$\na+b\n◇\n$$",
  "$$\na+b\n\n◇",
  "<!--\n◇\n--> 加注释",
  "<!--\n\n◇",
  "<div>\n◇",
])("declines literal, nested or continued source %j", (example) => {
  const { state, position } = atCaret(example);
  expect(canTriggerSlashInsert(state, position)).toBe(false);
});

it("uses normalized offsets around BOM front matter from a Windows note", () => {
  const state = createEditorState("\uFEFF---\r\n标题: 笔记\r\n\r\n标签: 例\r\n---\r\n\r\n");
  const insideMetadata = state.doc.line(3).from;
  const afterMetadata = state.doc.length;
  const placeCursor = (anchor: number) => state.update({ selection: { anchor } }).state;

  expect(canTriggerSlashInsert(placeCursor(insideMetadata), insideMetadata)).toBe(false);
  expect(canTriggerSlashInsert(placeCursor(afterMetadata), afterMetadata)).toBe(true);
});

it("requires the exact, single editable Markdown cursor", () => {
  const { state, position } = atCaret("\n◇\n");
  expect(canTriggerSlashInsert(state, position - 1)).toBe(false);
  expect(canTriggerSlashInsert(state, position + 0.5)).toBe(false);
  const selected = state.update({ selection: { anchor: 0, head: position } }).state;
  expect(canTriggerSlashInsert(selected, position)).toBe(false);
  const multiple = state.update({
    selection: EditorSelection.create(
      [EditorSelection.cursor(0), EditorSelection.cursor(position)],
      1,
    ),
    effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)),
  }).state;
  expect(multiple.selection.ranges).toHaveLength(2);
  expect(canTriggerSlashInsert(multiple, position)).toBe(false);
  const readOnly = atCaret("◇", true);
  expect(canTriggerSlashInsert(readOnly.state, readOnly.position)).toBe(false);
  expect(canTriggerSlashInsert(EditorState.create(), 0)).toBe(false);
});

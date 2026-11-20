import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import {
  alignmentOf,
  escapeCellText,
  findTables,
  mutateTable,
  parseTableAt,
  serializeRow,
  setAlignmentText,
  splitCells,
} from "@/features/editor/markdown/table-model";

const TABLE = `| 名称 | 数量 | 说明 |
| :--- | ---: | :---: |
| 苹果 | 3 | 水果 |
| 白菜 | 12 | 蔬菜 |
`;

function stateOf(text: string, selection = 0): EditorState {
  return EditorState.create({
    doc: text,
    selection: { anchor: selection },
    extensions: [markdown({ extensions: [GFM] })],
  });
}

describe("表格模型", () => {
  it("解析带首尾管道的表格与精确单元格 range", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0);
    expect(table).not.toBeNull();
    expect(table?.rows).toEqual([
      ["名称", "数量", "说明"],
      ["苹果", "3", "水果"],
      ["白菜", "12", "蔬菜"],
    ]);
    expect(table?.columnCount).toBe(3);
    expect(table?.alignments).toEqual(["left", "right", "center"]);
    expect(table?.delimiter).toEqual([":---", "---:", ":---:"]);
    const range = table?.rowRanges[1]?.[0];
    expect(range).toBeDefined();
    expect(state.sliceDoc(range!.from, range!.to)).toBe("苹果");
    expect(state.sliceDoc(table!.start, table!.end)).toBe(TABLE.trimEnd());
  });

  it("支持无首尾管道、空单元格和转义管道", () => {
    const text = `名称 | 数量
--- | ---
A \\| B | 2
`;
    const table = parseTableAt(stateOf(text), 0);
    expect(table?.rows).toEqual([
      ["名称", "数量"],
      ["A | B", "2"],
    ]);
    expect(splitCells("| a |  | c |")).toHaveLength(3);
    expect(splitCells("| a |  | c |")[1]?.text).toBe("");
  });

  it("单元格文本提交时转义管道并保持其他行不变", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    const range = table.rowRanges[1]![0]!;
    const next = escapeCellText("A|B\\C");
    const nextState = state.update({
      changes: { from: range.from, to: range.to, insert: next },
    }).state;
    expect(nextState.doc.line(3).text).toBe("| A\\|B\\\\C | 3 | 水果 |");
    expect(nextState.doc.line(1).text).toBe("| 名称 | 数量 | 说明 |");
    expect(nextState.doc.line(2).text).toBe("| :--- | ---: | :---: |");
  });

  it("增删行列只重写表格块", () => {
    const state = stateOf(`# 标题\n\n${TABLE}\n后记\n`);
    const table = findTables(state, 0, state.doc.length)[0]!;
    const addRow = mutateTable(table, "add-row", 2);
    expect(addRow).toContain("|  |  |  |");
    expect(addRow?.split("\n")).toHaveLength(5);

    const addColumn = mutateTable(table, "add-column", 1);
    expect(addColumn?.split("\n")[0]).toBe("| 名称 | 数量 |  | 说明 |");
    expect(addColumn?.split("\n")[1]).toBe("| :--- | ---: | --- | :---: |");

    const deleteRow = mutateTable(table, "delete-row", 2);
    expect(deleteRow?.split("\n")).toHaveLength(3);
    expect(deleteRow).not.toContain("白菜");

    const deleteColumn = mutateTable(table, "delete-column", 1);
    expect(deleteColumn?.split("\n")[0]).toBe("| 名称 | 说明 |");
    expect(deleteColumn?.split("\n")[1]).toBe("| :--- | :---: |");
    expect(mutateTable(table, "delete-row", 0)).toBeNull();
    expect(mutateTable(table, "delete-column", 0)).not.toBeNull();
  });

  it("支持对齐解析与生成", () => {
    const table = parseTableAt(stateOf(TABLE), 0)!;
    expect(alignmentOf(":---")).toBe("left");
    expect(alignmentOf("---:")).toBe("right");
    expect(alignmentOf(":---:")).toBe("center");
    expect(alignmentOf("---")).toBe("none");
    expect(setAlignmentText(table, 1, "left")).toBe("| :--- | :--- | :---: |");
  });

  it("规范行可补全缺失单元格", () => {
    expect(serializeRow(["a", "b", "c"])).toBe("| a | b | c |");
  });
});

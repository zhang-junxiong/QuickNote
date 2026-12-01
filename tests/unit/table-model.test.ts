import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { planBlockParagraph } from "@/features/editor/markdown/paragraph-placement";
import {
  alignmentOf,
  clearTableRegion,
  decodeTablePipes,
  encodeTableCellBreaks,
  encodeTablePipes,
  escapeCellText,
  escapeEditedCellText,
  fillTableRegion,
  findTables,
  MAX_PASTE_COLUMNS,
  MAX_PASTE_ROWS,
  moveTableItem,
  mutateTable,
  parseTableAt,
  pasteTableCells,
  pasteTableStructure,
  planTableParagraph,
  resizeTable,
  serializeRow,
  setAlignmentText,
  splitCells,
  tableCellAtSource,
  tableCellBreakSpans,
  tableCellRegion,
  tableCellSourceRange,
  tidyTableSource,
  unescapeCellText,
  type TableStructureClipboard,
} from "@/features/editor/markdown/table-model";

const TABLE = `| 名称 | 数量 | 说明 |
| :--- | ---: | :---: |
| 苹果 | 3 | 水果 |
| 白菜 | 12 | 蔬菜 |
`;

describe("整行整列结构化粘贴", () => {
  const pastedRow: TableStructureClipboard = {
    axis: "row",
    rows: [[String.raw`**甲\|乙**<br>次行`, "`源码`"]],
    alignments: ["center", "right"],
  };

  it("在标题下插入宽行，只扩展表头及对齐行并保留 Markdown 源单元格", () => {
    const state = stateOf("前段\n\n|标题|\n|:------|\n|原文|\n\n## 后段");
    const table = parseTableAt(state, state.doc.line(3).from)!;
    const plan = pasteTableStructure(table, state, { row: 0, col: 0 }, pastedRow, false)!;
    const next = state.update({ changes: plan.changes }).state;
    const actual = parseTableAt(next, table.start)!;
    expect(plan.region).toEqual({ top: 1, bottom: 1, left: 0, right: 1 });
    expect(actual.sourceRows).toEqual([["标题", ""], pastedRow.rows[0], ["原文"]]);
    expect(actual.rows[1]![0]).toBe("**甲|乙**\n次行");
    expect(actual.alignments).toEqual(["left", "right"]);
    expect(actual.delimiter).toEqual([":------", "---:"]);
    expect(next.doc.toString()).toContain("\n|原文|\n\n## 后段");
  });

  it("在所选普通行前插入或显式替换，补齐短来源且拒绝替换表头", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    const target = { row: 2, col: 1 };
    const insert = pasteTableStructure(table, state, target, pastedRow, false)!;
    const replace = pasteTableStructure(table, state, target, pastedRow, true)!;
    const inserted = parseTableAt(state.update({ changes: insert.changes }).state, 0)!;
    const replaced = parseTableAt(state.update({ changes: replace.changes }).state, 0)!;
    const padded = [...pastedRow.rows[0]!, ""];
    expect(inserted.sourceRows).toEqual([
      ...table.sourceRows.slice(0, 2),
      padded,
      table.sourceRows[2],
    ]);
    expect(replaced.sourceRows).toEqual([...table.sourceRows.slice(0, 2), padded]);
    expect(replaced.delimiter).toEqual(table.delimiter);
    expect(pasteTableStructure(table, state, { row: 0, col: 1 }, pastedRow, true)).toBeNull();
  });

  it("在指定列前插入或替换，保留其他列，应用来源对齐并补足接收表格的行", () => {
    const state = stateOf(
      "|原始标题| 品质 | 末列 |\n|:----| :----: | ---: |\n|甲|\n|乙| 旧品质 | 末值 |\n\n后段",
    );
    const table = parseTableAt(state, 0)!;
    const clip: TableStructureClipboard = {
      axis: "column",
      rows: [["新标题"], ["**甲**"], [String.raw`乙\|丙`], ["新增"]],
      alignments: ["right"],
    };
    const target = { row: 1, col: 1 };
    const insert = pasteTableStructure(table, state, target, clip, false)!;
    const insertState = state.update({ changes: insert.changes }).state;
    const inserted = parseTableAt(insertState, 0)!;
    expect(insert.region).toEqual({ top: 0, bottom: 3, left: 1, right: 1 });
    expect(inserted.delimiter).toEqual([":----", "---:", ":----:", "---:"]);
    expect(inserted.sourceRows).toEqual([
      ["原始标题", "新标题", "品质", "末列"],
      ["甲", "**甲**"],
      ["乙", String.raw`乙\|丙`, "旧品质", "末值"],
      ["", "新增", "", ""],
    ]);
    expect(insertState.doc.toString()).toContain("\n\n后段");

    const replace = pasteTableStructure(table, state, target, clip, true)!;
    const replaced = parseTableAt(state.update({ changes: replace.changes }).state, 0)!;
    expect(replaced.delimiter).toEqual([":----", "---:", "---:"]);
    expect(replaced.sourceRows).toEqual([
      ["原始标题", "新标题", "末列"],
      ["甲", "**甲**"],
      ["乙", String.raw`乙\|丙`, "末值"],
      ["", "新增", ""],
    ]);
  });

  it("保留紧贴列分隔符的单斜杠，短列粘贴清空所选列下方而不覆盖旁边", () => {
    const state = stateOf("|一|二|\n|---|---|\n|A|B|\n|C|D|");
    const table = parseTableAt(state, 0)!;
    const clip: TableStructureClipboard = {
      axis: "column",
      rows: [["文件\\"]],
      alignments: ["center"],
    };
    const plan = pasteTableStructure(table, state, { row: 1, col: 0 }, clip, true)!;
    const next = state.update({ changes: plan.changes }).state;
    const actual = parseTableAt(next, 0)!;
    expect(actual.sourceRows).toEqual([
      ["文件\\", "二"],
      ["", "B"],
      ["", "D"],
    ]);
    expect(actual.delimiter).toEqual([":---:", "---"]);
    expect(next.doc.toString()).toContain("|文件\\ |二|");
  });

  it("支持仅表头的目标，替换等价列时保留原始对齐标记和空格", () => {
    const state = stateOf("| 一 |    二 |\n|:------:|----|");
    const table = parseTableAt(state, 0)!;
    const clip: TableStructureClipboard = {
      axis: "column",
      rows: [["一"]],
      alignments: ["center"],
    };
    const unchanged = pasteTableStructure(table, state, { row: 0, col: 0 }, clip, true)!;
    expect(state.update({ changes: unchanged.changes }).state.doc.toString()).toBe(
      state.doc.toString(),
    );

    const add = pasteTableStructure(table, state, { row: 0, col: 0 }, pastedRow, false)!;
    expect(parseTableAt(state.update({ changes: add.changes }).state, 0)?.sourceRows).toEqual([
      ["一", "二"],
      pastedRow.rows[0],
    ]);
  });

  it("把未保存单元格草稿的边缘空白解释为表格填充，保留中间空白和转义", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    const target = { row: 1, col: 1 };
    const row = {
      ...pastedRow,
      rows: [[`\t\u00a0${String.raw`甲\|乙`}\u00a0  丙 \t`, "\t\u00a0 "]],
    };
    const rowPlan = pasteTableStructure(table, state, target, row, false)!;
    const withRow = state.update({ changes: rowPlan.changes }).state;
    expect(parseTableAt(withRow, 0)?.sourceRows[1]).toEqual([
      `${String.raw`甲\|乙`}\u00a0  丙`,
      "",
      "",
    ]);
    expect(row.rows[0]![1]).toBe("\t\u00a0 ");

    const columnPlan = pasteTableStructure(
      table,
      state,
      target,
      { axis: "column", rows: [["\u00a0标题 "], [" \t甲<br>乙\u00a0"]], alignments: ["none"] },
      true,
    )!;
    const withColumn = state.update({ changes: columnPlan.changes }).state;
    expect(parseTableAt(withColumn, 0)?.sourceRows.map((cells) => cells[1])).toEqual([
      "标题",
      "甲<br>乙",
      "",
    ]);
  });

  it("拒绝过期结构、原始换行、未转义列分隔符及不符的剪贴板形状", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    const target = { row: 1, col: 1 };
    for (const clip of [
      { ...pastedRow, rows: [["跨\n行", ""]] },
      { ...pastedRow, rows: [["\n边缘换行", ""]] },
      { ...pastedRow, rows: [["跨|列", ""]] },
      { ...pastedRow, rows: [["缺列"]] },
      {
        ...pastedRow,
        rows: [
          ["甲", "乙"],
          ["丙", "丁"],
        ],
      },
      { ...pastedRow, axis: "column" as const },
    ]) {
      expect(pasteTableStructure(table, state, target, clip, false)).toBeNull();
    }
    const changed = state.update({ changes: { ...table.rowRanges[1]![0]!, insert: "香蕉" } }).state;
    expect(pasteTableStructure(table, changed, target, pastedRow, false)).toBeNull();
  });
});

describe("表格单元格硬换行", () => {
  it("仅解码实际无属性 HTML 换行，保留转义、字面量、网址和属性", () => {
    const literal = [
      String.raw`a\<br>b`,
      "`a<br>b`",
      "$a<br>b$",
      '[链接](path "title<br>")',
      "[链接](path<br>)",
      '<span title="<br>">',
      '<br class="unsupported">',
      "![a<br>b](image.png)",
    ].join("，");
    const source = `甲<br>乙<BR />丙<br/>丁，${literal}`;
    expect(unescapeCellText(source)).toBe(`甲\n乙\n丙\n丁，${literal}`);
    expect(tableCellBreakSpans(source).map(({ from, to }) => source.slice(from, to))).toEqual([
      "<br>",
      "<BR />",
      "<br/>",
    ]);
  });

  it("在同一 Markdown 行保存换行、管道及原有字面量", () => {
    expect(encodeTableCellBreaks("甲\r\n乙\r丙\n丁 `代码\n尾` $式\n末$")).toBe(
      "甲<br>乙<br>丙<br>丁 `代码 尾` $式 末$",
    );
    const edited = "甲|乙\\\n次行\n";
    const encoded = escapeEditedCellText(edited);
    expect(encoded).toBe(String.raw`甲\|乙\\<br>次行<br>`);
    expect(unescapeCellText(encoded)).toBe(edited);
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    const changes = pasteTableCells(table, state.doc, 1, 0, [["甲\r\n乙", "次|行"]]);
    const next = state.update({ changes: changes! }).state;
    expect(next.doc.lines).toBe(state.doc.lines);
    const actual = parseTableAt(next, 0)!;
    expect(actual.rows[1]).toEqual(["甲\n乙", "次|行", "水果"]);
    expect(actual.sourceRows[1]).toEqual(["甲<br>乙", String.raw`次\|行`, "水果"]);
  });

  it("在转义管道、换行标签和 emoji 之间精确互换原始与编辑偏移", () => {
    const source = String.raw`甲\|<BR />🙂<br/>尾\\`;
    const markdown = `| H | B |\n| --- | --- |\n| ${source} | tail |`;
    const state = stateOf(markdown);
    const start = markdown.indexOf(source);
    const tag = source.indexOf("<BR />");
    const emoji = source.indexOf("🙂");
    const tail = source.indexOf("尾");
    expect(unescapeCellText(source)).toBe("甲|\n🙂\n尾\\");
    expect(tableCellSourceRange(source, { from: 2, to: 3 })).toEqual({ from: tag, to: emoji });
    expect(tableCellSourceRange(source, { from: 3, to: 6 })).toEqual({ from: emoji, to: tail });
    expect(tableCellAtSource(state, start + tag + 3)?.caret).toBe(2);
    expect(tableCellAtSource(state, start + emoji + 1)?.caret).toBe(3);
    expect(tableCellAtSource(state, start + tail)?.caret).toBe(6);
  });
});

function stateOf(text: string, selection = 0): EditorState {
  return EditorState.create({
    doc: text,
    selection: { anchor: selection },
    extensions: [markdown({ extensions: [GFM] })],
  });
}

describe("表格模型", () => {
  it("整理显式对齐表格源码，保留中文宽度、邻接正文和对齐方向", () => {
    const source = "前文\n\n|甲|Long|\n|:--|--:|\n|A|值|\n\n# 后文";
    const start = source.indexOf("|甲");
    const state = stateOf(source);
    const changes = tidyTableSource(state, start);
    expect(changes).not.toBeNull();
    const next = state.update({ changes: changes! }).state;
    expect(next.doc.toString()).toBe(
      "前文\n\n| 甲   | Long |\n| :--- | ---: |\n| A    | 值   |\n\n# 后文",
    );
    expect(tidyTableSource(next, start)).toBeNull();
    expect(tidyTableSource(stateOf("字面 意思 | 管道"), 0)).toBeNull();
  });

  it("不填补短行或删除超列，保留真实管道转义、换行、代码、公式和特殊空白", () => {
    const raw = `甲|乙\n-|-:\n\`a\\|b\`|$a\\|b$|额外<BR />行\n首列\\|值\n| 🙂 |\u00a0测试A\u00a0|`;
    const source = `标题\n\n${raw}\n\n结尾`;
    const start = source.indexOf("甲|乙");
    const state = stateOf(source);
    const old = parseTableAt(state, start)!;
    expect(old.sourceRows.map((row) => row.length)).toEqual([2, 3, 1, 2]);
    const changes = tidyTableSource(state, start);
    expect(changes).not.toBeNull();
    const next = state.update({ changes: changes! }).state;
    const table = parseTableAt(next, start)!;
    expect(table.sourceRows).toEqual(old.sourceRows);
    expect(table.alignments).toEqual(old.alignments);
    expect(table.delimiter).toHaveLength(2);
    expect(next.doc.toString()).toContain("\u00a0测试A\u00a0");
    expect(next.doc.toString()).toContain("`a\\|b`");
    expect(next.doc.toString()).toContain("$a\\|b$");
    expect(next.doc.toString()).toContain("额外<BR />行");
    expect(next.doc.toString().endsWith("\n\n结尾")).toBe(true);
    expect(tidyTableSource(next, start)).toBeNull();
  });

  it("共享段落位置支持文档首个块的 BOM 边界", () => {
    const state = stateOf("\uFEFF# 标题\n\n后文");
    const plan = planBlockParagraph({ from: 1, to: state.doc.line(1).to }, state.doc, "before");
    expect(plan).toEqual({ anchor: 1, changes: { from: 1, insert: "\n\n" } });
    const placed = state.update({ changes: plan.changes }).state;
    expect(
      placed.update({ changes: { from: plan.anchor, insert: "独立正文" } }).newDoc.toString(),
    ).toBe("\uFEFF独立正文\n\n# 标题\n\n后文");
  });

  it("在 Windows 换行文档中复用块后的空白写入行", () => {
    const state = stateOf("\uFEFF# 标题\r\n\r\n\r\n\r\n后文");
    const plan = planBlockParagraph({ from: 1, to: state.doc.line(1).to }, state.doc, "after");
    expect(plan).toEqual({ anchor: state.doc.line(3).from });
    expect(state.update({ changes: { from: plan.anchor, insert: "正文" } }).newDoc.toString()).toBe(
      "\uFEFF# 标题\n\n正文\n\n后文",
    );
  });

  it.each([
    ["文档起点", "before", "", "", "<caret>\n\n<table>"],
    ["文档终点", "after", "", "", "<table>\n\n<caret>"],
    ["末尾一个换行", "after", "", "\n", "<table>\n\n<caret>"],
    ["末尾两个换行", "after", "", "\n\n", "<table>\n\n<caret>"],
    ["开头一个换行", "before", "\n", "", "<caret>\n\n<table>"],
    ["开头两个换行", "before", "\n\n", "", "<caret>\n\n<table>"],
    ["后文有一个空行", "after", "", "\n\n后文", "<table>\n\n<caret>\n\n后文"],
    ["前文有一个空行", "before", "前文\n\n", "", "前文\n\n<caret>\n\n<table>"],
    ["紧邻下一标题", "after", "", "\n## 后文", "<table>\n\n<caret>\n\n## 后文"],
    ["紧邻上一标题", "before", "## 前文\n", "", "## 前文\n\n<caret>\n\n<table>"],
    ["复用表后空行", "after", "", "\n\n\n\n后文", "<table>\n\n<caret>\n\n后文"],
    ["复用表前空行", "before", "前文\n\n\n\n", "", "前文\n\n<caret>\n\n<table>"],
    ["保留表后的排版空白", "after", "", "\n \t\n\t \n后文", "<table>\n \t\n<caret>\n\t \n后文"],
    ["保留表前的排版空白", "before", "前文\n \t\n\t \n", "", "前文\n \t\n<caret>\n\t \n<table>"],
    [
      "不把不换行空格当作空白段落边界",
      "after",
      "",
      "\n\n\u00a0\n后文",
      "<table>\n\n<caret>\n\n\u00a0\n后文",
    ],
    ["相邻同内容表格", "after", "", "\n\n<table>", "<table>\n\n<caret>\n\n<table>"],
  ] as const)("在 %s 插入表格旁段落时保留各个源块", (_name, side, prefix, suffix, expected) => {
    const raw = "甲|乙\n:---|---:\nA\\|B|值";
    const initial = prefix + raw + suffix.replaceAll("<table>", raw);
    const target = expected.replaceAll("<table>", raw);
    const anchor = target.indexOf("<caret>");
    const state = stateOf(initial);
    const table = parseTableAt(state, prefix.length)!;
    expect(table).not.toBeNull();

    const plan = planTableParagraph(table, state.doc, side);
    const entry = state.update({ changes: plan.changes, selection: { anchor: plan.anchor } });
    expect(plan.anchor).toBe(anchor);
    expect(entry.newDoc.toString()).toBe(target.replace("<caret>", ""));
    if (entry.newDoc.eq(state.doc)) expect(plan.changes).toBeUndefined();

    const typed = entry.state.update({ changes: { from: plan.anchor, insert: "独立正文" } });
    expect(typed.newDoc.toString()).toBe(target.replace("<caret>", "独立正文"));
    const newStart = typed.changes.mapPos(entry.changes.mapPos(table.start, 1), 1);
    const unchanged = parseTableAt(typed.state, newStart);
    expect(unchanged?.rows).toEqual(table.rows);
    expect(typed.state.sliceDoc(unchanged!.start, unchanged!.end)).toBe(raw);
  });

  it("仅有表头和对齐分隔线时，表后段落仍不成为新数据行", () => {
    const raw = "甲|乙\n:---|---:";
    const state = stateOf(raw);
    const table = parseTableAt(state, 0)!;
    expect(table.rows).toHaveLength(1);
    const plan = planTableParagraph(table, state.doc, "after");
    const inserted = state.update({ changes: plan.changes }).state;
    const typed = inserted.update({ changes: { from: plan.anchor, insert: "独立正文" } }).state;
    expect(typed.doc.toString()).toBe(raw + "\n\n独立正文");
    expect(parseTableAt(typed, 0)?.rows).toEqual(table.rows);
  });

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
    expect(splitCells("| a |  | c |")[1]).toEqual({ text: "", from: 6, to: 6 });
    expect(splitCells("| a | b |  ").map((cell) => cell.text)).toEqual(["a", "b"]);
  });

  it("遵循 GFM 表格边界，代码围栏中相同的文本仍是代码", () => {
    const text =
      "```md\n| 示例 |\n| --- |\n| 代码 |\n```\n\n| 甲 | 乙 |\n| --- | --- |\n只填首列\n\n后记";
    const state = stateOf(text);
    expect(parseTableAt(state, state.doc.line(2).from)).toBeNull();
    const tables = findTables(state, 0, state.doc.length);
    expect(tables).toHaveLength(1);
    expect(tables[0]?.rows).toEqual([["甲", "乙"], ["只填首列"]]);
    expect(tables[0]?.end).toBe(state.doc.line(9).to);
  });

  it("表格行跳转按真实源码范围确定单元格，跳过分隔行与补齐的空列", () => {
    const state = stateOf(
      "前文\n\n  | 甲 | 乙 | 丙 |\n| --- | --- | --- |\n|  左  |  右  |  |  \n短行\n\n后文",
    );
    const header = state.doc.line(3);
    const data = state.doc.line(5);
    const short = state.doc.line(6);
    const result = (row: number, col: number, caret: number) => ({
      tableStart: header.from,
      row,
      col,
      caret,
    });

    expect(tableCellAtSource(state, header.from)).toEqual(result(0, 0, 0));
    expect(tableCellAtSource(state, header.from + header.text.indexOf("乙"))).toEqual(
      result(0, 1, 0),
    );
    expect(tableCellAtSource(state, state.doc.line(4).from)).toBeNull();
    const separator = data.from + data.text.indexOf("|", 1);
    expect(tableCellAtSource(state, separator)).toEqual(result(1, 0, 1));
    expect(tableCellAtSource(state, separator + 1)).toEqual(result(1, 1, 0));
    expect(tableCellAtSource(state, data.to)).toEqual(result(1, 2, 0));
    expect(tableCellAtSource(state, short.to)).toEqual(result(2, 0, 2));
    expect(tableCellAtSource(state, state.doc.line(7).from)).toBeNull();
    expect(tableCellAtSource(state, state.doc.line(8).from)).toBeNull();
  });

  it("按原始单元格内容映射管道、反斜杠和数学语法，并保留代理对边界", () => {
    const left = String.raw`A\|🙂\\B`;
    const math = String.raw`$\frac{x}{y}\|z$`;
    const state = stateOf(`| 甲 | 乙 |\n| --- | --- |\n| ${left} | ${math} |`);
    const data = state.doc.line(3);
    const point = (source: string) => data.from + data.text.indexOf(source);
    const result = (col: number, caret: number) => ({ tableStart: 0, row: 1, col, caret });

    expect(tableCellAtSource(state, point(String.raw`\|🙂`))).toEqual(result(0, 1));
    expect(tableCellAtSource(state, point("|🙂"))).toEqual(result(0, 1));
    expect(tableCellAtSource(state, point("🙂") + 1)).toEqual(result(0, 2));
    expect(tableCellAtSource(state, point("🙂") + 2)).toEqual(result(0, 4));
    expect(tableCellAtSource(state, point("B"))).toEqual(result(0, 5));
    expect(tableCellAtSource(state, point("z"))).toEqual(result(1, math.indexOf("z") - 1));
  });

  it("不会把普通文本、围栏代码或引用中的表格定位为可编辑单元格", () => {
    const nested = "> | 甲 |\n> | --- |\n> | 乙 |";
    const state = stateOf(`普通行 | 文本\n\n\`\`\`md\n${TABLE}\`\`\`\n\n${nested}`);
    expect(tableCellAtSource(state, 0)).toBeNull();
    expect(tableCellAtSource(state, state.doc.line(6).from)).toBeNull();
    expect(tableCellAtSource(state, state.doc.length)).toBeNull();
    expect(tableCellAtSource(state, -1)).toBeNull();
    expect(tableCellAtSource(state, state.doc.length + 1)).toBeNull();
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

  it("只转义表格管道，保留下标转义空格和逐字 TeX 内容", () => {
    const value = String.raw`==a|b== H~long\ text~ X^a\\\ b^ <u>说明</u> $\frac{x}{y} + a|b$`;
    const encoded = String.raw`==a\|b== H~long\ text~ X^a\\\ b^ <u>说明</u> $\frac{x}{y} + a\|b$`;
    expect(encodeTablePipes(value)).toBe(encoded);
    expect(encodeTablePipes(encoded)).toBe(encoded);
    expect(decodeTablePipes(encoded)).toBe(value);
    expect(escapeEditedCellText(value)).toBe(encoded);
    expect(unescapeCellText(encoded)).toBe(value);
  });

  it("编辑表示保留行内代码和 TeX 的反斜杠，仅解码普通反斜杠和表格管道", () => {
    const code = "``" + String.raw`a\\b\\\|c\\\d` + "``";
    const tex = String.raw`$\begin{matrix}a\\b\end{matrix}$`;
    const plain = String.raw`普通\\文字\|管道`;
    const source = `${code} ${tex} ${plain}`;
    const draft = `${"``" + String.raw`a\\b\\|c\\\d` + "``"} ${tex} ${String.raw`普通\文字|管道`}`;
    const state = stateOf(`| 名称 | 相邻列 |\n| --- | --- |\n| ${source} | 原文 |`);
    const table = parseTableAt(state, 0)!;
    expect(table.rows[1]).toEqual([draft, "原文"]);
    expect(table.sourceRows[1]).toEqual([source, "原文"]);
    expect(escapeEditedCellText(draft + " 新增")).toBe(source + " 新增");

    const range = table.rowRanges[1]![0]!;
    for (const character of ["b", "c", "d", "普", "管"]) {
      // Use the first occurrence in the code/text. Moving the caret into the code
      // must account for only the structural pipe escape, never its literal slashes.
      const sourceOffset = source.indexOf(character);
      const nativeOffset = draft.indexOf(character);
      expect(tableCellAtSource(state, range.from + sourceOffset)?.caret).toBe(nativeOffset);
      expect(tableCellSourceRange(source, { from: nativeOffset, to: nativeOffset + 1 })).toEqual({
        from: sourceOffset,
        to: sourceOffset + 1,
      });
    }
    const pipe = draft.indexOf("|");
    expect(tableCellSourceRange(source, { from: pipe, to: pipe + 1 })).toEqual({
      from: source.indexOf("|") - 1,
      to: source.indexOf("|") + 1,
    });
  });

  it("转义的反引号和未闭合的反引号保留普通文字的反斜杠规则", () => {
    const source = "\\`escaped " + String.raw`a\\b` + "\\` `unfinished " + String.raw`c\\d`;
    const draft = "\\`escaped " + String.raw`a\b` + "\\` `unfinished " + String.raw`c\d`;
    expect(unescapeCellText(source)).toBe(draft);
    expect(escapeEditedCellText(draft)).toBe(source);
  });

  it("增删行列保留附近文本及未编辑的行列", () => {
    const state = stateOf(`# 标题\n\n${TABLE}\n后记\n`);
    const table = findTables(state, 0, state.doc.length)[0]!;
    const apply = (action: Parameters<typeof mutateTable>[2], index: number) =>
      state.update({ changes: mutateTable(table, state.doc, action, index)! }).state;
    const insertedRow = apply("add-row", 2);
    expect(insertedRow.doc.line(7).text).toBe("|  |  |  |");
    expect(parseTableAt(insertedRow, table.start)?.rows).toHaveLength(4);
    const addedColumn = apply("add-column", 1);
    expect(addedColumn.doc.line(3).text).toBe("| 名称 | 数量 |  | 说明 |");
    expect(addedColumn.doc.line(4).text).toBe("| :--- | ---: | --- | :---: |");

    const deletedRow = apply("delete-row", 2);
    expect(deletedRow.doc.toString()).toBe(
      state.doc.toString().replace("| 白菜 | 12 | 蔬菜 |\n", ""),
    );
    const deletedColumn = apply("delete-column", 1);
    expect(deletedColumn.doc.line(3).text).toBe("| 名称 | 说明 |");
    expect(deletedColumn.doc.line(4).text).toBe("| :--- | :---: |");
    expect(mutateTable(table, state.doc, "delete-row", 0)).toBeNull();
    expect(mutateTable(table, state.doc, "delete-column", 0)).not.toBeNull();
  });

  it("在数据行上方插入一行，保护表头并保留原写法和邻近段落", () => {
    const source = "# 前文\n\n 甲|乙  \n :----|---:  \n裸行\n甲\\|乙|**尾**  \n\n后记";
    const state = stateOf(source);
    const table = parseTableAt(state, state.doc.line(3).from)!;
    const addBefore = (row: number) => mutateTable(table, state.doc, "add-row-before", row);
    const first = state.update({ changes: addBefore(1)! }).state;
    const last = state.update({ changes: addBefore(2)! }).state;
    expect(first.doc.toString()).toBe(source.replace("\n裸行", "\n|  |  |\n裸行"));
    expect(last.doc.toString()).toBe(source.replace("\n甲\\|乙", "\n|  |  |\n甲\\|乙"));
    expect(parseTableAt(last, table.start)?.sourceRows).toEqual([
      ["甲", "乙"],
      ["裸行"],
      ["", ""],
      [String.raw`甲\|乙`, "**尾**"],
    ]);
    expect(parseTableAt(last, table.start)?.alignments).toEqual(["left", "right"]);
    for (const row of [-1, 0, 1.5, table.rows.length]) expect(addBefore(row)).toBeNull();
  });

  it("在指定列左侧插入，原有对齐随列移动且短行保留正确位置", () => {
    const source = "甲|乙|丙  \n:-----|:---:|--:  \n孤行\nX\\|Y|Z|P  \n\n后文";
    const state = stateOf(source);
    const table = parseTableAt(state, 0)!;
    const addBefore = (column: number) =>
      mutateTable(table, state.doc, "add-column-before", column);
    const first = state.update({ changes: addBefore(0)! }).state;
    expect(first.doc.toString()).toBe(
      "||甲|乙|丙  \n---|:-----|:---:|--:  \n|  |孤行\n||X\\|Y|Z|P  \n\n后文",
    );
    expect(parseTableAt(first, 0)?.alignments).toEqual(["none", "left", "center", "right"]);
    const last = state.update({ changes: addBefore(2)! }).state;
    expect(last.doc.toString()).toBe(
      "甲|乙||丙  \n:-----|:---:|---|--:  \n孤行\nX\\|Y|Z||P  \n\n后文",
    );
    for (const column of [-1, 0.5, table.columnCount]) expect(addBefore(column)).toBeNull();

    const one = stateOf("| 标题 |\n| ---: |\n| 唯一 |\n");
    const inserted = one.update({
      changes: mutateTable(parseTableAt(one, 0)!, one.doc, "add-column-before", 0)!,
    }).state;
    expect(parseTableAt(inserted, 0)?.sourceRows).toEqual([
      ["", "标题"],
      ["", "唯一"],
    ]);
    expect(parseTableAt(inserted, 0)?.alignments).toEqual(["none", "right"]);
  });

  it("增删行和只调整行数时保留表头、分隔线和其他行原样", () => {
    const source = [
      "# 前文",
      "",
      " 甲|乙|丙  ",
      " :----|---:|:--:  ",
      "裸行",
      "a\\|b|  **中**  | 尾  ",
      "",
      "后记",
    ].join("\n");
    const state = stateOf(source);
    const table = parseTableAt(state, state.doc.line(3).from)!;
    expect(table.rows).toHaveLength(3);
    const inserted = state.update({
      changes: mutateTable(table, state.doc, "add-row", 0)!,
    }).state;
    expect(inserted.doc.toString()).toBe(source.replace("\n裸行\n", "\n|  |  |  |\n裸行\n"));
    const deleted = state.update({
      changes: mutateTable(table, state.doc, "delete-row", 1)!,
    }).state;
    expect(deleted.doc.toString()).toBe(source.replace("裸行\n", ""));
    const double = state.update({ changes: resizeTable(table, state.doc, 3, 4)! }).state;
    expect(double.doc.toString()).toBe(
      source.replace("\n\n后记", "\n|  |  |  |\n|  |  |  |\n\n后记"),
    );
    const shrunk = state.update({ changes: resizeTable(table, state.doc, 3, 0)! }).state;
    expect(shrunk.doc.toString()).toBe(source.replace("裸行\na\\|b|  **中**  | 尾  \n", ""));
    expect(parseTableAt(shrunk, table.start)?.rows).toHaveLength(1);
    expect(resizeTable(table, state.doc, 3, 2)).toEqual([]);
  });

  it("用原分隔符增列、删列，保留空缺短行、转义管道和对齐标记", () => {
    const source = "甲|乙|丙  \n:-----|:---:|--:  \n孤行\nX\\|Y|Z|P  \n\n后文";
    const state = stateOf(source);
    const table = parseTableAt(state, 0)!;
    const added = state.update({
      changes: mutateTable(table, state.doc, "add-column", 1)!,
    }).state;
    expect(added.doc.toString()).toBe(
      "甲|乙||丙  \n:-----|:---:|---|--:  \n孤行\nX\\|Y|Z||P  \n\n后文",
    );
    const enlarged = parseTableAt(added, 0)!;
    expect(enlarged.alignments).toEqual(["left", "center", "none", "right"]);
    const deleted = added.update({
      changes: mutateTable(enlarged, added.doc, "delete-column", 2)!,
    }).state;
    expect(deleted.doc.toString()).toBe(source);
  });

  it("收窄表格时保留危险首列和裸行的表格边界", () => {
    const source = "甲|乙|丙\n---|---:|---\n原值|# 标题|尾\n裸行\n末行|右\\|保留|尾\n\n后文";
    const state = stateOf(source);
    const table = parseTableAt(state, 0)!;
    const updated = state.update({
      changes: mutateTable(table, state.doc, "delete-column", 0)!,
    }).state;
    expect(updated.doc.toString()).toBe("乙|丙\n---:|---\n|# 标题|尾\n|  |\n右\\|保留|尾\n\n后文");
    const reparsed = parseTableAt(updated, 0)!;
    expect(reparsed.rows).toEqual([["乙", "丙"], ["# 标题", "尾"], [""], ["右|保留", "尾"]]);
    const resized = updated.update({
      changes: resizeTable(reparsed, updated.doc, 1, 2)!,
    }).state;
    expect(resized.doc.toString()).toBe("|乙\n|---:|\n|# 标题\n|  |\n\n后文");
    expect(parseTableAt(resized, 0)?.rows).toEqual([["乙"], ["# 标题"], [""]]);
    expect(resizeTable(table, state.doc, 0, 2)).toBeNull();
  });

  it("删除唯一超宽的末行时仅补齐表头，保留指定列数及其他短行", () => {
    const source = "甲|乙  \n:------|---:  \n孤行\n旧|保留|额外\n\n后文";
    const state = stateOf(source);
    const table = parseTableAt(state, 0)!;
    expect(table.columnCount).toBe(3);
    const resized = state.update({ changes: resizeTable(table, state.doc, 3, 1)! }).state;
    expect(resized.doc.toString()).toBe("甲|乙||  \n:------|---:|---  \n孤行\n\n后文");
    expect(parseTableAt(resized, 0)?.columnCount).toBe(3);
    const deleted = state.update({
      changes: mutateTable(table, state.doc, "delete-row", 2)!,
    }).state;
    expect(deleted.doc.toString()).toBe(source.replace("旧|保留|额外\n", ""));
    expect(parseTableAt(deleted, 0)?.columnCount).toBe(2);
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

  it("双向重排行时原样移动数据行，保留表头、分隔线和表外文本", () => {
    const prefix = "# 前文\n\n| 甲 | 乙 |\n| :--- | ---: |\n";
    const rows = ["|  苹果  | 2 |", "只填首列", "| 白菜 | **蔬菜** \\| 生鲜 |  "];
    const suffix = "\n\n后文";
    const source = prefix + rows.join("\n") + suffix;
    const state = stateOf(source);
    const start = state.doc.line(3).from;
    const changes = moveTableItem(parseTableAt(state, start)!, state.doc, "row", 1, 3);
    const moved = state.update({ changes: changes! }).state;
    expect(moved.doc.toString()).toBe(prefix + [rows[1], rows[2], rows[0]].join("\n") + suffix);
    const restore = moveTableItem(parseTableAt(moved, start)!, moved.doc, "row", 3, 1);
    expect(moved.update({ changes: restore! }).state.doc.toString()).toBe(source);
  });

  it("每列的表头、原始对齐分隔符和单元格 Markdown 一起移动", () => {
    const state = stateOf(
      [
        "# 前文",
        "",
        "| 名称 | 数量 | 说明 |",
        "| :----- | ---: | :--: |",
        "| 苹果 \\| 香蕉 |  3  | **水果** |",
        "| 白菜 | 12 | _蔬菜_ |",
        "",
        "后文",
      ].join("\n"),
    );
    const start = state.doc.line(3).from;
    const changes = moveTableItem(parseTableAt(state, start)!, state.doc, "column", 0, 2);
    const moved = state.update({ changes: changes! }).state;
    expect(moved.doc.toString()).toBe(
      [
        "# 前文",
        "",
        "| 数量 | 说明 | 名称 |",
        "| ---: | :--: | :----- |",
        "| 3 |  **水果**  | 苹果 \\| 香蕉 |",
        "| 12 | _蔬菜_ | 白菜 |",
        "",
        "后文",
      ].join("\n"),
    );
    expect(parseTableAt(moved, start)?.alignments).toEqual(["right", "center", "left"]);
  });

  it("重排列时保留额外源码并补齐受影响的短行", () => {
    const state = stateOf("甲|乙\n:---|---:\n孤行\n旧|右|**额外**\n\n后文");
    const changes = moveTableItem(parseTableAt(state, 0)!, state.doc, "column", 2, 0);
    const moved = state.update({ changes: changes! }).state;
    expect(moved.doc.toString()).toBe(
      "|  | 甲 | 乙 |\n| --- | :--- | ---: |\n|  | 孤行 |  |\n**额外**|旧|右\n\n后文",
    );
    expect(parseTableAt(moved, 0)?.rows).toEqual([
      ["", "甲", "乙"],
      ["", "孤行", ""],
      ["**额外**", "旧", "右"],
    ]);
  });

  it("空边缘与尾反斜杠移列后仍维持正确分列", () => {
    const state = stateOf("甲| |乙\n---|---|---\n旧|中间|路径\\");
    const original = parseTableAt(state, 0)!;
    const leading = moveTableItem(original, state.doc, "column", 1, 0);
    const leadingState = state.update({ changes: leading! }).state;
    expect(parseTableAt(leadingState, 0)?.rows[0]).toEqual(["", "甲", "乙"]);
    const trailing = moveTableItem(original, state.doc, "column", 1, 2);
    const trailingState = state.update({ changes: trailing! }).state;
    expect(parseTableAt(trailingState, 0)?.rows[0]).toEqual(["甲", "乙", ""]);
    const backslash = moveTableItem(original, state.doc, "column", 2, 0);
    const backslashState = state.update({ changes: backslash! }).state;
    expect(backslashState.doc.line(3).text).toBe("路径\\ |旧|中间");
    expect(parseTableAt(backslashState, 0)?.rows[1]).toEqual(["路径\\", "旧", "中间"]);
  });

  it("裸行列首移入块标记时加外框，保持 GFM 表格结构", () => {
    const markers = [
      "# 标题",
      "> 引用",
      "- 列表",
      "1. 列表",
      "~~~",
      "<!-- 注释 -->",
      "[链接]: /path",
    ];
    const state = stateOf(
      ["甲|乙", ":---|---:", ...markers.map((marker) => "原值|" + marker)].join("\n"),
    );
    const table = parseTableAt(state, 0)!;
    const changes = moveTableItem(table, state.doc, "column", 1, 0);
    const moved = state.update({ changes: changes! }).state;
    expect(moved.doc.toString()).toBe(
      ["乙|甲", "---:|:---", ...markers.map((marker) => "| " + marker + " | 原值 |")].join("\n"),
    );
    expect(parseTableAt(moved, 0)?.rows.slice(1)).toEqual(
      markers.map((marker) => [marker, "原值"]),
    );
  });

  it("拒绝把表头作为数据行拖动，也拒绝无效重排位置", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    expect(moveTableItem(table, state.doc, "row", 0, 1)).toBeNull();
    expect(moveTableItem(table, state.doc, "row", 1, 0)).toBeNull();
    expect(moveTableItem(table, state.doc, "column", 0, 3)).toBeNull();
    expect(moveTableItem(table, state.doc, "column", 0, 0)).toBeNull();
    expect(moveTableItem(table, state.doc, "column", 0, 0.5)).toBeNull();
  });

  it("单值填充只补到所选列，保留不齐行中已有的原文及额外列", () => {
    const raw = [
      "前文",
      "",
      "甲|乙|丙",
      ":---|---:|---",
      "孤行\\",
      "|隔  |  数  | 金 | **尾巴** |",
      "| 其他行 |仍不补齐|",
      "",
      "后文",
    ].join("\n");
    const state = stateOf(raw);
    const table = parseTableAt(state, raw.indexOf("甲|乙"))!;
    const region = { top: 1, bottom: 2, left: 1, right: 2 };
    const changes = fillTableRegion(table, state, region, "值|内容");
    expect(changes).not.toBeNull();
    const next = state.update({ changes: changes! }).state;
    expect(next.doc.toString()).toBe(
      raw
        .replace("孤行\\", "孤行\\ | 值\\|内容 | 值\\|内容 |")
        .replace(" 数  | 金 |", " 值\\|内容  | 值\\|内容 |"),
    );
    expect(parseTableAt(next, table.start)?.columnCount).toBe(table.columnCount);
    expect(fillTableRegion(table, state, { ...region, top: 0, right: 3 }, "值")).toBeNull();
    expect(fillTableRegion(table, state, region, "字".repeat(300_000))).toBeNull();
  });

  it("单值填充可给裸行写入横线内容，且不会变成主题分隔线", () => {
    const raw = "甲|乙\n---|---\n孤行\n旧|尾\n\n后文";
    const state = stateOf(raw);
    const table = parseTableAt(state, 0)!;
    const changes = fillTableRegion(table, state, { top: 1, bottom: 2, left: 0, right: 0 }, "---");
    expect(changes).not.toBeNull();
    expect(state.update({ changes: changes! }).state.doc.toString()).toBe(
      "甲|乙\n---|---\n| --- |\n---|尾\n\n后文",
    );
  });

  it("原位粘贴只改目标单元格范围，保留相邻文本和表格排版", () => {
    const source = String.raw`# 前言

甲 | 乙 | 丙
:---|---:|:---:
苹果 |   3  | **保留** \| C:\\notes
白菜 |  12 | _同样保留_

后记
`;
    const state = stateOf(source);
    const table = findTables(state, 0, state.doc.length)[0]!;
    const changes = pasteTableCells(table, state.doc, 1, 0, [
      ["a|b", String.raw`\*字面\*`],
      ["第一行\r\n第二行", ""],
    ]);
    expect(changes).not.toBeNull();
    expect(state.update({ changes: changes! }).state.doc.toString()).toBe(
      source
        .replace("苹果 |   3 ", String.raw`a\|b |   \*字面\* `)
        .replace("白菜 |  12", "第一行<br>第二行 |  "),
    );
  });

  it("将反向选择解析为矩形，清空内容时保留附近文字、空格和对齐", () => {
    const source = String.raw`# 前言

| 名称 | 数量 |  说明  |
| :--- | ---: | :---: |
| 苹果 |   3  | **保留** \| 路径 |
| 白菜 |  12 | _保留_ |

后记`;
    const state = stateOf(source);
    const table = findTables(state, 0, state.doc.length)[0]!;
    const region = tableCellRegion({ row: 2, col: 1 }, { row: 1, col: 0 });
    expect(region).toEqual({ top: 1, bottom: 2, left: 0, right: 1 });
    const updated = state.update({ changes: clearTableRegion(table, region, state.doc)! }).state;
    expect(updated.doc.toString()).toBe(
      source.replace("苹果", "").replace("3 ", " ").replace("白菜", "").replace("12", ""),
    );
    expect(parseTableAt(updated, table.start)?.alignments).toEqual(table.alignments);
  });

  it("清空未加边框的表头、数据行边缘和裸行后仍是同一张表格", () => {
    const state = stateOf(String.raw`甲|乙|丙
:---|---:|:---:
左|  **中**  |右\|
裸行

后记`);
    const table = parseTableAt(state, 0)!;
    const region = { top: 0, bottom: 2, left: 0, right: 0 };
    const cleared = state.update({ changes: clearTableRegion(table, region, state.doc)! }).state;
    expect(cleared.doc.toString()).toBe(
      String.raw`| |乙|丙
:---|---:|:---:
| |  **中**  |右\|
|  |

后记`,
    );
    const firstPass = parseTableAt(cleared, 0)!;
    expect(firstPass.rows).toEqual([["", "乙", "丙"], ["", "**中**", "右|"], [""]]);
    const right = { top: 1, bottom: 1, left: 2, right: 2 };
    const updated = cleared.update({
      changes: clearTableRegion(firstPass, right, cleared.doc)!,
    }).state;
    expect(updated.doc.line(3).text).toBe("| |  **中**  | |");
    expect(parseTableAt(updated, 0)?.rows[1]).toEqual(["", "**中**", ""]);
  });

  it("拒绝无效矩形，清空空格或短行的缺失单元格时无需改变源码", () => {
    const state = stateOf("甲|乙|丙\n---|---|---\n裸行\n|  | 填写 |  |");
    const table = parseTableAt(state, 0)!;
    const region = { top: 1, bottom: 1, left: 1, right: 2 };
    expect(clearTableRegion(table, region, state.doc)).toEqual([]);
    expect(
      clearTableRegion(table, { ...region, top: 2, bottom: 2, left: 0, right: 0 }, state.doc),
    ).toEqual([]);
    expect(clearTableRegion(table, { ...region, top: 2 }, state.doc)).toBeNull();
    expect(clearTableRegion(table, { ...region, right: 3 }, state.doc)).toBeNull();
    expect(clearTableRegion(table, { ...region, left: 1.5 }, state.doc)).toBeNull();
  });

  it("矩形越界时扩展行列，保留表头、对齐和未改动的源码", () => {
    const state = stateOf(`# 前言\n\n${TABLE}\n后记`);
    const table = findTables(state, 0, state.doc.length)[0]!;
    const changes = pasteTableCells(table, state.doc, 2, 2, [
      ["**甲**", "乙 | 丙"],
      [String.raw`$\frac{x}{y}$`, "丁"],
    ]);
    expect(changes).not.toBeNull();
    expect(state.update({ changes: changes! }).state.doc.toString()).toBe(
      `# 前言

| 名称 | 数量 | 说明 |  |
| :--- | ---: | :---: | --- |
| 苹果 | 3 | 水果 |  |
| 白菜 | 12 | **甲** | 乙 \\| 丙 |
|  |  | $\\frac{x}{y}$ | 丁 |

后记`,
    );
  });

  it("补齐短行与超宽原始行时保留原有单元格", () => {
    const short = stateOf("甲 | 乙\n--- | ---\n只填首列\n\n后记");
    const padded = pasteTableCells(parseTableAt(short, 0)!, short.doc, 1, 1, [["补全"]]);
    expect(short.update({ changes: padded! }).state.doc.line(3).text).toBe("| 只填首列 | 补全 |");

    const extra = stateOf("| 甲 | 乙 |\n| :--- | ---: |\n| 原值 | 保留 | **额外源码** |");
    const changed = pasteTableCells(parseTableAt(extra, 0)!, extra.doc, 1, 0, [["新值"]]);
    const updated = extra.update({ changes: changed! }).state;
    expect(updated.doc.line(2).text).toBe("| :--- | ---: | --- |");
    expect(updated.doc.line(3).text).toBe("| 新值 | 保留 | **额外源码** |");

    const tight = stateOf("甲|乙\n---|---\n旧|保留");
    const trailingEscape = pasteTableCells(parseTableAt(tight, 0)!, tight.doc, 1, 0, [["路径\\"]]);
    const retained = tight.update({ changes: trailingEscape! }).state;
    expect(retained.doc.line(3).text).toBe("路径\\\\|保留");
    expect(parseTableAt(retained, 0)?.rows[1]).toEqual(["路径\\", "保留"]);
  });

  it.each(["# 标题", "- 列表", "1. 有序列表", "", "   ", "    缩进", "路径\\"])(
    "粘贴到无边框表格时保留首尾单元格和后续各行（%j）",
    (value) => {
      const state = stateOf("甲|乙\n:---|---:\n旧值|结尾\\|\n保留|**邻居**\n\n后记");
      const table = parseTableAt(state, 0)!;
      const changes = pasteTableCells(table, state.doc, 0, 0, [
        ["", ""],
        [value, ""],
      ]);
      const updated = state.update({ changes: changes! }).state;
      const next = parseTableAt(updated, 0);
      expect(next?.rows).toEqual([
        ["", ""],
        [value.trim(), ""],
        ["保留", "**邻居**"],
      ]);
      expect(next?.alignments).toEqual(["left", "right"]);
      expect(updated.doc.sliceString(updated.doc.line(4).from)).toBe("保留|**邻居**\n\n后记");
    },
  );

  it("拒绝尺寸越界及无效矩形，仍可编辑已有的超宽表格", () => {
    const state = stateOf(TABLE);
    const table = parseTableAt(state, 0)!;
    expect(pasteTableCells(table, state.doc, 1, 0, [])).toBeNull();
    expect(pasteTableCells(table, state.doc, 1, 0, [["宽", "窄"], ["不一致"]])).toBeNull();
    expect(pasteTableCells(table, state.doc, 3, 0, [["不存在"]])).toBeNull();
    expect(
      pasteTableCells(table, state.doc, 1, 1, [
        Array.from({ length: MAX_PASTE_COLUMNS }, () => "列"),
      ]),
    ).toBeNull();
    expect(
      pasteTableCells(
        table,
        state.doc,
        1,
        0,
        Array.from({ length: MAX_PASTE_ROWS }, () => ["行"]),
      ),
    ).toBeNull();

    const width = MAX_PASTE_COLUMNS + 1;
    const wide = stateOf(
      ["标题", "---", "数据"].map((cell) => serializeRow(Array(width).fill(cell))).join("\n"),
    );
    const existing = parseTableAt(wide, 0)!;
    const changes = pasteTableCells(existing, wide.doc, 1, width - 1, [["尾列"]]);
    expect(wide.update({ changes: changes! }).state.doc.line(3).text).toMatch(/\| 尾列 \|$/);
    expect(pasteTableCells(existing, wide.doc, 1, width - 1, [["甲", "乙"]])).toBeNull();
  });
});

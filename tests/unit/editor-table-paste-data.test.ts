// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import type { ClipboardDocument } from "@/features/editor/markdown/clipboard-origin";
import {
  MAX_PASTE_COLUMNS,
  MAX_PASTE_ROWS,
  readStandaloneTableClipboardGrid,
  readTableClipboardGrid,
  readTableStructureClipboard,
  tableClipboardPayload,
  writeStructuredTableClipboard,
} from "@/features/editor/markdown/table-clipboard";
import { renderTableInline } from "@/features/editor/markdown/table-inline";
import { markdownToClipboardHtml } from "@/features/editor/markdown/rich-clipboard";
import { encodeTablePipes } from "@/features/editor/markdown/table-model";

function grid(
  text: string,
  html = "",
  tsv = "",
  allowSingleCell = false,
  target?: ClipboardDocument,
) {
  const values: Record<string, string> = {
    "text/plain": text,
    "text/html": html,
    "text/tab-separated-values": tsv,
  };
  return readTableClipboardGrid(
    { getData: (type) => values[type] ?? "" },
    document,
    allowSingleCell,
    target,
  );
}

function htmlOnlyGrids(html: string, target?: ClipboardDocument) {
  const data = { getData: (type: string) => (type === "text/html" ? html : "") };
  return [
    readTableClipboardGrid(data, document, false, target),
    readStandaloneTableClipboardGrid(data, document, false, target),
  ];
}

const marker = "data-quicknote-table-structure";

function readStructure(html: string, target?: ClipboardDocument) {
  const data = { getData: (type: string) => (type === "text/html" ? html : "") };
  return readTableStructureClipboard(data, document, target);
}

function tableMarkup(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.querySelector("table")!;
}

describe("cross-note table clipboard destinations", () => {
  const source = {
    workspaceId: "11111111-1111-4111-8111-111111111111",
    notePath: "first/notes/source.md",
  };
  const target = { ...source, notePath: "second/target.md" };
  const foreign = { ...target, workspaceId: "22222222-2222-4222-8222-222222222222" };

  it("retains a guarded outbound note link with its fragment while keeping absolute links inert", () => {
    const rows = [
      ["[外部笔记](../../outside.md#part)", "[绝对路径](/private.md)"],
      ["[站外路径](//host/private.md)", "其他内容"],
    ];
    const rich = tableClipboardPayload(rows, true, {}, [], undefined, {
      ...source,
      notePath: "docs/from.md",
    });
    const anchors = Array.from(tableMarkup(rich.html).querySelectorAll("a"));
    expect(anchors.map((link) => link.getAttribute("href"))).toEqual(["../../outside.md#part"]);
    const pasted = {
      rows: [
        ["[外部笔记](../../docs/../../outside.md#part)", "绝对路径"],
        ["站外路径", "其他内容"],
      ],
    };
    const nested = { ...target, notePath: "deeper/nested/to.md" };
    expect(htmlOnlyGrids(rich.html, nested)).toEqual([pasted, pasted]);
  });

  it("keeps rich grid link and image destinations in both paste routes without activating images", () => {
    const rows = [
      ["**[章节](../data/topic.md#leaf)**", '![样图](../media/plot%23%25.png "图题")'],
      ["`[字面](../data/topic.md)`", "[本页](#section)"],
    ];
    const rich = tableClipboardPayload(rows, true, {}, [], undefined, source);
    const ordinary = tableClipboardPayload(rows, true, {});
    expect(rich.text).toBe(ordinary.text);
    expect(tableMarkup(rich.html).querySelector("img")).toBeNull();
    expect(tableMarkup(rich.html).querySelector("th:nth-child(2)")?.textContent).toBe("样图");

    const rebased = {
      rows: [
        [
          "**[章节](../first/data/topic.md#leaf)**",
          '![样图](../first/media/plot%23%25.png "图题")',
        ],
        rows[1],
      ],
    };
    expect(htmlOnlyGrids(rich.html, target)).toEqual([rebased, rebased]);
    expect(htmlOnlyGrids(rich.html, source)).toEqual([{ rows }, { rows }]);
    const publicRows = { rows: [[rows[0]![0], "样图"], rows[1]] };
    expect(htmlOnlyGrids(rich.html, foreign)).toEqual([publicRows, publicRows]);
    expect(grid(rich.text, "", "", false, target)).toEqual(grid(rich.text));
  });

  it("rebases copied row source and selectively resolves references without changing same-note raw cells", () => {
    const rows = [[String.raw`**[章节][section]** 甲\|乙`, "![样图][picture]"]];
    const alignments = ["left", "right"] as const;
    const references = {
      SECTION: { href: "../data/topic.md#leaf", title: "" },
      PICTURE: { href: "../media/plot%23%25.png", title: "图题" },
      UNUSED: { href: "../data/never-disclose.md", title: "未复制" },
    };
    const rich = tableClipboardPayload(rows, false, references, alignments, "row", source);
    expect(rich.html).not.toContain("never-disclose");
    const expected = { axis: "row", rows, alignments };
    expect(readStructure(rich.html, source)).toEqual(expected);
    expect(readStructure(rich.html, foreign)).toEqual(expected);
    const rebased = readStructure(rich.html, target);
    expect(rebased).toEqual({
      ...expected,
      rows: [
        [
          String.raw`**[章节](<../first/data/topic.md#leaf>)** 甲\|乙`,
          '![样图](<../first/media/plot%23%25.png> "图题")',
        ],
      ],
    });
  });
});

describe("whole row and column clipboard structure", () => {
  it("reports whether a marker actually fits and keeps normal HTML when it does not", () => {
    const rows = [["短行"]];
    const alignments = ["none"] as const;
    expect(tableClipboardPayload(rows, false, {}, alignments, "row").structured).toBe(true);
    expect(tableClipboardPayload(rows, false, {}, alignments).structured).toBe(false);
    expect(tableClipboardPayload(rows, false, {}, alignments, "column").structured).toBe(false);

    const large = [["x".repeat(1_100_000)]];
    const payload = tableClipboardPayload(large, false, {}, alignments, "row");
    const ordinary = tableClipboardPayload(large, false, {}, alignments);
    expect(payload).toEqual(ordinary);
    expect(payload.structured).toBe(false);
    expect(readStructure(payload.html)).toBeNull();
  });

  it("writes the exact rich item and never falls back to text for structural cuts", async () => {
    class TestClipboardItem {
      constructor(readonly formats: Record<string, Blob>) {}
    }
    const textOf = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
    vi.stubGlobal("ClipboardItem", TestClipboardItem);
    try {
      const write = vi.fn<Clipboard["write"]>();
      const writeText = vi.fn();
      const clipboard = { write, writeText };
      const denied = new DOMException("剪贴板权限被拒绝", "NotAllowedError");
      const payload = tableClipboardPayload([["**内容**"]], false, {}, ["none"], "row");
      write.mockRejectedValueOnce(denied).mockResolvedValueOnce(undefined);
      await expect(writeStructuredTableClipboard(payload, clipboard)).rejects.toBe(denied);
      await expect(writeStructuredTableClipboard(payload, clipboard)).resolves.toBeUndefined();
      const [item] = write.mock.lastCall![0] as unknown as TestClipboardItem[];
      const formats = item!.formats;
      expect(Object.keys(formats)).toEqual(["text/plain", "text/html"]);
      expect(await textOf(formats["text/plain"]!)).toBe(payload.text);
      expect(await textOf(formats["text/html"]!)).toBe(payload.html);

      await expect(writeStructuredTableClipboard(payload, undefined)).rejects.toThrow();
      const ordinary = tableClipboardPayload([["内容"]], false, {}, ["none"]);
      await expect(writeStructuredTableClipboard(ordinary, clipboard)).rejects.toThrow();
      expect(write).toHaveBeenCalledTimes(2);
      expect(writeText).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps normal TSV and rendered HTML while round-tripping raw Markdown from a copied row", () => {
    const rows = [['**甲** & "原文"<br>乙', String.raw`直线\|字面`]];
    const alignments = ["left", "center"] as const;
    const copy = tableClipboardPayload(rows, false, {}, alignments, "row");
    const ordinary = tableClipboardPayload(rows, false, {}, alignments);
    expect(copy.text).toBe(ordinary.text);
    expect(readStructure(copy.html)).toEqual({ axis: "row", rows, alignments });
    const table = tableMarkup(copy.html);
    expect(table.querySelector("td strong")?.textContent).toBe("甲");
    expect(table.querySelector("td br")).not.toBeNull();
    table.removeAttribute(marker);
    expect(table.outerHTML).toBe(ordinary.html);
    expect(readStructure(ordinary.html)).toBeNull();
    const oneCell = tableClipboardPayload([["单列的一行"]], false, {}, ["none"], "row");
    expect(readStructure(oneCell.html)).toEqual({
      axis: "row",
      rows: [["单列的一行"]],
      alignments: ["none"],
    });
  });

  it("includes a column's original header, alignment, empty cell and escaped literal syntax", () => {
    const rows = [["**列头**"], ["C:\\notes\\"], [""]];
    const copy = tableClipboardPayload(rows, true, {}, ["right"], "column");
    const html = `<meta charset="utf-8"><div><!--StartFragment-->${copy.html}<!--EndFragment--></div>`;
    expect(readStructure(html)).toEqual({ axis: "column", rows, alignments: ["right"] });
    const table = tableMarkup(copy.html);
    expect(table.querySelector("thead th")?.textContent).toBe("列头");
    expect(table.querySelector<HTMLElement>("tbody td")?.style.textAlign).toBe("right");
    expect(table.tBodies[0]?.rows.length).toBe(2);
    expect(
      readStructure(tableClipboardPayload(rows, false, {}, ["right"], "column").html),
    ).toBeNull();
    expect(
      readStructure(copy.html.replace("<thead>", "<tbody>").replace("</thead>", "</tbody>")),
    ).toEqual({ invalid: true });
  });

  it("rejects malformed versions, raw controls, invalid escaping and forged table dimensions", () => {
    const correct = {
      version: 1,
      axis: "row",
      rows: [["甲", "乙"]],
      alignments: ["none", "right"],
    };
    const base = tableClipboardPayload(correct.rows, false, {}, ["none", "right"], "row");
    const htmlWith = (wire: unknown) => {
      const table = tableMarkup(base.html);
      table.setAttribute(marker, JSON.stringify(wire));
      return table.outerHTML;
    };
    for (const wire of [
      { ...correct, version: 2 },
      { ...correct, axis: "diagonal" },
      { ...correct, extra: "unrecognized" },
      { ...correct, alignments: ["middle", "right"] },
      { ...correct, alignments: ["right"] },
      { ...correct, rows: [["第一\r\n第二", "乙"]] },
      { ...correct, rows: [["隐藏\u0000字符", "乙"]] },
      { ...correct, rows: [["控制\u0085字符", "乙"]] },
      { ...correct, rows: [["左|右", "乙"]] },
      { ...correct, rows: [[String.raw`左\\|右`, "乙"]] },
      { ...correct, rows: [["单列"]], alignments: ["none"] },
      {
        ...correct,
        rows: [
          ["甲", "乙"],
          ["丙", "丁"],
        ],
      },
    ]) {
      expect(readStructure(htmlWith(wire))).toEqual({ invalid: true });
    }
    expect(readStructure(base.html.replace("<td>", '<td colspan="2">'))).toEqual({ invalid: true });
    expect(readStructure("<p>额外内容</p>" + base.html)).toEqual({ invalid: true });
    expect(readStructure(base.html + base.html)).toEqual({ invalid: true });
    expect(readStructure(`<span ${marker}="{}">表外</span>${base.html}`)).toEqual({
      invalid: true,
    });
    expect(
      readStructure(`<table ${marker}="{ malformed JSON"><tr><td>甲</td></tr></table>`),
    ).toEqual({ invalid: true });
    expect(readStructure(`<table ${marker}="${"x".repeat(2 * 1024 * 1024)}"></table>`)).toEqual({
      invalid: true,
    });
    expect(readStructure(`<p>示例文字 ${marker}="{}"</p>`)).toBeNull();
  });
});

describe("multi-cell table clipboard parsing", () => {
  it("reads a single cell only when a selection opts in, preserving safe formatting and breaks", () => {
    const html =
      '<table><tr><td><strong>内容</strong><br>第二行<a href="javascript:alert(1)">安全文字</a></td></tr></table>';
    expect(grid("无格式", html)).toBeNull();
    expect(grid("无格式", html, "", true)).toEqual({ rows: [["**内容**<br>第二行安全文字"]] });
    expect(grid("**字面** | 测试", "", "", true)).toEqual({
      rows: [[String.raw`\*\*字面\*\* | 测试`]],
    });
    expect(grid("随意多行\n正文", "", "", true)).toBeNull();
    expect(grid("", "", '"一\r\n二"', true)).toEqual({ rows: [["一<br>二"]] });
    expect(grid("", "", "", true)).toBeNull();
  });

  it("reads CRLF and quoted TSV fields without losing empty cells, tabs or quoted lines", () => {
    expect(grid('\uFEFF"甲\r\n乙"\t"字\t符"\t\r\n"含""引号"\t\t右\r\n')).toEqual({
      rows: [
        ["甲<br>乙", "字\t符", ""],
        ['含"引号', "", "右"],
      ],
    });
  });

  it("keeps apparent Markdown in plain TSV literal through GFM table rendering", () => {
    const plain = String.raw`**文本** [路径]_ C:\notes\* test|data`;
    const result = grid(plain + "\t值");
    expect(result && "rows" in result).toBe(true);
    if (!result || !("rows" in result)) return;
    const rendered = renderTableInline(document, encodeTablePipes(result.rows[0]![0]!), {});
    expect(rendered.text).toBe(plain);
    expect(rendered.fragment.querySelector("strong,a")).toBeNull();
  });

  it("uses explicit TSV for a column and keeps ordinary multiline text within one cell", () => {
    expect(grid("甲\n乙")).toBeNull();
    expect(grid("甲\n乙", "", "甲\n乙\n")).toEqual({ rows: [["甲"], ["乙"]] });
    expect(grid('"单元\t内部"')).toBeNull();
    expect(grid("继续")).toBeNull();
    expect(grid('甲\t乙\n"缺少引号\t丙')).toBeNull();
    expect(grid('甲\t"乙"丙')).toBeNull();
    expect(grid("甲\t乙\n丙")).toBeNull();
  });

  it("prefers rich HTML for a standalone grid while sanitizing unsafe material", () => {
    const html =
      '<meta charset="utf-8"><google-sheets-html-origin><!--StartFragment--><style>td{color:red}</style>' +
      '<table><tr><td><strong>事项</strong></td><td><a href="javascript:alert(1)">危险</a>' +
      '<iframe src="https://example.com">不保留</iframe><script>evil()</script></td></tr>' +
      '<tr><td>左|右</td><td><a href="https://example.com/">来源</a><br>备注</td></tr>' +
      "</table></google-sheets-html-origin>";
    const result = grid("纯文本\t版本", html);
    expect(result).toEqual({
      rows: [
        ["**事项**", "危险"],
        ["左|右", "[来源](https://example.com/)<br>备注"],
      ],
    });
  });

  it("round-trips table breaks in HTML and quoted TSV while keeping BR lookalikes literal", () => {
    const literal = String.raw`\<br>`;
    const code = "`<br>`";
    const source = `甲<BR />**乙** ${literal} ${code}`;
    const rendered = renderTableInline(document, source, {});
    expect(rendered.formatted).toBe(true);
    expect(rendered.text).toBe("甲\n乙 <br> <br>");
    expect(rendered.fragment.querySelectorAll("br")).toHaveLength(1);
    expect(rendered.fragment.querySelector("strong")?.textContent).toBe("乙");
    expect(rendered.fragment.querySelector("code")?.textContent).toBe("<br>");
    expect(renderTableInline(document, "甲\n乙", {}).fragment.querySelector("br")).not.toBeNull();
    const literalContexts = renderTableInline(
      document,
      "$x<br>y$ [说明](https://example.com/a<br>b)",
      {},
      true,
    );
    expect(literalContexts.text).toBe("$x<br>y$ 说明");
    expect(literalContexts.fragment.querySelector("br")).toBeNull();
    expect(literalContexts.fragment.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/a%3Cbr%3Eb",
    );

    const copied = tableClipboardPayload([[source, '含"引号']], true, {});
    expect(copied.text).toBe('"甲\n乙 <br> <br>"\t"含""引号"');
    const fromHtml = grid(copied.text, copied.html);
    const fromText = grid(copied.text);
    if (!fromHtml || !("rows" in fromHtml) || !fromText || !("rows" in fromText)) {
      throw new Error("both clipboard formats must yield a table grid");
    }
    const rich = renderTableInline(document, fromHtml.rows[0]![0]!, {});
    const plain = renderTableInline(document, fromText.rows[0]![0]!, {});
    expect(rich.text).toBe(rendered.text);
    expect(plain.text).toBe(rendered.text);
    expect(rich.fragment.querySelectorAll("br")).toHaveLength(1);
    expect(plain.fragment.querySelectorAll("br")).toHaveLength(1);
    expect(rich.fragment.querySelector("strong")?.textContent).toBe("乙");
    expect(plain.fragment.querySelector("strong")).toBeNull();
    expect(fromText.rows[0]![1]).toBe('含"引号');
  });

  it("uses semantic breaks for Markdown table copy only and emits safe marks", () => {
    const quotedTag = '<span title="<br>">属性是原文</span>';
    const literalTag = renderTableInline(document, quotedTag, {});
    expect(literalTag.fragment.querySelector("br, span")).toBeNull();
    expect(literalTag.text).toBe(quotedTag);
    const source = [
      "外部 <br> 仍为字面文本",
      "",
      "| 标题 | 备注 |",
      "| --- | --- |",
      String.raw`| 甲<br>乙<br/>丙 | \<br> 和 &lt;br&gt; 还有 \<br onclick="unsafe()"> |`,
      `| ${quotedTag} | <!-- 注释 <br> --> |`,
    ].join("\n");
    const html = document.createElement("template");
    html.innerHTML = markdownToClipboardHtml(source);
    expect(html.content.querySelector("p")?.textContent).toBe("外部 <br> 仍为字面文本");
    expect(html.content.querySelector("p br")).toBeNull();
    expect(html.content.querySelectorAll("td br")).toHaveLength(2);
    expect(html.content.querySelector("td:nth-child(2)")?.textContent).toContain("<br> 和 <br>");
    expect(html.content.querySelector("tbody tr:last-child td")?.textContent).toBe(quotedTag);
    expect(html.content.querySelector("[onclick]")).toBeNull();
  });

  it("round-trips a QuickNote table column or row without introducing a new cell separator", () => {
    const formula = "$\\frac{x}{y}$";
    const clipboard = tableClipboardPayload(
      [
        ["标题", formula],
        ["内容", "左\\|右"],
      ],
      true,
      {},
    );
    const result = grid(clipboard.text, clipboard.html);
    expect(result).toEqual({
      rows: [
        ["标题", formula],
        ["内容", "左|右"],
      ],
    });
    expect(grid("甲", "<table><tr><td>甲</td></tr><tr><td>乙</td></tr></table>")).toEqual({
      rows: [["甲"], ["乙"]],
    });
  });

  it("falls back to rectangular TSV for unsupported HTML, but keeps a rich single cell whole", () => {
    const overlap =
      "<table><tr><td>一</td><td rowspan=2>垂直</td></tr><tr><td colspan=2>交叉</td></tr></table>";
    const nested =
      "<table><tr><td><table><tr><td>嵌套</td></tr></table></td><td>旁</td></tr></table>";
    const ragged = "<table><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>";
    const tableAndProse = "<p>额外内容</p><table><tr><td>甲</td><td>乙</td></tr></table>";
    for (const html of [overlap, nested, ragged, tableAndProse]) {
      expect(grid("一\t二\n三\t四", html)).toEqual({
        rows: [
          ["一", "二"],
          ["三", "四"],
        ],
      });
      expect(grid("文本", html)).toBeNull();
    }
    expect(grid("甲\t乙", "<table><tr><td>甲\t乙</td></tr></table>")).toBeNull();
  });

  it("expands merged HTML-only tables in both paste routes, keeping rich anchors and blank coverage", () => {
    const html =
      '<table><thead><tr><th colspan="2"><strong>组</strong></th>' +
      '<th style="text-align:right">尾列</th></tr></thead><tbody><tr>' +
      '<td rowspan="2" colspan="2">甲<br>乙<script>丢弃脚本</script>' +
      '<iframe src="https://example.invalid">丢弃嵌入对象</iframe>' +
      '<a href="javascript:alert(1)">安全文字</a></td>' +
      '<td style="text-align:right">一</td></tr><tr>' +
      '<td style="text-align:right">二</td></tr></tbody></table>';
    const expected = {
      rows: [
        ["**组**", "", "尾列"],
        ["甲<br>乙安全文字", "", "一"],
        ["", "", "二"],
      ],
      alignments: ["none", "none", "right"],
    };
    expect(htmlOnlyGrids(html)).toEqual([expected, expected]);
    expect(grid("替代\t数据", html)).toEqual(expected);
  });

  it("finds the logical width after an empty first row when later cells span columns", () => {
    const html =
      "<table><thead><tr></tr></thead><tbody><tr><td colspan=2>合并</td></tr></tbody></table>";
    const expected = {
      rows: [
        ["", ""],
        ["合并", ""],
      ],
    };
    expect(htmlOnlyGrids(html)).toEqual([expected, expected]);
  });

  it("clips spans to physical row groups and consumes rowspan zero within its own group", () => {
    const html =
      "<table><thead><tr><th rowspan=9>列一</th><th>列二</th></tr></thead>" +
      "<tfoot><tr><td>合计</td><td>结束</td></tr></tfoot>" +
      "<tbody><tr><td rowspan=0>组一</td><td>甲</td></tr><tr><td>乙</td></tr></tbody>" +
      "<tbody><tr><td>组二</td><td>丙</td></tr></tbody></table>";
    const expected = {
      rows: [
        ["列一", "列二"],
        ["组一", "甲"],
        ["", "乙"],
        ["组二", "丙"],
        ["合计", "结束"],
      ],
    };
    expect(htmlOnlyGrids(html)).toEqual([expected, expected]);
  });

  it("keeps explicit alignment on the anchor and retains the existing column conflict rule", () => {
    const html =
      '<table><tr><th colspan="2" align="center">标题</th></tr>' +
      '<tr><td style="text-align:left">甲</td><td style="text-align:right">乙</td></tr></table>';
    expect(grid("", html)).toEqual({
      rows: [
        ["标题", ""],
        ["甲", "乙"],
      ],
      alignments: ["none", "right"],
    });
  });

  it("bounds expanded logical dimensions and preserves TSV fallback when the HTML cannot fit", () => {
    const withWidth = (width: number) => `<table><tr><th colspan="${width}">标题</th></tr></table>`;
    const widthFit = { rows: [["标题", ...Array<string>(MAX_PASTE_COLUMNS - 1).fill("")]] };
    expect(htmlOnlyGrids(withWidth(MAX_PASTE_COLUMNS))).toEqual([widthFit, widthFit]);
    expect(htmlOnlyGrids(withWidth(MAX_PASTE_COLUMNS + 1))).toEqual([
      { tooLarge: true },
      { tooLarge: true },
    ]);
    expect(grid("甲\t乙", withWidth(MAX_PASTE_COLUMNS + 1))).toEqual({ rows: [["甲", "乙"]] });

    const withHeight = (height: number) =>
      `<table><tr><th rowspan="${height}">标题</th><th>值</th></tr>` +
      "<tr><td>行</td></tr>".repeat(height - 1) +
      "</table>";
    const heightFit = grid("", withHeight(MAX_PASTE_ROWS));
    expect(heightFit && "rows" in heightFit ? heightFit.rows.length : 0).toBe(MAX_PASTE_ROWS);
    expect(htmlOnlyGrids(withHeight(MAX_PASTE_ROWS + 1))).toEqual([
      { tooLarge: true },
      { tooLarge: true },
    ]);
    expect(htmlOnlyGrids('<table><tr><td rowspan="1002">超出</td></tr></table>')).toEqual([
      { tooLarge: true },
      { tooLarge: true },
    ]);
  });

  it("does not flatten a forged row marker or expand content surrounding a table", () => {
    const html = tableClipboardPayload([["甲", "乙"]], false, {}, ["none", "none"], "row").html;
    const forged = html.replace("<td>", '<td colspan="2">');
    expect(readStructure(forged)).toEqual({ invalid: true });
    expect(htmlOnlyGrids(forged)).toEqual([null, null]);
    const prose = '<p>表格外文字</p><table><tr><td colspan="2">甲</td></tr></table>';
    expect(htmlOnlyGrids(prose)).toEqual([null, null]);
  });

  it("recognizes one standalone Markdown table without flattening inline syntax", () => {
    const formula = String.raw`$x\|y$`;
    const code = "`左\\|右`";
    const input = [
      "\uFEFF",
      "  **名称** | 说明",
      ":--- | ---:",
      `| ${code} | 甲<BR />乙 |`,
      `| ${formula} |`,
      "| 丙 | [资料](./docs/%23摘要.pdf) | 多出的值 |",
      "  ",
    ].join("\r\n");
    expect(grid(input)).toEqual({
      rows: [
        ["**名称**", "说明", ""],
        ["`左|右`", "甲<BR />乙", ""],
        ["$x|y$", "", ""],
        ["丙", "[资料](./docs/%23摘要.pdf)", "多出的值"],
      ],
    });
    expect(grid("| 一个表头 |\n| --- |")).toEqual({ rows: [["一个表头"]] });
  });

  it("preserves richer clipboard priority and declines Markdown with surrounding content", () => {
    const standalone = "|甲|乙|\n|-|-|\n|丙|丁|";
    const tsv = "表格\t数据";
    const html = "<table><tr><td>富文本</td><td><strong>值</strong></td></tr></table>";
    expect(grid(standalone, html, tsv)).toEqual({ rows: [["富文本", "**值**"]] });
    expect(grid(standalone, "", tsv)).toEqual({ rows: [["表格", "数据"]] });
    for (const mixed of [
      `说明段落\n\n${standalone}`,
      `${standalone}\n这是说明段落`,
      `${standalone}\n\n![](./assets/example.png)`,
      `${standalone}\n\n${standalone}`,
      `\`\`\`markdown\n${standalone}\n\`\`\``,
      standalone.replace(/^/gm, "    "),
      standalone.replace(/^/gm, "> "),
      "|甲|乙|\n|---|\n|丙|丁|",
      String.raw`|甲|乙|
|-|-|
只有转义过的\|分隔符`,
    ]) {
      expect(grid(mixed), mixed).toBeNull();
    }
  });

  it("bounds Markdown table shape and text before allocating a grid", () => {
    const header = "|甲|乙|\n|-|-|\n";
    expect(grid(header + "|丙|丁|\n".repeat(MAX_PASTE_ROWS))).toEqual({ tooLarge: true });
    expect(grid(header + `|${"丙|".repeat(MAX_PASTE_COLUMNS + 1)}`)).toEqual({ tooLarge: true });
    expect(grid(header + `|${"字".repeat(2 * 1024 * 1024)}|丁|`)).toEqual({ tooLarge: true });
  });

  it("blocks overflow without truncating valid ranges", () => {
    const fullWidth = Array.from({ length: MAX_PASTE_COLUMNS }, () => "列").join("\t");
    expect(grid(fullWidth)).toEqual({
      rows: [Array.from({ length: MAX_PASTE_COLUMNS }, () => "列")],
    });
    expect(grid(fullWidth + "\t超出")).toEqual({ tooLarge: true });
    expect(grid("甲\t乙\n".repeat(MAX_PASTE_ROWS + 1))).toEqual({ tooLarge: true });
    expect(grid("甲".repeat(2 * 1024 * 1024) + "\t乙")).toEqual({ tooLarge: true });
  });
});

import { describe, expect, it } from "vitest";
import type { TableLinkReferences } from "@/features/editor/markdown/table-inline";
import {
  prepareTableLinkEdit,
  tableLinkAtSelection,
} from "@/features/editor/markdown/link-picker-edit";
import {
  escapeEditedCellText,
  splitCells,
  unescapeCellText,
} from "@/features/editor/markdown/table-model";

const notePath = "Inbox/项目.md";

function prepare(
  value: string,
  start: number,
  end = start,
  direction: HTMLTextAreaElement["selectionDirection"] = "forward",
  references: TableLinkReferences = {},
) {
  return prepareTableLinkEdit(value, { start, end, direction }, notePath, references);
}

describe("detached table links", () => {
  it("keeps inline formatting, neighboring text and a backward selection", () => {
    const value = "前缀 | **重点** 后缀";
    const start = value.indexOf("**");
    const end = start + "**重点**".length;
    const edit = prepare(value, start, end, "backward");

    expect(edit).toMatchObject({ text: "重点", href: "" });
    expect(edit?.apply("重点", "../资料/检查.md#步骤")).toEqual({
      value: "前缀 | [**重点**](../资料/检查.md#步骤) 后缀",
      start: start + 1,
      end: end + 1,
      direction: "backward",
    });
  });

  it("inserts at an empty caret and encodes destination syntax before committing a table row", () => {
    const edit = prepare("", 0, 0, "none");
    const changed = edit?.apply("图解 | [进阶]", "https://example.test/a(b)?x=1&y=2|3");

    expect(changed).toEqual({
      value: "[图解 | \\[进阶\\]](https://example.test/a%28b%29?x=1&amp;y=2%7C3)",
      start: 1,
      end: 12,
      direction: "none",
    });
    const escaped = escapeEditedCellText(changed!.value);
    const row = `| ${escaped} | 不动 |`;
    const cells = splitCells(row).map(({ from, to }) => unescapeCellText(row.slice(from, to)));
    expect(cells).toEqual([changed!.value, "不动"]);
  });

  it("edits the address of one inline link without erasing its title", () => {
    const value = '前 [**旧名**](https://example.test/old "保留标题") 后';
    const edit = prepare(value, value.indexOf("旧名"));

    expect(edit).toMatchObject({ text: "旧名", href: "https://example.test/old" });
    expect(edit?.apply("旧名", "#详细")?.value).toBe('前 [**旧名**](#详细 "保留标题") 后');
  });

  it("looks up shared references and updates only the instance if the address changes", () => {
    const references = { GUIDE: { href: "../资料/指南.md#验证", title: "" } };
    const value = "前 [**旧名**][Guide] 后";
    const caret = value.indexOf("旧名");
    const edit = prepare(value, caret, caret, "none", references);

    expect(edit).toMatchObject({ text: "旧名", href: "../资料/指南.md#验证" });
    expect(edit?.apply("旧名", "../资料/指南.md#验证")).toEqual({
      value,
      start: caret,
      end: caret,
      direction: "none",
    });
    expect(edit?.apply("新名", "../资料/指南.md#验证")?.value).toBe("前 [新名][Guide] 后");
    expect(edit?.apply("旧名", "#新章节")?.value).toBe("前 [**旧名**](#新章节) 后");
    expect(references.GUIDE.href).toBe("../资料/指南.md#验证");
  });

  it("treats a cell's initial list or heading marker like literal inline text", () => {
    for (const value of ["- 列表标记", "# 标题标记", "1. 编号标记"]) {
      expect(prepare(value, 0, value.length)?.apply(value, "#说明")?.value).toBe(
        `[${value}](#说明)`,
      );
    }
  });

  it("accepts outbound Markdown while rejecting unsupported destinations and multiline labels", () => {
    const edit = prepare("编辑", 0, 2);
    for (const href of ["javascript:alert(1)", "../../escape.pdf", "https://example.test/\npath"]) {
      expect(edit?.apply("编辑", href)).toBeNull();
    }
    expect(edit?.apply("两\n行", "#合法")).toBeNull();
    expect(edit?.apply(" ", "#合法")).toBeNull();
    expect(edit?.apply("编辑", "../../手册.md#章节")?.value).toBe("[编辑](../../手册.md#章节)");
  });

  it("declines nested links, code, and markup that would become an image", () => {
    const text = "前 [链接](#地址)";
    expect(prepare(text, 0, text.length)).toBeNull();
    expect(prepare("`代码`", 1, 3)).toBeNull();
    expect(prepare("!文字", 1, 3)?.apply("文字", "#标题")).toBeNull();
    expect(prepare("跨\n行", 0, 2)).toBeNull();
    expect(prepare("越界", 0, 3)).toBeNull();
  });

  it("edits and opens a link on a later cell line without moving neighboring text", () => {
    const value = "第一行\n[说明](#旧标题)\n下一行";
    const start = value.indexOf("说明");
    const selection = { start, end: start + 2, direction: "backward" } as const;
    expect(tableLinkAtSelection(value, selection, {})).toBe(`#${encodeURIComponent("旧标题")}`);
    const edit = prepare(value, selection.start, selection.end, selection.direction);
    expect(edit?.apply("说明", "#新标题")).toEqual({
      value: "第一行\n[说明](#新标题)\n下一行",
      ...selection,
    });
  });
});

describe("opening a link from a table cell draft", () => {
  it.each([
    ["[标题 `示例`](#example)", "示例", "#example"],
    ["[说明 $x$](#target)", "x", "#target"],
    ["$[假链接](#a)$ [真链接](#a)", "真链接", "#a"],
    ["`$` [真链接](#a)$", "真链接", "#a"],
    ["[说明][guide]", "说明", "../Docs/Guide%20One.md#one"],
    ["<dev@example.test>", "dev", "mailto:dev@example.test"],
    ["访问 www.example.test", "example", "http://www.example.test"],
  ])("resolves %s using only the current native selection", (value, selected, href) => {
    const start = value.indexOf(selected);
    expect(
      tableLinkAtSelection(
        value,
        { start, end: start + selected.length, direction: "backward" },
        { GUIDE: { href: "../Docs/Guide One.md#one", title: "" } },
      ),
    ).toBe(href);
  });

  it("ignores literals, text immediately after a link, and selections spanning different links", () => {
    const value = "[A](#a) [B](#b)";
    const atEnd = "[A](#a)".length;
    expect(
      tableLinkAtSelection(value, { start: atEnd, end: atEnd, direction: "none" }, {}),
    ).toBeNull();
    expect(
      tableLinkAtSelection(value, { start: 1, end: value.length, direction: "backward" }, {}),
    ).toBeNull();
    for (const literal of ["`[A](#a)`", "$[A](#a)$"]) {
      expect(tableLinkAtSelection(literal, { start: 3, end: 3, direction: "none" }, {})).toBeNull();
    }
  });
});

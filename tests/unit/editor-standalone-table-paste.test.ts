// @vitest-environment jsdom

import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import { pasteStandaloneTable } from "@/features/editor/markdown/table-paste-insert";

let adapter: EditorAdapter | undefined;
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!rangeRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});
afterAll(() => {
  if (!rangeRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});
afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function open(initial: string, position = initial.length, readOnly = false) {
  const parent = document.body.appendChild(document.createElement("div"));
  adapter = createCodeMirrorAdapter({ parent, initial, readOnly });
  adapter.setSelection(position);
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror 未挂载");
  return { view, adapter };
}

function clipboard(text = "", html = "", tsv = "") {
  const values: Record<string, string> = {
    "text/plain": text,
    "text/html": html,
    "text/tab-separated-values": tsv,
  };
  return { getData: (type: string) => values[type] ?? "" };
}

it("从 TSV 在两段正文之间创建可编辑表格，保留换行和管道字符并可一次撤销", async () => {
  const initial = "前文\n\n后文";
  const { view, adapter } = open(initial, 3);
  const payload = clipboard('"分\n类"\t备注\r\n甲|乙\t**普通文字**\r\n');
  expect(pasteStandaloneTable(view, payload)).toBe("inserted");
  expect(adapter.getValue()).toBe(
    "前文\n\n| 分<br>类 | 备注 |\n| --- | --- |\n| 甲\\|乙 | \\*\\*普通文字\\*\\* |\n\n后文",
  );
  await vi.waitFor(() => {
    const cell = view.dom.querySelector('.cm-table-cell[data-row="1"][data-col="0"]');
    expect(cell).not.toBeNull();
    expect(document.activeElement).toBe(cell);
    expect(view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="0"]')?.value).toBe(
      "分\n类",
    );
  });
  adapter.undo();
  expect(adapter.getValue()).toBe(initial);
});

it("独立 HTML 表格优先保留行内格式，跳过脚本和危险链接", () => {
  const { view, adapter } = open("");
  const html =
    '<meta charset="utf-8"><table><tr><th><strong>状态</strong></th><th>来源</th></tr>' +
    '<tr><td><em>通过</em><script>evil()</script></td><td><a href="https://example.com/">详情</a></td></tr>' +
    '<tr><td><a href="javascript:alert(1)">文本</a></td><td>中文</td></tr></table>';
  expect(pasteStandaloneTable(view, clipboard("纯文本\t数据", html))).toBe("inserted");
  expect(adapter.getValue()).toBe(
    "| **状态** | 来源 |\n| --- | --- |\n| *通过* | [详情](https://example.com/) |\n| 文本 | 中文 |\n",
  );
});

it("粘贴建表写入一致的 HTML 列对齐，单元格对齐冲突时使用默认列", async () => {
  const { view, adapter } = open("");
  const html = [
    '<table><thead><tr><th align="left">项目</th>',
    '<th align="right" style="text-align:center">进度</th><th>数值</th>',
    '<th style="text-align:right">不同</th></tr></thead><tbody>',
    "<tr><td>甲</td><td><strong>通过</strong></td>",
    '<td style="text-align: right">7</td><td align="left">备注</td></tr>',
    "</tbody></table>",
  ].join("");
  expect(pasteStandaloneTable(view, clipboard("", html))).toBe("inserted");
  expect(adapter.getValue()).toBe(
    "| 项目 | 进度 | 数值 | 不同 |\n| :--- | :---: | ---: | --- |\n| 甲 | **通过** | 7 | 备注 |\n",
  );
  await vi.waitFor(() => {
    const cells = view.dom.querySelectorAll<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect([...cells].map((cell) => cell.style.textAlign)).toEqual([
      "left",
      "center",
      "right",
      "left",
    ]);
  });
  adapter.undo();
  expect(adapter.getValue()).toBe("");
});

it("显式单行粘贴和带 TSV 类型的剪贴板应用第一行作为表头", () => {
  const { view, adapter } = open("");
  const ordinary = clipboard("名称\t状态");
  expect(pasteStandaloneTable(view, ordinary)).toBe("not-table");
  expect(pasteStandaloneTable(view, ordinary, true)).toBe("inserted");
  expect(adapter.getValue()).toBe("| 名称 | 状态 |\n| --- | --- |\n|  |  |\n");
  adapter.undo();
  const typed = clipboard("其他文本", '<!--StartFragment--><meta charset="utf-8">', "唯一\t表头");
  expect(pasteStandaloneTable(view, typed)).toBe("inserted");
  expect(adapter.getValue()).toBe("| 唯一 | 表头 |\n| --- | --- |\n|  |  |\n");
});

it("拒绝不齐整、混合富文本或超限的数据而保留正文", () => {
  const initial = "前文\n\n";
  const { view, adapter } = open(initial);
  expect(pasteStandaloneTable(view, clipboard("\t\n\t"))).toBe("not-table");
  expect(pasteStandaloneTable(view, clipboard("甲\t乙\n丙"), true)).toBe("not-table");
  const mixed = "<p>表格外正文</p><table><tr><td>甲</td><td>乙</td></tr></table>";
  expect(pasteStandaloneTable(view, clipboard("甲\t乙\n丙\t丁", mixed), true)).toBe("not-table");
  expect(pasteStandaloneTable(view, clipboard(Array(31).fill("数据").join("\t")), true)).toBe(
    "too-large",
  );
  expect(adapter.getValue()).toBe(initial);
});

it.each([
  { initial: "正在写正文", position: 0 },
  { initial: "```text\n正文\n\n```", position: "```text\n正文\n".length },
  { initial: "~~~\n未闭合\n", position: "~~~\n未闭合\n".length },
  { initial: "    缩进代码\n\n    后续", position: "    缩进代码\n".length },
  { initial: "- 项目\n\n  延续", position: "- 项目\n".length },
  { initial: "<!--\n注释\n\n-->", position: "<!--\n注释\n".length },
  { initial: "<pre>\n代码\n", position: "<pre>\n代码\n".length },
  { initial: "---\n题目: 甲\n\n---\n", position: "---\n题目: 甲\n".length },
])("禁止在非顶层空行插入表格（$initial）", ({ initial, position }) => {
  const { view, adapter } = open(initial, position);
  expect(pasteStandaloneTable(view, clipboard("甲\t乙\n丙\t丁"), true)).toBe("invalid-position");
  expect(adapter.getValue()).toBe(initial);
});

it("只读、组字、选区和多个光标都不会被表格替换", () => {
  const initial = "\n\n";
  const { view, adapter } = open(initial, 1, true);
  const payload = clipboard("甲\t乙\n丙\t丁");
  expect(pasteStandaloneTable(view, payload, true)).toBe("invalid-position");

  adapter.setReadOnly(false);
  const composing = vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
  expect(pasteStandaloneTable(view, payload, true)).toBe("invalid-position");
  composing.mockRestore();

  adapter.setSelection(0, 1);
  expect(pasteStandaloneTable(view, payload, true)).toBe("invalid-position");

  view.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)),
  });
  view.dispatch({
    selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)]),
  });
  expect(pasteStandaloneTable(view, payload, true)).toBe("invalid-position");
  expect(adapter.getValue()).toBe(initial);
});

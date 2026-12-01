// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorRenderMode,
} from "@/features/editor/editor-adapter";
import { openDocumentSearch } from "@/features/editor/markdown/document-search";
import { findTables } from "@/features/editor/markdown/table-model";

let adapter: EditorAdapter | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  if (!originalClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
});

afterEach(() => {
  adapter?.destroy();
  adapter = undefined;
  document.body.replaceChildren();
});

function fill(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

function open(source: string, mode: EditorRenderMode = "inline") {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = (adapter = createCodeMirrorAdapter({ parent, initial: source, mode }));
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror was not mounted");
  expect(openDocumentSearch(view, true)).toBe(true);
  const panel = () => parent.querySelector<HTMLElement>(".qn-find")!;
  const field = (name: string) => panel().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const button = (name: string) =>
    panel().querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const choice = (label: string) =>
    [...panel().querySelectorAll("label")].find((item) => item.textContent === label)!;
  const toggle = (label: string) => {
    const option = choice(label);
    if (option.parentElement?.hidden) button("查找选项").click();
    option.querySelector("input")!.click();
  };
  return {
    editor,
    view,
    query: () => field("search").value,
    focusedField: () => (view.root.activeElement as HTMLInputElement).name,
    close: () => button("关闭查找（Esc）").click(),
    search: (pattern: string) => fill(field("search"), pattern),
    replacement: (text: string) => fill(field("replace"), text),
    regexp: () => toggle("正则表达式"),
    toggle,
    choice,
    next: () => button("下一个匹配（F3）").click(),
    previous: () => button("上一个匹配（Shift+F3）").click(),
    searchField: () => field("search"),
    replaceCurrent: () => button("替换当前匹配").click(),
    replaceAll: () => button("替换所有匹配").click(),
    message: () => panel().querySelector(".qn-find-replacement-message")?.textContent,
    status: () => panel().querySelector("[role=status]")?.textContent,
  };
}

describe("按行内可见文字查找", () => {
  it("在格式之间查找完整词句，导航和高亮共用实际结果", async () => {
    const result = open("一、跨**格式**文本。\n\n二、跨*格式*文本。");
    result.search("跨格式文本");
    expect(result.status()).toBe("无匹配");
    result.toggle("可见文字");
    expect(result.status()).toBe("1 / 2");
    const selected = () => {
      const { from, to } = result.view.state.selection.main;
      return result.view.state.sliceDoc(from, to);
    };
    expect(selected()).toBe("跨**格式**文本");
    await vi.waitFor(() => {
      const matches = [...result.view.contentDOM.querySelectorAll(".qn-visible-match-current")];
      expect(matches.map((match) => match.textContent).join("")).toBe("跨格式文本");
    });
    result.next();
    expect(result.status()).toBe("2 / 2");
    expect(selected()).toBe("跨*格式*文本");
    result.previous();
    expect(result.status()).toBe("1 / 2");
    result.searchField().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F3",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(result.status()).toBe("2 / 2");
  });

  it("可见模式查找链接文字，源码和正则可继续查找 Markdown 地址", () => {
    const result = open('[内部导航](guide.md#hidden "私有标题")');
    result.toggle("可见文字");
    result.search("内部导航");
    expect(result.status()).toBe("1 / 1");
    result.search("hidden");
    expect(result.status()).toBe("无匹配");
    result.regexp();
    expect(result.status()).toBe("1 / 1");
    expect(result.choice("可见文字").querySelector("input")?.disabled).toBe(true);
    expect(result.view.dom.classList.contains("qn-visible-find")).toBe(false);
    result.regexp();
    expect(result.status()).toBe("无匹配");
    result.editor.setSelection(0);
    result.editor.setRenderMode("source");
    expect(result.status()).toBe("— / 1");
    expect(result.choice("可见文字").hidden).toBe(true);
    result.editor.setRenderMode("inline");
    expect(result.status()).toBe("无匹配");
  });

  it("可见查找按显示字符判断大小写和词边界", () => {
    const result = open("**Quick**Note，**quick** 以及 Quick。");
    result.toggle("可见文字");
    result.search("quick");
    expect(result.status()).toBe("1 / 3");
    result.toggle("全字匹配");
    expect(result.status()).toBe("1 / 2");
    result.toggle("区分大小写");
    expect(result.status()).toBe("1 / 1");
  });

  it("替换整个格式内容时保留标记，跨格式批量替换保持原文本", () => {
    const source = "**蓝色**标签。蓝色标签。";
    const result = open(source);
    result.toggle("可见文字");
    result.search("蓝色标签");
    expect(result.status()).toBe("1 / 2");
    result.replacement("红色标签");
    result.replaceAll();
    expect(result.editor.getValue()).toBe(source);
    expect(result.message()).toContain("未替换");
    result.search("蓝色");
    result.replacement("黄色");
    result.replaceAll();
    expect(result.editor.getValue()).toBe("**黄色**标签。黄色标签。");
    result.editor.undo();
    expect(result.editor.getValue()).toBe(source);
  });

  it("重开查找以格式化选中文字为查找词", () => {
    const result = open("一起**阅读**吧");
    result.toggle("可见文字");
    result.close();
    result.editor.setSelection(0, result.editor.getValue().length);
    expect(openDocumentSearch(result.view, false)).toBe(true);
    expect(result.view.dom.querySelector<HTMLInputElement>('.qn-find [name="search"]')?.value).toBe(
      "一起阅读吧",
    );
    expect(result.view.dom.querySelector(".qn-find-status")?.textContent).toBe("1 / 1");
  });

  it("查找栏保留跨行选区里的换行含义", () => {
    const result = open("甲**乙**\n丙");
    result.toggle("可见文字");
    result.close();
    result.editor.setSelection(0, result.editor.getValue().length);
    expect(openDocumentSearch(result.view, false)).toBe(true);
    expect(result.query()).toBe(String.raw`甲乙\n丙`);
    expect(result.status()).toBe("1 / 1");
  });

  it("关闭查找后，F3 仍会显示可见文字命中的表格页", async () => {
    const rows = Array.from(
      { length: 120 },
      (_, index) => `| ${index + 1} | ${index === 99 || index === 103 ? "跨**页**文字" : "说明"} |`,
    );
    const result = open(`| 标题 | 内容 |\n| --- | --- |\n${rows.join("\n")}`);
    result.toggle("可见文字");
    result.search("跨页文字");
    expect(result.status()).toBe("1 / 2");
    await vi.waitFor(() => expect(findCell(result.view, 100, 1).value).toBe("跨**页**文字"));
    result.close();
    result.view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F3",
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() => expect(findCell(result.view, 104, 1).value).toBe("跨**页**文字"));
    expect(result.view.dom.querySelector(".qn-find")).toBeNull();
  });
});

const header = "| 标题 | 内容 |\n| --- | --- |\n";

function findCell(view: EditorView, row: number, col: number) {
  const cell = view.dom.querySelector<HTMLTextAreaElement>(
    `.cm-table-cell[data-row="${row}"][data-col="${col}"]`,
  );
  if (!cell) throw new Error("Table cell was not rendered");
  return cell;
}

function searchKey(cell: HTMLTextAreaElement, key: "f" | "h") {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  cell.dispatchEvent(event);
  return event;
}

describe("从表格单元格开始查找", () => {
  it("以反向原生选区替换上次的正则查询，并标记实际选中的匹配项", async () => {
    const selected = "[词条].+";
    const editor = open(`${selected}\n\n${header}| 备注 | 前 ${selected} 后 |`);
    editor.search("旧查找");
    editor.regexp();
    editor.close();
    await vi.waitFor(() => expect(findCell(editor.view, 1, 1).value).toContain(selected));
    const cell = findCell(editor.view, 1, 1);
    cell.focus();
    const from = cell.value.indexOf(selected);
    cell.setSelectionRange(from, from + selected.length, "backward");
    expect(searchKey(cell, "f").defaultPrevented).toBe(true);
    expect(editor.view.dom.querySelector<HTMLInputElement>('.qn-find [name="search"]')?.value).toBe(
      selected,
    );
    expect(editor.focusedField()).toBe("search");
    expect(editor.view.dom.querySelector(".qn-find-status")?.textContent).toBe("2 / 2");
    await vi.waitFor(() =>
      expect(findCell(editor.view, 1, 1).classList.contains("qn-find-table-match")).toBe(true),
    );
  });

  it("提交多行单元格草稿后按 Markdown 选区执行替换，保留管道、反斜线和旁列", async () => {
    const editor = open(`${header}| 原值 | 保留 |`);
    await vi.waitFor(() => expect(findCell(editor.view, 1, 0).value).toBe("原值"));
    const cell = findCell(editor.view, 1, 0);
    cell.focus();
    const selected = String.raw`中|文\note` + "\n下一行";
    cell.value = ` 前 ${selected} 后 `;
    cell.dispatchEvent(new InputEvent("input", { bubbles: true }));
    cell.setSelectionRange(3, 3 + selected.length, "backward");
    expect(searchKey(cell, "h").defaultPrevented).toBe(true);
    expect(editor.focusedField()).toBe("replace");
    expect(editor.editor.getValue()).toContain(String.raw`中\|文\\note<br>下一行`);
    expect(editor.status()).toBe("1 / 1");
    editor.replacement("新内容");
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toContain("前 新内容 后");
    expect(editor.editor.getValue()).toContain("| 保留 |");
  });

  it("无单格文字选区时，查找不覆盖上次查询或替换词", async () => {
    const editor = open(`${header}| 已有词 | 其他 |`);
    editor.search("已有词");
    editor.replacement("已填替换");
    await vi.waitFor(() => expect(findCell(editor.view, 1, 1).value).toBe("其他"));
    const cell = findCell(editor.view, 1, 1);
    cell.focus();
    cell.setSelectionRange(1, 1);
    searchKey(cell, "h");
    expect(editor.query()).toBe("已有词");
    expect(
      editor.view.dom.querySelector<HTMLInputElement>('.qn-find [name="replace"]')?.value,
    ).toBe("已填替换");
  });

  it("只替换选中的行内代码文字，保留未选中的反斜线", async () => {
    const source = header + "| `甲\\乙` | 后列 |";
    const editor = open(source);
    await vi.waitFor(() => expect(findCell(editor.view, 1, 0).value).toBe("`甲\\乙`"));
    const cell = findCell(editor.view, 1, 0);
    cell.focus();
    cell.setSelectionRange(1, 2);
    searchKey(cell, "h");
    editor.replacement("改");
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toBe(header + "| `改\\乙` | 后列 |");
    editor.editor.undo();
    expect(editor.editor.getValue()).toBe(source);
  });
});

describe("表格内的正文替换", () => {
  it("全部替换会转义同一单元格的多项匹配，保留列数并可单步撤销", () => {
    const original = header + "| 目标 目标 | 继续 |";
    const editor = open(original);
    editor.search("目标");
    editor.replacement(String.raw`a|b\n下一行`);
    editor.replaceAll();

    expect(editor.editor.getValue()).toBe(
      header + String.raw`| a\|b<br>下一行 a\|b<br>下一行 | 继续 |`,
    );
    const table = findTables(editor.view.state, 0, editor.view.state.doc.length)[0];
    expect(table?.columnCount).toBe(2);
    expect(table?.rows[1]).toEqual(["a|b\n下一行 a|b\n下一行", "继续"]);
    expect(editor.status()).toBe("无匹配");
    expect(editor.message()).toBe("已替换 2 项");
    editor.editor.undo();
    expect(editor.editor.getValue()).toBe(original);
  });

  it("避免拆开语义换行，但允许完整替换或修改代码里的同名文本", () => {
    const original = header + "| a<BR />b | `a<br>b` |";
    const editor = open(original);
    editor.regexp();
    editor.search("B[Rr]");
    editor.replacement("破坏");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(original);
    expect(editor.message()).toContain("未执行替换");

    editor.search("<BR />");
    editor.replacement(" ");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(header + "| a b | `a<br>b` |");

    editor.search("br");
    editor.replacement("literal");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(header + "| a b | `a<literal>b` |");
  });

  it("全部替换保留行内代码、公式和普通文字各自的反斜杠语义", async () => {
    const original = header + "| ``甲左 甲右`` | 甲正文 |\n| $甲 + 甲$ | 原样 |";
    const editor = open(original);
    editor.search("甲");
    editor.replacement(String.raw`\alpha`);
    editor.replaceAll();

    expect(editor.editor.getValue()).toBe(
      header +
        "| ``\\alpha左 \\alpha右`` | \\\\alpha正文 |\n" +
        String.raw`| $\alpha + \alpha$ | 原样 |`,
    );
    await vi.waitFor(() => {
      const table = editor.view.dom.querySelector(".cm-table-widget");
      expect(table?.querySelector("code")?.textContent).toBe(String.raw`\alpha左 \alpha右`);
      expect(table?.querySelector("math")?.textContent).toContain("α+α");
    });
    expect(editor.message()).toBe("已替换 5 项");
    editor.editor.undo();
    expect(editor.editor.getValue()).toBe(original);
  });

  it("全部替换为一个反斜杠时，代码预览中也只有一个", async () => {
    const source = header + "| `甲乙` | 甲乙 |";
    const editor = open(source);
    editor.search("甲");
    editor.replacement("\\");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(header + "| `\\乙` | \\\\乙 |");
    await vi.waitFor(() =>
      expect(editor.view.dom.querySelector(".cm-table-widget code")?.textContent).toBe("\\乙"),
    );
  });

  it("单独替换行内代码中的一个反斜杠，不把代码转义为正文", async () => {
    const original = header + "| `甲\\\\乙` | 原样 |";
    const editor = open(original);
    editor.regexp();
    editor.search(String.raw`\\(?=乙)`);
    editor.replacement("|");
    editor.replaceAll();
    // GFM code spans cannot represent an odd literal backslash directly before a pipe.
    expect(editor.editor.getValue()).toBe(original);
    expect(editor.message()).toContain("未执行替换");

    editor.replacement("丙");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(header + "| `甲\\丙乙` | 原样 |");
    await vi.waitFor(() =>
      expect(editor.view.dom.querySelector(".cm-table-widget code")?.textContent).toBe("甲\\丙乙"),
    );
  });

  it("替换当前可以继续到同一单元格和另一个分页的匹配", async () => {
    const rows = Array.from(
      { length: 101 },
      (_, index) =>
        `| ${index + 1} | ${index === 0 ? "目标 目标" : index === 100 ? "目标" : "原样"} |`,
    );
    const original = header + rows.join("\n");
    const editor = open(original);
    editor.search("目标");
    editor.replacement("a|b");
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toContain(String.raw`| 1 | a\|b 目标 |`);
    expect(editor.status()).toBe("1 / 2");
    expect(editor.view.state.doc.lineAt(editor.view.state.selection.main.from).number).toBe(3);

    editor.replaceCurrent();
    expect(editor.status()).toBe("1 / 1");
    await vi.waitFor(() => {
      expect(
        editor.view.dom
          .querySelector('.cm-table-cell[data-row="101"][data-col="1"]')
          ?.classList.contains("qn-find-table-match"),
      ).toBe(true);
    });
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toContain(String.raw`| 101 | a\|b |`);
    expect(editor.status()).toBe("无匹配");
    editor.editor.undo();
    expect(editor.editor.getValue()).toContain("| 101 | 目标 |");
    expect(editor.editor.getValue()).toContain(String.raw`| 1 | a\|b a\|b |`);
  });

  it.each([
    ["左 | 右", false],
    [String.raw`右 \|\n`, true],
    ["左|---", true],
  ])("行内拒绝越过单元格或表格分隔线的匹配 %s，全部替换保持原文", (pattern, regexp) => {
    const source = `${header}| 左 | 右 |\n\n左`;
    const editor = open(source);
    if (regexp) editor.regexp();
    editor.search(pattern);
    editor.replacement("新值");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(source);
    expect(editor.message()).toContain("未执行替换");
  });

  it("不会拆开已转义的管道，也不让隐式表格边缘丢列", () => {
    const source = header + String.raw`| 左\|右 | 原样 |`;
    const editor = open(source);
    editor.regexp();
    editor.search(String.raw`\\(?=\|右)`);
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toBe(source);
    expect(editor.message()).toContain("未执行替换");

    editor.editor.destroy();
    const bareSource = "左 | 右\n--- | ---\n内容 | 原样";
    const bare = open(bareSource);
    bare.search("左");
    bare.replaceCurrent();
    expect(bare.editor.getValue()).toBe(bareSource);
    expect(bare.message()).toContain("未执行替换");
  });

  it("源码模式的替换仍可直接写入管道、换行和表格分隔线", () => {
    const editor = open(header + "| 目标 | 原样 |", "source");
    editor.search("目标");
    editor.replacement(String.raw`a|b\n下一行`);
    editor.replaceCurrent();
    expect(editor.editor.getValue()).toBe(header + "| a|b\n下一行 | 原样 |");
    editor.search("---");
    editor.replacement("----");
    editor.replaceAll();
    expect(editor.editor.getValue()).toContain("| ---- | ---- |");
  });
});

describe("正则替换模板", () => {
  it.each(["inline", "source"] as const)("%s 同时支持 $0、$&、分组和字面美元符号", (mode) => {
    const editor = open("item2\n\n" + header + "| item1 item2 | 原样 |", mode);
    editor.regexp();
    editor.search("(item)([12])");
    editor.replacement("$0/$&/$1/$2/$$0");
    editor.replaceAll();
    expect(editor.editor.getValue()).toBe(
      "item2/item2/item/2/$0\n\n" +
        header +
        "| item1/item1/item/1/$0 item2/item2/item/2/$0 | 原样 |",
    );
    expect(editor.message()).toBe("已替换 3 项");
    expect(editor.status()).toMatch(/\/ 6$/);
  });
});

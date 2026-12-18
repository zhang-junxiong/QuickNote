// @vitest-environment jsdom

import { EditorSelection } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { getSearchQuery } from "@codemirror/search";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorAdapter,
  type EditorAdapter,
  type EditorLinkRequest,
  type EditorRenderMode,
} from "@/features/editor/editor-adapter";
import { editInlineText } from "@/features/editor/markdown/editing-shortcuts";
import { findLinkAt } from "@/features/editor/markdown/link-utils";
import { toggleTaskStatus } from "@/features/editor/markdown/task-status";

let editor: EditorAdapter | undefined;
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
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

function open(
  text: string,
  mode: EditorRenderMode = "inline",
  linkPicker?: (request: EditorLinkRequest) => void,
) {
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({
    parent,
    initial: text,
    mode,
    notePath: "Inbox/current.md",
    onLinkPicker: linkPicker,
  });
  const view = EditorView.findFromDOM(parent.querySelector(".cm-editor")!);
  if (!view) throw new Error("CodeMirror was not mounted");
  return { adapter: editor, view };
}

it.each(["inline", "source"] as const)("编辑列表首段后立即重新判定任务和引用（%s）", (mode) => {
  const source = [
    "- [p]: #q",
    "",
    "  [x] 次段 " + "中文".repeat(100),
    "",
    "  [x] 第三段",
    "",
    "  - 子项",
    "",
    "    [x] 子项的续段",
    "",
    "[x]: #章",
    "# 章",
  ].join("\r\n");
  const { view, adapter } = open(source, mode);
  const text = adapter.getValue();
  const at = text.indexOf("[x] 次段") + 1;
  const head = text.indexOf("[p]");
  const nodeAt = () =>
    ensureSyntaxTree(view.state, view.state.doc.length, 100)!.resolveInner(at, 1).name;
  expect(nodeAt()).toBe("TaskMarker");
  view.dispatch({ changes: { from: head, to: head + 1, insert: "P" }, userEvent: "input.type" });
  adapter.setSelection(at);
  expect(findLinkAt(view.state, at)?.url).toBe("#章");
  expect(toggleTaskStatus(view)).toBe(false);
  expect(adapter.getSourceValue()).toBe(source.replace("[p]", "Pp]"));
  expect(findLinkAt(view.state, text.indexOf("[x] 子项") + 1)?.url).toBe("#章");
  press(view, "z");
  expect(nodeAt()).toBe("TaskMarker");
  expect(adapter.getSourceValue()).toBe(source);
});

it.each(["inline", "source"] as const)(
  "only the first list paragraph is a GFM task in %s",
  (mode) => {
    const original = [
      "> -",
      ">   [X] 首段",
      ">   1. 子项",
      ">",
      ">      [x] 次段 [文档][x]",
      ">      续行 **粗体** 与 `[x]`",
      "",
      "[x]: https://example.test/guide",
    ].join("\r\n");
    const { view, adapter } = open(original, mode);
    const source = original.replace(/\r\n/g, "\n");
    const second = source.indexOf("[x] 次段");
    const secondEnd = source.indexOf(" 与 `") + " 与 `[x]`".length;
    const nodeAt = (offset: number) =>
      ensureSyntaxTree(view.state, view.state.doc.length, 1000)!.resolveInner(offset, 1);
    expect(nodeAt(source.indexOf("[X]") + 1).name).toBe("TaskMarker");
    const link = nodeAt(second + 1);
    expect(link.name).toBe("Link");
    expect(findLinkAt(view.state, second + 1)?.url).toBe("https://example.test/guide");
    if (mode === "inline") expect(view.contentDOM.querySelectorAll(".cm-md-task")).toHaveLength(1);
    const paragraph = link.parent!;
    expect(paragraph.name).toBe("Paragraph");
    expect(paragraph.parent?.name).toBe("ListItem");
    expect(paragraph.to).toBe(secondEnd);
    expect(paragraph.getChild("QuoteMark")).not.toBeNull();
    expect(paragraph.getChild("StrongEmphasis")).not.toBeNull();
    expect(paragraph.getChild("InlineCode")).not.toBeNull();
    adapter.setSelection(second + 3);
    expect(toggleTaskStatus(view)).toBe(false);
    expect(adapter.getSourceValue()).toBe(original);

    const from = source.indexOf("子项");
    view.dispatch({ changes: { from, to: second, insert: "" }, userEvent: "input.delete" });
    expect(nodeAt(from + 1).name).toBe("TaskMarker");
    expect(press(view, "z")).toBe(true);
    expect(nodeAt(second + 1).name).toBe("Link");
    expect(adapter.getSourceValue()).toBe(original);
  },
);

it.each(["正文中的 [定位](#目标)", "| 区域 |\n| --- |\n| [定位](#目标) |"])(
  "previews a rendered link and rejects an outdated action",
  async (markdown) => {
    const source = `${markdown}\n\n## 目标\n正文结尾`;
    const { adapter, view } = open(source);
    const link = await vi.waitFor(() => {
      const target = view.contentDOM.querySelector<HTMLElement>("[data-href]");
      expect(target).not.toBeNull();
      return target!;
    });
    const preview = adapter.prepareLinkPreview(link);
    expect(preview && decodeURIComponent(preview.href)).toBe("#目标");
    expect(preview?.current()).toBe(true);
    expect(adapter.getSelection()).toEqual({ from: 0, to: 0 });
    preview?.open();
    const target = source.lastIndexOf("目标");
    expect(adapter.getSelection()).toEqual({ from: target, to: target });
    expect(adapter.getValue()).toBe(source);

    adapter.setValue(`${source}\n新增行`);
    adapter.setSelection(0);
    expect(preview?.current()).toBe(false);
    preview?.open();
    expect(adapter.getSelection()).toEqual({ from: 0, to: 0 });
    adapter.setRenderMode("source");
    expect(adapter.prepareLinkPreview(link)).toBeNull();
  },
);

it("does not provide hover actions for a blocked link", () => {
  const { adapter, view } = open("[不允许](javascript:alert%281%29)");
  const link = view.contentDOM.querySelector<HTMLElement>(".cm-md-link-danger")!;
  expect(link).toBeTruthy();
  expect(adapter.prepareLinkPreview(link)).toBeNull();
});

it.each(["inline", "source"] as const)("工作区搜索在 %s 中按当前正文校验并选中匹配", (mode) => {
  const match = "Résumé 😀";
  const origin = `# 示例\r\n正文 ${match}\r\n`;
  const from = origin.replace(/\r\n/g, "\n").indexOf(match);
  const ranked = { from, to: from + match.length, text: match };
  const { adapter, view } = open(origin, mode);
  expect(adapter.revealSearchMatch(ranked)).toBe(true);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    match,
  );
  expect(view.state.selection.main.from).toBe(from);

  adapter.setValue(`未保存的前缀\n${origin}`);
  expect(adapter.revealSearchMatch(ranked)).toBe(true);
  expect(view.state.selection.main.from).toBe(from + "未保存的前缀\n".length);
  adapter.setValue(`前缀加长后的重复文字 ${match}\n再出现 ${match}`);
  const selection = view.state.selection;
  expect(adapter.revealSearchMatch(ranked)).toBe(false);
  expect(view.state.selection.eq(selection)).toBe(true);
});

function press(
  view: EditorView,
  key: string,
  shiftKey = false,
  ctrlKey = true,
  target: HTMLElement = view.contentDOM,
): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    keyCode:
      {
        "~": 192,
        "{": 219,
        "}": 221,
        "[": 219,
        "]": 221,
        "\\": 220,
        "=": 187,
        "-": 189,
        Enter: 13,
        Escape: 27,
        F3: 114,
        Tab: 9,
      }[key] ?? key.toUpperCase().charCodeAt(0),
    ctrlKey,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function fill(input: HTMLInputElement, value: string, isComposing = false) {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
}

function expireSyntaxBudget(action: () => void) {
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
  try {
    action();
  } finally {
    clock.mockRestore();
  }
}

it("applies opt-in Chinese typing in inline mode and leaves source edits literal", () => {
  const { adapter, view } = open("原有A。正文", "source");
  adapter.setChineseTyping({ spacing: true, cornerQuotes: true });
  const type = (input: string) => {
    adapter.setSelection(view.state.doc.length);
    view.dispatch(view.state.replaceSelection(input), { userEvent: "input.type" });
  };
  type("A");
  expect(adapter.getValue()).toBe("原有A。正文A");
  adapter.setRenderMode("inline");
  type("尾");
  expect(adapter.getValue()).toBe("原有A。正文A 尾");
  adapter.setChineseTyping({ spacing: false, cornerQuotes: false });
  type("A");
  expect(adapter.getValue()).toBe("原有A。正文A 尾A");
});

describe("结构化编辑快捷键", () => {
  const deleteModifiers = { ctrlKey: true, altKey: true, shiftKey: true };

  function structuralKey(view: EditorView, key: string, modifiers: KeyboardEventInit) {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    view.contentDOM.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("Ctrl+E 逐级选择行内样式，整段删除包括标记并可单步撤销", () => {
    const source = "前 **保留 _嵌套_ 文字** 后";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("嵌套"));
    expect(press(view, "e")).toBe(true);
    const selected = () =>
      view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    expect(selected()).toBe("嵌套");
    expect(press(view, "e")).toBe(true);
    expect(selected()).toBe("保留 _嵌套_ 文字");

    adapter.setSelection(source.indexOf("嵌套"));
    expect(structuralKey(view, "E", deleteModifiers)).toBe(true);
    expect(adapter.getValue()).toBe("前 **保留  文字** 后");
    expect(structuralKey(view, "E", { ...deleteModifiers, repeat: true })).toBe(true);
    expect(adapter.getValue()).toBe("前 **保留  文字** 后");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("保留列表父项，并可撤销删除含子项的整个内容块", () => {
    const source = "- 父项\n  - 删除\n    - 子项\n  - 保留\n\n其他";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("删除"));
    expect(structuralKey(view, "P", deleteModifiers)).toBe(true);
    expect(adapter.getValue()).toBe("- 父项\n  - 保留\n\n其他");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("只读、组字和 AltGraph 都不会触发删除", () => {
    const source = "**目标** 其余";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("目标"));
    adapter.setReadOnly(true);
    structuralKey(view, "E", deleteModifiers);
    adapter.setReadOnly(false);
    expect(structuralKey(view, "E", { ...deleteModifiers, isComposing: true })).toBe(false);
    expect(structuralKey(view, "E", { ...deleteModifiers, modifierAltGraph: true })).toBe(false);
    expect(adapter.getValue()).toBe(source);
  });
});

describe("Markdown 编辑快捷键", () => {
  it.each(["inline", "source"] as const)("%s 中选词、删除和撤销保留周围 Markdown", (mode) => {
    const text = "# 前文\n\n**中文** 与 can't";
    const { adapter, view } = open(text, mode);
    const start = text.indexOf("中文");
    adapter.setSelection(start + 1);
    expect(press(view, "d")).toBe(true);
    expect(adapter.getSelection()).toEqual({ from: start, to: start + 2 });
    expect(press(view, "d", true)).toBe(true);
    expect(adapter.getValue()).toBe("# 前文\n\n 与 can't");
    adapter.undo();
    expect(adapter.getValue()).toBe(text);
    adapter.setSelection(text.indexOf("can't") + 3);
    press(view, "d");
    const word = view.state.selection.main;
    expect(view.state.sliceDoc(word.from, word.to)).toBe("can't");
  });

  it("定位到原选区保留反向选区，词语删除遵守只读", () => {
    const text = "前文 alpha 后文";
    const { adapter, view } = open(text);
    view.dispatch({ selection: { anchor: 8, head: 3 } });
    const selection = view.state.selection;
    expect(press(view, "j")).toBe(true);
    expect(view.state.selection.eq(selection, true)).toBe(true);
    adapter.setReadOnly(true);
    press(view, "D", true);
    expect(adapter.getValue()).toBe(text);
    expect(view.state.selection.eq(selection, true)).toBe(true);
  });

  it("删除有格式段落边缘的词保留剩余样式和相邻文字", () => {
    const text = "a **text text**末尾";
    const { adapter, view } = open(text);
    adapter.setSelection(text.indexOf("text") + 1);
    press(view, "d", true);
    expect(adapter.getValue()).toBe("a **text**末尾");
    adapter.undo();
    adapter.setSelection(text.lastIndexOf("text") + 1);
    press(view, "d", true);
    expect(adapter.getValue()).toBe("a **text**末尾");

    const adjacent = "a**b**_c_";
    adapter.setValue(adjacent);
    adapter.setSelection(adjacent.indexOf("b"));
    press(view, "d", true);
    expect(adapter.getValue()).toBe(adjacent);
  });

  it("选词保留下划线标识符并排除斜体标记", () => {
    const text = "`_private_` 和 _word_";
    const { adapter, view } = open(text);
    for (const word of ["_private_", "word"]) {
      const from = text.indexOf(word);
      adapter.setSelection(from + 2);
      press(view, "d");
      expect(adapter.getSelection()).toEqual({ from, to: from + word.length });
    }
  });

  it("行内输入管道表头后按 Enter 创建 GFM 表格，保留后续文字，单步撤销", async () => {
    const heading = "| 型号 | A\\|B | ";
    const text = heading + "\n## 下一节";
    const { adapter, view } = open(text);
    adapter.setSelection(heading.length);
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe(heading + "\n| --- | --- |\n|  |  |\n\n## 下一节");
    await vi.waitFor(() => expect(document.activeElement?.className).toBe("cm-table-cell"));
    adapter.undo();
    expect(adapter.getValue()).toBe(text);
  });

  it.each([
    ["source", "", "| 型号 | 状态 |", ""],
    ["inline", "```md\n", "| 型号 | 状态 |", "\n```"],
    ["inline", "", "| A \\|", ""],
    ["inline", "", "| --- | --- |", ""],
  ] as const)("源码、代码围栏和不完整的表头按 Enter 不生成表格", (mode, before, header, after) => {
    const { adapter, view } = open(before + header + after, mode);
    adapter.setSelection(before.length + header.length);
    press(view, "Enter", false, false);
    expect(adapter.getValue()).not.toContain("\n| --- |");
    expect(adapter.getValue().startsWith(before + header + "\n")).toBe(true);
  });

  it.each([
    ["inline", false, "正文", "正文\n\n"],
    ["inline", true, "正文", "正文\n"],
    ["source", false, "正文", "正文\n"],
    ["inline", false, "1. 正文", "1. 正文\n2. "],
  ] as const)("%s 模式的换行保留所在 Markdown 结构", (mode, shift, source, expected) => {
    const { adapter, view } = open(source, mode);
    adapter.setSelection(source.length);
    expect(press(view, "Enter", shift, false)).toBe(true);
    expect(adapter.getValue()).toBe(expected);
  });

  it("任务框切换写入 Markdown、可撤销，实时只读时禁止切换", () => {
    const { adapter, view } = open("- [ ] 待办\n- [x] 完成");
    const checkbox = () => view.dom.querySelector<HTMLInputElement>(".cm-md-task")!;
    expect(checkbox().checked).toBe(false);
    checkbox().click();
    expect(adapter.getValue()).toBe("- [x] 待办\n- [x] 完成");
    adapter.undo();
    expect(adapter.getValue()).toBe("- [ ] 待办\n- [x] 完成");
    adapter.setReadOnly(true);
    expect(checkbox().disabled).toBe(true);
    checkbox().click();
    expect(adapter.getValue()).toBe("- [ ] 待办\n- [x] 完成");
  });

  it.each(["inline", "source"] as const)("%s 模式将反向选中的正文变成任务，一次撤销", (mode) => {
    const original = "准备材料\n核对结果";
    const { adapter, view } = open(original, mode);
    adapter.setSelection(original.length, 0);
    expect(press(view, "X", true)).toBe(true);
    const tasks = "- [ ] 准备材料\n- [ ] 核对结果";
    expect(adapter.getValue()).toBe(tasks);
    expect(view.state.selection.main.anchor).toBe(tasks.length);
    expect(view.state.selection.main.head).toBe("- [ ] ".length);
    if (mode === "inline") {
      const boxes = view.dom.querySelectorAll<HTMLInputElement>(".cm-md-task");
      expect(boxes).toHaveLength(2);
      expect(Array.from(boxes, (box) => box.checked)).toEqual([false, false]);
    }
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it("混合任务转换保留缩进、编号和已勾选状态，再切换仅移除复选框", () => {
    const ordinary = "- 根任务\n  - 已核对\n  - 子项\n\n10. 第一项\n11. 已有";
    const original = ordinary
      .replace("  - 已核对", "  - [X] 已核对")
      .replace("11. 已有", "11. [x] 已有");
    const tasks = "- [ ] 根任务\n  - [X] 已核对\n  - [ ] 子项\n\n10. [ ] 第一项\n11. [x] 已有";
    const { adapter, view } = open(original);
    adapter.setSelection(0, original.length);
    expect(press(view, "X", true)).toBe(true);
    expect(adapter.getValue()).toBe(tasks);
    expect(press(view, "X", true)).toBe(true);
    expect(adapter.getValue()).toBe(ordinary);
    adapter.undo();
    expect(adapter.getValue()).toBe(tasks);
  });

  it.each([
    ["", "- [ ] "],
    ["3.", "3. [ ] "],
  ] as const)("空行或已输入的列表标记 %j 可直接开始写任务", (source, expected) => {
    const { adapter, view } = open(source);
    adapter.setSelection(source.length);
    expect(press(view, "X", true)).toBe(true);
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.length);
    adapter.insertText("未完成");
    expect(press(view, "Enter", false, false)).toBe(true);
    const next = source === "" ? "- [ ] " : "4. [ ] ";
    expect(adapter.getValue()).toBe(expected + "未完成\n" + next);
  });

  it.each(["inline", "source"] as const)("%s 在有序任务之间续空复选框并正确重编号", (mode) => {
    const source = "3. [X] 已完成\n4. [x] 已核对\n5. 后续\n\n后记";
    const { adapter, view } = open(source, mode);
    adapter.setSelection(source.indexOf("\n"));
    expect(press(view, "Enter", false, false)).toBe(true);
    const expected = "3. [X] 已完成\n4. [ ] \n5. [x] 已核对\n6. 后续\n\n后记";
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.indexOf("\n5."));
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("回车拆开有序任务的正文且保留前一项有效的复选框", () => {
    const source = "3. [ ] 正文";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("正文"));
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe("3. [ ] \n4. [ ] 正文");
    expect(adapter.getSelection()?.from).toBe(adapter.getValue().indexOf("正文"));
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it.each([
    ["3. [ ] 初项\n4. [ ] ", "3. [ ] 初项\n"],
    ["3. [x] 父任务\n   1) [ ] 子任务\n   2) [ ] ", "3. [x] 父任务\n   1) [ ] 子任务\n4. [ ] "],
    ["- [X] 父任务\n  1. [ ] 子任务\n  2. [ ] ", "- [X] 父任务\n  1. [ ] 子任务\n- [ ] "],
    ["> 3. [ ] 引用任务", "> 3. [ ] 引用任务\n> 4. [ ] "],
    ["- [ ] 父任务\n  1) [x] 子任务", "- [ ] 父任务\n  1) [x] 子任务\n  2) [ ] "],
    ["3.\t[x] 制表符", "3.\t[x] 制表符\n4. [ ] "],
  ])("有序任务回车保留所属列表的层级、分隔符与父项状态", (source, expected) => {
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.length);
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.length);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("退出中间的空任务时保留已有文本并重编号后项", () => {
    const source = "3. [x] 首项\n4. [ ] \n5. [X] 后续";
    const { adapter, view } = open(source);
    adapter.setSelection(view.state.doc.line(2).to);
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe("3. [x] 首项\n\n4. [X] 后续");
    expect(adapter.getSelection()?.from).toBe(view.state.doc.line(2).from);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("同一有序任务列表的多个光标分别续复选框，重编号不会拼接", () => {
    const source = "3. [ ] 第一项\n4. [x] 第二项\n5. 第三项";
    const { adapter, view } = open(source, "source");
    const carets = [view.state.doc.line(1).to, view.state.doc.line(2).to];
    view.dispatch({
      selection: EditorSelection.create(
        carets.map((head) => EditorSelection.cursor(head)),
        1,
      ),
    });
    expect(press(view, "Enter", false, false)).toBe(true);
    const expected = "3. [ ] 第一项\n4. [ ] \n5. [x] 第二项\n6. [ ] \n7. 第三项";
    expect(adapter.getValue()).toBe(expected);
    expect(view.state.selection.ranges.map((range) => range.head)).toEqual([
      expected.indexOf("\n5."),
      expected.indexOf("\n7."),
    ]);
    expect(view.state.selection.mainIndex).toBe(1);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("有序任务在只读和中文输入法组字时回车不会改写正文", () => {
    const source = "3. [ ] 待办";
    const { adapter, view } = open(source);
    adapter.setSelection(source.length);
    adapter.setReadOnly(true);
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe(source);
    adapter.setReadOnly(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe(source);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });

  it("任务命令只转换选区内的正文和普通列表项，保护其他 Markdown 块", () => {
    const source = [
      "---\ntitle: 元数据\n---",
      "# 标题",
      "| A | B |\n| --- | --- |\n| 甲 | 乙 |",
      "```md\n- 代码内容\n```",
      "-     列表内的缩进代码",
      "[^说明]: 脚注",
      "$$\nx = 1\n$$",
      "> 引用",
      "[TOC]",
      "最后一段",
    ].join("\n\n");
    const { adapter, view } = open(source, "source");
    adapter.setSelection(0, source.length);
    expect(press(view, "X", true)).toBe(true);
    expect(adapter.getValue()).toBe(source.replace("最后一段", "- [ ] 最后一段"));
  });

  it("任务列表命令在只读和输入法组字期间不改变正文", () => {
    const { adapter, view } = open("准备");
    adapter.setSelection(0, 2);
    adapter.setReadOnly(true);
    expect(press(view, "X", true)).toBe(false);
    expect(adapter.runCommand("taskList")).toBe(false);
    adapter.setReadOnly(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    expect(press(view, "X", true)).toBe(false);
    expect(adapter.runCommand("taskList")).toBe(false);
    expect(adapter.getValue()).toBe("准备");
  });

  it.each(["inline", "source"] as const)("%s 模式粗体开关保留反向选区并可单步撤销", (mode) => {
    const { adapter, view } = open("中文笔记", mode);
    adapter.setSelection(4, 0);
    expect(press(view, "b")).toBe(true);
    expect(adapter.getValue()).toBe("**中文笔记**");
    expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([6, 2]);

    expect(press(view, "b")).toBe(true);
    expect(adapter.getValue()).toBe("中文笔记");
    expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([4, 0]);
    adapter.undo();
    expect(adapter.getValue()).toBe("**中文笔记**");
    adapter.redo();
    expect(adapter.getValue()).toBe("中文笔记");
  });

  it("Ctrl+B 可加粗紧接数字的中文标点，重复按键可取消", () => {
    const source = "先配置软件：77 条";
    const { adapter, view } = open(source);
    adapter.setSelection(0, source.indexOf("77"));
    expect(press(view, "b")).toBe(true);
    expect(adapter.getValue()).toBe("**先配置软件：**77 条");
    expect(view.dom.querySelector(".cm-md-strong")?.textContent).toBe("先配置软件：");
    expect(press(view, "b")).toBe(true);
    expect(adapter.getValue()).toBe(source);
  });

  it.each(["inline", "source"] as const)(
    "%s 模式 Ctrl+U 保留反向选区，单步撤销，及空选区开关",
    (mode) => {
      const { adapter, view } = open("需要 下划线", mode);
      adapter.setSelection(6, 0);
      expect(press(view, "u")).toBe(true);
      expect(adapter.getValue()).toBe("<u>需要 下划线</u>");
      expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([9, 3]);
      expect(press(view, "u")).toBe(true);
      expect(adapter.getValue()).toBe("需要 下划线");
      expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([6, 0]);
      adapter.undo();
      expect(adapter.getValue()).toBe("<u>需要 下划线</u>");
      adapter.undo();
      expect(adapter.getValue()).toBe("需要 下划线");

      adapter.setSelection(6);
      expect(press(view, "u")).toBe(true);
      expect(adapter.getValue()).toBe("需要 下划线<u></u>");
      expect(adapter.getSelection()).toEqual({ from: 9, to: 9 });
      expect(press(view, "u")).toBe(true);
      expect(adapter.getValue()).toBe("需要 下划线");
    },
  );

  it.each([
    ["highlight", "==方案 文档=="],
    ["subscript", "~方案\\ 文档~"],
    ["superscript", "^方案\\ 文档^"],
  ] as const)("%s 命令可退出格式并恢复源选区", (action, wrapped) => {
    const source = "方案 文档";
    const { adapter, view } = open(source);
    adapter.setSelection(source.length, 0);
    expect(adapter.runCommand(action)).toBe(true);
    expect(adapter.getValue()).toBe(wrapped);
    expect(view.state.selection.main.anchor).toBeGreaterThan(view.state.selection.main.head);
    expect(adapter.runCommand(action)).toBe(true);
    expect(adapter.getValue()).toBe(source);
    expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([
      source.length,
      0,
    ]);
    adapter.undo();
    expect(adapter.getValue()).toBe(wrapped);
  });

  it("上标内转义自身定界符和空格，同时保全已有反斜杠", () => {
    const slash = String.fromCharCode(92);
    const source = "a^b" + slash + " c";
    const { adapter } = open(source, "source");
    adapter.setSelection(0, source.length);
    adapter.runCommand("superscript");
    expect(adapter.getValue()).toBe("^a" + slash + "^b" + slash.repeat(3) + " c^");
    adapter.runCommand("superscript");
    expect(adapter.getValue()).toBe(source);

    const aliased = "<sup>" + source + "</sup>";
    adapter.setValue(aliased);
    adapter.setSelection(5, 5 + source.length);
    adapter.runCommand("superscript");
    expect(adapter.getValue()).toBe(source);
  });

  it("同一格式引擎在表格文本保留反向选区，脚本不会破坏代码、链接或公式", () => {
    const text = "空气 指数";
    const formatted = editInlineText(text, text.length, 0, "subscript");
    expect(formatted).toEqual({ value: "~空气\\ 指数~", from: 1, to: 7, backward: true });
    expect(editInlineText(formatted.value, formatted.to, formatted.from, "subscript")).toEqual({
      value: text,
      from: 0,
      to: text.length,
      backward: true,
    });
    for (const literal of ["[文档](here.md)", "$x^2$", "代码 `示例`"]) {
      expect(editInlineText(literal, 0, literal.length, "superscript").value).toBe(literal);
    }
    const afterSlash = "原文\\测试";
    expect(editInlineText(afterSlash, 3, 5, "superscript").value).toBe(afterSlash);
    const source = "```ts\n变量\n```";
    const { adapter } = open(source);
    const start = source.indexOf("变量");
    adapter.setSelection(start, start + 2);
    adapter.runCommand("underline");
    adapter.runCommand("highlight");
    expect(adapter.getValue()).toBe(source);
    adapter.setReadOnly(true);
    expect(adapter.runCommand("subscript")).toBe(false);
    expect(adapter.getValue()).toBe(source);
  });

  it("输入法组字开始后，Ctrl+U 和菜单格式命令都不会修改文档", () => {
    const { adapter, view } = open("编辑内容");
    adapter.setSelection(0, 4);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    press(view, "u");
    const composingSelection = adapter.getSelection();
    expect(adapter.runCommand("highlight")).toBe(false);
    expect(adapter.getValue()).toBe("编辑内容");
    expect(adapter.getSelection()).toEqual(composingSelection);
  });

  it.each(["inline", "source"] as const)(
    "%s 模式 Ctrl+\\ 清除嵌套格式，保留反向选区并可单步撤销",
    (mode) => {
      const source = "**外层 *内层* <u>==标记==</u>** ~~划线~~ ~空气\\ 指数~ ^最高^";
      const expected = "外层 内层 标记 划线 空气 指数 最高";
      const { adapter, view } = open(source, mode);
      adapter.setSelection(source.length, 0);
      expect(press(view, "\\")).toBe(true);
      expect(adapter.getValue()).toBe(expected);
      expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([
        expected.length,
        0,
      ]);
      adapter.undo();
      expect(adapter.getValue()).toBe(source);
      adapter.redo();
      expect(adapter.getValue()).toBe(expected);
    },
  );

  it("清除格式保留标题、列表、表格、链接引用、图片、脚注、公式和代码", () => {
    const unchanged = [
      "![**替代文字**](image.png) [**项目引用**][] [^备注] $**变量**$ `**命令**`",
      "",
      "[**项目引用**]: another.md",
      "[^备注]: **脚注内容**",
      "",
      "```md",
      "**围栏内容**",
      "```",
    ];
    const before = [
      "---",
      'title: "**文档**"',
      "---",
      "",
      "# **标题**",
      "",
      "1. ==项目==",
      "   - *子项目*",
      "",
      "> [**链接文字**](notes.md#标题) [**命名引用**][**项目引用**] [**占位链接**]()",
      "",
      "| **列** |",
      "| --- |",
      "| ~~值~~ |",
      "",
      ...unchanged,
    ].join("\n");
    const after = [
      "---",
      'title: "**文档**"',
      "---",
      "",
      "# 标题",
      "",
      "1. 项目",
      "   - 子项目",
      "",
      "> [链接文字](notes.md#标题) [命名引用][**项目引用**] [占位链接]()",
      "",
      "| 列 |",
      "| --- |",
      "| 值 |",
      "",
      ...unchanged,
    ].join("\n");
    const { adapter, view } = open(before, "source");
    adapter.setSelection(0, before.length);
    expect(press(view, "\\")).toBe(true);
    expect(adapter.getValue()).toBe(after);
  });

  it("混合选区只去除完全覆盖的格式，局部选区或光标可清除其所在格式", () => {
    const source = "**左段** ==中段== *右段*";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("段"), source.lastIndexOf("段"));
    expect(press(view, "\\")).toBe(true);
    expect(adapter.getValue()).toBe("**左段** 中段 *右段*");
    adapter.setSelection(2, 3);
    press(view, "\\");
    expect(adapter.getValue()).toBe("左段 中段 *右段*");
    adapter.setSelection(adapter.getValue().indexOf("右") + 1);
    press(view, "\\");
    expect(adapter.getValue()).toBe("左段 中段 右段");
  });

  it.each([
    ["# **样式标题**\n\n正文", "", "# **样式标题", "# 样式标题\n\n正文"],
    ["# **头部 <u>==尾部==</u>**", "", "# **头部 <u>==尾部", "# 头部 尾部"],
    ["**<u>==头部==</u> 尾部** 其余", "**<u>==", "**<u>==头部==</u> 尾部** 其余", "头部 尾部 其余"],
  ] as const)("行内选区覆盖可见文字时可以跳过隐藏格式标记", (source, before, through, expected) => {
    const { adapter, view } = open(source);
    adapter.setSelection(before.length, through.length);
    expect(press(view, "\\")).toBe(true);
    expect(adapter.getValue()).toBe(expected);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("跨行内格式边界的选区漏选正文时不会清除该格式", () => {
    const source = "# **头部 <u>==尾部==</u>**";
    const { adapter, view } = open(source);
    adapter.setSelection(0, source.indexOf("尾部") + 1);
    expect(press(view, "\\")).toBe(true);
    expect(adapter.getValue()).toBe(source);
  });

  it("清除格式保留未选中的相邻斜体", () => {
    const source = "**a**_b_";
    const { adapter, view } = open(source);
    adapter.setSelection(2, 3);
    expect(press(view, "\\")).toBe(true);
    expect(adapter.getValue()).toBe(source);
  });

  it("多个光标可同时清除共用的外层格式和各自的内层格式", () => {
    const source = "**外层 *第一段* ==第二段==**";
    const { adapter, view } = open(source);
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(source.indexOf("一")),
        EditorSelection.cursor(source.indexOf("二")),
      ]),
    });
    expect(press(view, "\\")).toBe(true);
    const text = "外层 第一段 第二段";
    expect(adapter.getValue()).toBe(text);
    expect(view.state.selection.ranges.map((range) => range.head)).toEqual([
      text.indexOf("一"),
      text.indexOf("二"),
    ]);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("清除格式拒绝改变段落结构，也不会修改只读文档或组字", () => {
    const source = "**# 正文**";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(0, source.length);
    press(view, "\\");
    expect(adapter.getValue()).toBe(source);

    adapter.setValue("**内容**");
    adapter.setSelection(2, 4);
    adapter.setReadOnly(true);
    expect(press(view, "\\")).toBe(false);
    expect(adapter.getValue()).toBe("**内容**");
    adapter.setReadOnly(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    expect(press(view, "\\")).toBe(false);
    expect(adapter.getValue()).toBe("**内容**");
  });

  it("表格命令保留反向选区、原有反斜杠和转义竖线", () => {
    const original = "**一\\|二** <sub>空气\\ 指数</sub> ^甲\\\\\\ 乙^";
    const expected = "一\\|二 空气\\ 指数 甲\\ 乙";
    expect(editInlineText(original, original.length, 0, "clearFormat")).toEqual({
      value: expected,
      from: 0,
      to: expected.length,
      backward: true,
    });
  });

  it("空选区将光标置于标记中，再按一次移除空标记", () => {
    const { adapter, view } = open("段落");
    adapter.setSelection(2);
    press(view, "i");
    expect(adapter.getValue()).toBe("段落**");
    expect(adapter.getSelection()).toEqual({ from: 3, to: 3 });
    press(view, "i");
    expect(adapter.getValue()).toBe("段落");
  });

  it("同一粗体中的两个光标只移除一组标记", () => {
    const { adapter, view } = open("**中文笔记**");
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(5)]),
    });
    press(view, "b");
    expect(adapter.getValue()).toBe("中文笔记");
    expect(view.state.selection.ranges.map((range) => range.head)).toEqual([1, 3]);
  });

  it("标题快捷键只处理涉及的行，普通段落键还原已有标题", () => {
    const { adapter, view } = open("甲\n### 乙 ##\n丙");
    adapter.setSelection(0, adapter.getValue().lastIndexOf("丙"));
    expect(press(view, "2")).toBe(true);
    expect(adapter.getValue()).toBe("## 甲\n## 乙 ##\n丙");
    expect(press(view, "0")).toBe(true);
    expect(adapter.getValue()).toBe("甲\n乙\n丙");
  });

  it.each(["inline", "source"] as const)(
    "%s 模式直接选择 H1 到 H6 保留正文的字面井号、缩进和反向选区",
    (mode) => {
      const source = "  发布草稿 ###  \n\n尾段";
      const { adapter, view } = open(source, mode);
      const from = source.indexOf("发布");
      const to = source.indexOf(" ###");
      adapter.setSelection(to, from);
      for (const level of [1, 2, 3, 4, 5, 6]) {
        press(view, String(level));
        const expected = `  ${"#".repeat(level)} 发布草稿 \\###  \n\n尾段`;
        expect(adapter.getValue()).toBe(expected);
        const { anchor, head } = view.state.selection.main;
        expect(expected.slice(head, anchor)).toBe("发布草稿");
        adapter.undo();
        expect(adapter.getValue()).toBe(source);
        expect(view.state.selection.main.anchor).toBe(to);
        expect(view.state.selection.main.head).toBe(from);
      }
    },
  );

  it("直接选择级别时识别 Setext 标题，保留多行正文和相邻段落", () => {
    const source = "题目 #\n====  \n后段";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.indexOf("="));
    press(view, "2");
    expect(adapter.getValue()).toBe("题目 #\n----  \n后段");
    press(view, "4");
    expect(adapter.getValue()).toBe("#### 题目 \\#\n后段");
    adapter.undo();
    adapter.undo();
    expect(adapter.getValue()).toBe(source);

    const multi = "第一行\n第二行\n---\n后段";
    adapter.setValue(multi);
    adapter.setSelection(multi.indexOf("二"));
    press(view, "1");
    expect(adapter.getValue()).toBe("第一行\n第二行\n===\n后段");
    press(view, "3");
    expect(adapter.getValue()).toBe("第一行\n第二行\n===\n后段");
    press(view, "0");
    expect(adapter.getValue()).toBe("第一行\n第二行\n\n后段");
    adapter.undo();
    adapter.undo();
    expect(adapter.getValue()).toBe(multi);

    // A one-character Setext underline is valid. Reapplying its existing level
    // must preserve its spelling and must not add an undo step.
    adapter.setValue("短标题\n=");
    adapter.setSelection(1);
    press(view, "1");
    expect(adapter.getValue()).toBe("短标题\n=");
    press(view, "2");
    expect(adapter.getValue()).toBe("短标题\n-");
    press(view, "2");
    adapter.undo();
    expect(adapter.getValue()).toBe("短标题\n=");
  });

  it("绝对标题快捷键只修改选区内的正文和标题，元数据及其他结构保持原文", () => {
    const blocks = [
      "---",
      "title: 草稿",
      "---",
      "",
      "```md",
      "# 围栏内",
      "```",
      "",
      "$$",
      "x + y",
      "$$",
      "",
      "[^注]: 定义",
      "",
      "| 一 | 二 |",
      "| --- | --- |",
      "| 甲 | 乙 |",
      "",
      "[TOC]",
      "",
    ].join("\n");
    const source = blocks + "\n> # 引用 #\n\n- ## 列表\n\n正文";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.length, 0);
    press(view, "4");
    expect(adapter.getValue()).toBe(blocks + "\n> #### 引用 #\n\n- #### 列表\n\n#### 正文");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
    press(view, "0");
    expect(adapter.getValue()).toBe(blocks + "\n> 引用\n\n- 列表\n\n正文");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("正文快捷键保留分隔线并避开会被重新解释成列表的标题正文", () => {
    const source = "# 标题\n---\n\n# - 字面列表";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.length, 0);
    press(view, "0");
    expect(adapter.getValue()).toBe("标题\n\n---\n\n# - 字面列表");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it.each(["inline", "source"] as const)("%s 模式不会用标题拆开跨行行内内容", (mode) => {
    const { adapter, view } = open("", mode);
    for (const construct of ["[第一\n第二](#本章)", "`第一\n第二`", "**第一\n第二**"]) {
      const text = "文中 " + construct + " 续";
      const source = text + "\r\n\r\n旁段 [完整](#本章)";
      adapter.setValue(source);
      for (const word of ["第一", "第二"]) {
        const start = text.indexOf(word);
        adapter.setSelection(start + 2, start);
        press(view, "2");
        expect(adapter.getSourceValue()).toBe(source);
        expect(view.state.selection.main.anchor).toBe(start + 2);
        expect(view.state.selection.main.head).toBe(start);
      }
      // Selecting both halves cannot turn them into separate ATX lines
      // without breaking the inline construct. A separate paragraph still converts.
      adapter.setSelection(adapter.getValue().length, 0);
      press(view, "2");
      expect(adapter.getSourceValue()).toBe(text + "\r\n\r\n## 旁段 [完整](#本章)");
      adapter.undo();
      expect(adapter.getSourceValue()).toBe(source);
      expect(view.state.selection.main.head).toBe(0);
    }
  });

  it.each(["inline", "source"] as const)(
    "%s 模式 Ctrl+= 和 Ctrl+- 逐级调整标题，保持标题正文、缩进和尾部井号",
    (mode) => {
      const source = "  ##  标题 **正文** ### ";
      const raised = "  ###  标题 **正文** ### ";
      const { adapter, view } = open(source, mode);
      adapter.setSelection(source.indexOf("正文") + 2, source.indexOf("正文"));
      expect(press(view, "=")).toBe(true);
      expect(adapter.getValue()).toBe(raised);
      const { anchor, head } = view.state.selection.main;
      expect(anchor - head).toBe(2);
      expect(raised.slice(head, anchor)).toBe("正文");
      expect(press(view, "-")).toBe(true);
      expect(adapter.getValue()).toBe(source);
      adapter.undo();
      expect(adapter.getValue()).toBe(raised);
      adapter.undo();
      expect(adapter.getValue()).toBe(source);
    },
  );

  it("标题级别在正文和 H6 间停止，跨行选区逐行调整并单步撤销", () => {
    const source = "# 甲 #\n###### 乙\n丙\n\n余下";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("丙") + 1, 0);
    press(view, "=");
    expect(adapter.getValue()).toBe("## 甲 #\n###### 乙\n# 丙\n\n余下");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
    press(view, "-");
    expect(adapter.getValue()).toBe("甲\n##### 乙\n丙\n\n余下");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("相对快捷键保留 Setext 标题样式，并能将单行 Setext H2 调至 H3", () => {
    const source = "题目\n----  \n后段";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.indexOf("-"));
    press(view, "-");
    expect(adapter.getValue()).toBe("题目\n====  \n后段");
    press(view, "-");
    expect(adapter.getValue()).toBe("题目\n\n后段");
    adapter.undo();
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
    press(view, "=");
    expect(adapter.getValue()).toBe("### 题目\n后段");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);

    const multi = "第一行\n第二行\n---";
    adapter.setValue(multi);
    adapter.setSelection(multi.indexOf("第二"));
    press(view, "=");
    expect(adapter.getValue()).toBe(multi);
    press(view, "-");
    expect(adapter.getValue()).toBe("第一行\n第二行\n===");
  });

  it("相对快捷键可调引用和列表中的现有 ATX 标题，保留外层标记", () => {
    const source = "> # 甲 #\n\n- ## 乙";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.length, 0);
    press(view, "=");
    expect(adapter.getValue()).toBe("> ## 甲 #\n\n- ### 乙");
    adapter.undo();
    press(view, "-");
    expect(adapter.getValue()).toBe("> 甲\n\n- # 乙");
  });

  it.each([
    ["首段\n# 标题\n尾段", "首段\n\n标题\n\n尾段"],
    ["> # 标题\n> 后续", "> 标题\n>\n> 后续"],
    ["> 首段\n> # 标题\n> 尾段", "> 首段\n>\n> 标题\n>\n> 尾段"],
    ["> # 标题\n后续", "> 标题\n>\n后续"],
    ["> 初段\n>\n> # 标题\n>\n> 后续", "> 初段\n>\n> 标题\n>\n> 后续"],
    ["- 首段\n  # 标题\n  尾段", "- 首段\n\n  标题\n\n  尾段"],
    ["- > # 标题\n  > 后续", "- > 标题\n  >\n  > 后续"],
    ["- # 标题\n- 下一项", "- 标题\n- 下一项"],
  ] as const)("H1 降为段落保留原段落和容器分隔 %#", (source, expected) => {
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.indexOf("标题") + 2);
    expect(press(view, "-")).toBe(true);
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.indexOf("标题") + 2);
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("连续选中的 H1 同时降为段落时，每个段落只增加一处必要分隔", () => {
    const source = "# 第一\n# 第二\n# 第三";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(source.length, 0);
    expect(press(view, "-")).toBe(true);
    expect(adapter.getValue()).toBe("第一\n\n第二\n\n第三");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("降为段落时保留相邻分割线，升为标题时保留可见的尾部井号", () => {
    const source = "# **标题**\n---\n尾端 ###";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(5);
    press(view, "-");
    expect(adapter.getValue()).toBe("**标题**\n\n---\n尾端 ###");
    adapter.setSelection(adapter.getValue().indexOf("尾端"));
    press(view, "=");
    expect(adapter.getValue()).toBe("**标题**\n\n---\n# 尾端 \\###");
  });

  it("标题升降保护结构块、表格内容、脚注、元数据和数学公式", () => {
    const source = [
      "---",
      "title: 样例",
      "---",
      "",
      "| 表头 | 下一列 |",
      "| --- | --- |",
      "| 甲 | 乙 |",
      "",
      "```md",
      "# 代码内容",
      "```",
      "",
      "[^注]: 脚注定义",
      "",
      "[TOC]",
      "",
      "$$",
      "## 公式内容",
      "$$",
    ].join("\n");
    const { adapter, view } = open(source, "source");
    adapter.setSelection(0, source.length);
    press(view, "=");
    press(view, "-");
    expect(adapter.getValue()).toBe(source);

    adapter.setValue("# - 字面列表");
    adapter.setSelection(4);
    press(view, "-");
    expect(adapter.getValue()).toBe("# - 字面列表");
  });

  it("调整标题不会修改只读文档或中断输入法组字", () => {
    const { adapter, view } = open("## 标题");
    adapter.setSelection(4);
    adapter.setReadOnly(true);
    expect(press(view, "=")).toBe(false);
    expect(press(view, "3")).toBe(false);
    adapter.setReadOnly(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(press(view, "-")).toBe(false);
    expect(press(view, "0")).toBe(false);
    expect(adapter.getValue()).toBe("## 标题");
  });

  it("行内表格单元格聚焦时，标题快捷键不会修改正文", async () => {
    const source = "# 标题\n\n| 表头 |\n| --- |\n| 内容 |";
    const { adapter, view } = open(source);
    const cell = await vi.waitFor(() => {
      const input = view.dom.querySelector<HTMLTextAreaElement>(".cm-table-cell");
      expect(input).not.toBeNull();
      return input!;
    });
    cell.focus();
    const before = cell.value;
    press(view, "=", false, true, cell);
    press(view, "-", false, true, cell);
    expect(cell.value).toBe(before);
    expect(adapter.getValue()).toBe(source);
  });

  it("创建链接时将光标放入地址，已有链接可直接选择地址", () => {
    const { adapter, view } = open("文档");
    adapter.setSelection(0, 2);
    expect(press(view, "k")).toBe(true);
    expect(adapter.getValue()).toBe("[文档]()");
    expect(adapter.getSelection()).toEqual({ from: 5, to: 5 });
    press(view, "k");
    expect(adapter.getValue()).toBe("[文档]()");
    adapter.insertText("https://example.com");
    adapter.setSelection(2);
    press(view, "k");
    const { from, to } = adapter.getSelection()!;
    expect(adapter.getValue().slice(from, to)).toBe("https://example.com");
  });

  it("正文快捷键先预览链接，确认后用相对 Markdown 路径写入并可单步撤销", () => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const text = "左 **加粗** 右";
    const { adapter, view } = open(text, "inline", onPicker);
    adapter.setSelection(text.indexOf("右"), 2);
    expect(press(view, "k")).toBe(true);
    expect(adapter.getValue()).toBe(text);
    const request = onPicker.mock.calls[0]?.[0];
    expect(request).toMatchObject({ text: "加粗", href: "", markdown: text });
    expect(request?.apply("加粗", "../资料/测试(二)%20%23.md#标题")).toBe(true);
    expect(adapter.getValue()).toBe("左 [**加粗**](../资料/测试%28二%29%20%23.md#标题) 右");
    expect(findLinkAt(view.state, 5)?.url).toBe("../资料/测试%28二%29%20%23.md#标题");
    expect(view.state.selection.main.anchor).toBeGreaterThan(view.state.selection.main.head);
    adapter.undo();
    expect(adapter.getValue()).toBe(text);
  });

  it("编辑链接显示文字时保留原地址源码和标题，改单次引用不影响其他引用", () => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const text =
      '正文 [**原文**](<../资料/文 档.md> "原题") [甲][位置] [乙][位置]\n\n[位置]: ./来源.md';
    const { adapter } = open(text, "inline", onPicker);
    adapter.setSelection(text.indexOf("原文"));
    expect(adapter.runCommand("link")).toBe(true);
    const direct = onPicker.mock.calls[0]?.[0];
    expect(direct).toMatchObject({ text: "原文", href: "../资料/文 档.md" });
    expect(direct?.apply("新[字]", direct.href)).toBe(true);
    expect(adapter.getValue()).toContain('[新\\[字\\]](<../资料/文 档.md> "原题")');
    const refStart = adapter.getValue().indexOf("甲");
    adapter.setSelection(refStart);
    expect(adapter.runCommand("link")).toBe(true);
    const reference = onPicker.mock.calls[1]?.[0];
    expect(reference).toMatchObject({ text: "甲", href: "./来源.md" });
    expect(reference?.apply("甲", "#本页")).toBe(true);
    expect(adapter.getValue()).toContain("[甲](#本页) [乙][位置]\n\n[位置]: ./来源.md");
  });

  it("拒绝非法地址和过期对话框，源码模式仍可直接书写 Markdown", () => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const { adapter, view } = open("正文", "inline", onPicker);
    adapter.setSelection(0, 2);
    expect(adapter.runCommand("link")).toBe(true);
    const request = onPicker.mock.calls[0]?.[0];
    expect(request?.apply("正文", "javascript:alert(1)")).toBe(false);
    expect(request?.apply("正文", "../../外部.pdf")).toBe(false);
    adapter.setSelection(0);
    expect(request?.apply("正文", "#可用标题")).toBe(false);
    adapter.setSelection(0, 2);
    adapter.setValue("已替换");
    expect(request?.apply("正文", "#")).toBe(false);
    adapter.setRenderMode("source");
    adapter.setSelection(0, 3);
    expect(press(view, "k")).toBe(true);
    expect(adapter.getValue()).toBe("[已替换]()");
    expect(onPicker).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["前文\n\n```md\n链接内容\n```", "链接内容"],
    ["---\ntitle: 文档\n---\n\n正文", "文档"],
    ["| 表头 |\n| --- |\n| 单元格 |", "单元格"],
    ["正文 ![图片](assets/a.png)", "图片"],
    ["正文 $x+y$", "x+y"],
    ["正文 [甲](#现有) 后续", "正文 [甲"],
  ])("受保护位置不会打开正文链接选择器", (text, selected) => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const { adapter, view } = open(text, "inline", onPicker);
    const start = text.indexOf(selected);
    adapter.setSelection(start, start + selected.length);
    press(view, "k");
    expect(onPicker).not.toHaveBeenCalled();
    expect(adapter.getValue()).toBe(text);
  });

  it("无选区时创建网址链接，保留查询语义并转义 Markdown 标记", () => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const { adapter, view } = open("", "inline", onPicker);
    expect(adapter.runCommand("link")).toBe(true);
    const request = onPicker.mock.calls[0]?.[0];
    expect(request?.apply("[入口]", "https://example.invalid/path(2)?a=1&b=%23")).toBe(true);
    expect(adapter.getValue()).toBe(
      "[\\[入口\\]](https://example.invalid/path%282%29?a=1&amp;b=%23)",
    );
    expect(findLinkAt(view.state, 5)?.url).toBe("https://example.invalid/path%282%29?a=1&b=%23");
  });

  it("拒绝会把正文链接解析成图片的上下文，未定义引用的方括号仍是文字", () => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const source = "!入口\n\n[草案]";
    const { adapter } = open(source, "inline", onPicker);
    adapter.setSelection(1, 3);
    expect(adapter.runCommand("link")).toBe(true);
    expect(onPicker.mock.calls[0]?.[0].apply("入口", "#首页")).toBe(false);
    expect(adapter.getValue()).toBe(source);
    const start = source.indexOf("[");
    adapter.setSelection(start, source.length);
    expect(adapter.runCommand("link")).toBe(true);
    const request = onPicker.mock.calls[1]?.[0];
    expect(request?.text).toBe("[草案]");
    expect(request?.apply("[草案]", "#首页")).toBe(true);
    expect(adapter.getValue()).toBe("!入口\n\n[\\[草案\\]](#首页)");
  });

  it.each([
    { picker: true, action: "打开链接选择器", calls: 1, row: "| 资料 |" },
    { picker: false, action: "插入 Markdown 链接", calls: 0, row: "| [资料]() |" },
  ])("表格的 Ctrl+K $action", async ({ picker, calls, row }) => {
    const onPicker = vi.fn<(request: EditorLinkRequest) => void>();
    const source = "正文\n\n| 名称 |\n| --- |\n| 资料 |";
    const { adapter, view } = open(source, "inline", picker ? onPicker : undefined);
    const cell = await vi.waitFor(() => {
      const input = view.dom.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]');
      expect(input).not.toBeNull();
      return input!;
    });
    cell.focus();
    cell.select();
    expect(press(view, "k", false, true, cell)).toBe(true);
    expect(onPicker).toHaveBeenCalledTimes(calls);
    expect(adapter.getValue()).toBe(source.replace("| 资料 |", row));
  });

  it("行内代码使用更长反引号保护原文，代码块命令可撤销", () => {
    const text = "`代码";
    const { adapter, view } = open(text, "source");
    adapter.setSelection(0, text.length);
    expect(press(view, "~", true)).toBe(true);
    expect(adapter.getValue()).toBe("`` `代码 ``");
    press(view, "~", true);
    expect(adapter.getValue()).toBe(text);
    expect(press(view, "K", true)).toBe(true);
    expect(adapter.getValue()).toBe("```\n`代码\n```");
    press(view, "1");
    expect(adapter.getValue()).toBe("```\n`代码\n```");
    adapter.undo();
    expect(adapter.getValue()).toBe(text);
  });

  it.each([
    ["```", "```", ""],
    ["````typescript", "````", ""],
    ["  ~~~ Python 示例", "~~~", "  "],
  ])("输入 %s 后回车可闭合代码块并编辑，且一次撤销", (opener, marker, indent) => {
    const source = `# 前文\n\n${opener}\n后续正文`;
    const { adapter, view } = open(source);
    const end = source.indexOf("\n后续正文");
    adapter.setSelection(end);

    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe(`# 前文\n\n${opener}\n${indent}\n${indent}${marker}\n后续正文`);
    expect(adapter.getSelection()).toEqual({
      from: end + 1 + indent.length,
      to: end + 1 + indent.length,
    });
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it.each([
    ["inline", "```js\nlet x = 1;\n```", "```js", ""],
    ["inline", "````\n```python\n````", "````\n```python", ""],
    ["inline", "    ```python", "    ```python", "    "],
    ["source", "```python", "```python", ""],
  ] as const)("%s 模式遵守已有围栏和源码输入规则", (mode, source, prefix, indent) => {
    const { adapter, view } = open(source, mode);
    adapter.setSelection(prefix.length);
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe(prefix + "\n" + indent + source.slice(prefix.length));
  });

  it("只读或中文组字期间不闭合围栏", () => {
    const source = "```text";
    const { adapter, view } = open(source);
    adapter.setSelection(source.length);
    const composing = vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
    press(view, "Enter", false, false);
    composing.mockRestore();
    expect(adapter.getValue()).not.toContain("\n```");

    adapter.setReadOnly(true);
    const before = adapter.getValue();
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe(before);
  });

  it.each(["inline", "source"] as const)("%s 模式可以创建、转换及取消列表", (mode) => {
    const { adapter, view } = open("甲\n乙", mode);
    adapter.setSelection(0, 3);
    expect(press(view, "{", true)).toBe(true);
    expect(adapter.getValue()).toBe("1. 甲\n2. 乙");
    expect(press(view, "}", true)).toBe(true);
    expect(adapter.getValue()).toBe("- 甲\n- 乙");
    expect(press(view, "}", true)).toBe(true);
    expect(adapter.getValue()).toBe("甲\n乙");
    adapter.undo();
    expect(adapter.getValue()).toBe("- 甲\n- 乙");
  });

  it.each(["inline", "source"] as const)(
    "%s 取消末项编号后，新段可以先输入再设 H1 至 H6",
    (mode) => {
      const source = "1. 保留条目\n2. 取消编号";
      const { adapter, view } = open(source, mode);
      adapter.setSelection(source.length);
      expect(adapter.runCommand("orderedList")).toBe(true);
      expect(adapter.getValue()).toBe("1. 保留条目\n\n取消编号");
      press(view, "Enter", false, false);
      adapter.insertText("新标题");
      const paragraph = adapter.getValue();
      for (let level = 1; level <= 6; level++) {
        expect(press(view, String(level))).toBe(true);
        expect(adapter.getValue()).toBe(paragraph.replace("新标题", "#".repeat(level) + " 新标题"));
        const heading = ensureSyntaxTree(view.state, view.state.doc.length, 100)?.topNode.lastChild;
        expect(heading?.name).toBe("ATXHeading" + level);
        adapter.undo();
        expect(adapter.getValue()).toBe(paragraph);
      }
    },
  );

  it("取消中间的有序条目时保留两端列表与选区", () => {
    const source = "1. 甲\n2. 乙\n3. 丙\n4. 丁";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("丙") + 1, source.indexOf("乙"));
    press(view, "{", true);
    expect(adapter.getValue()).toBe("1. 甲\n\n乙\n丙\n\n4. 丁");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      "乙\n丙",
    );
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it("取消嵌套条目后可将同级续段设为标题，保留父项和后续编号", () => {
    const source = "10. 父项\n    1. 子项\n    2. 后项";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("子项") + 2);
    press(view, "{", true);
    press(view, "Enter", false, false);
    adapter.insertText("小节");
    press(view, "2");
    expect(adapter.getValue()).toContain("    ## 小节");
    const tree = ensureSyntaxTree(view.state, view.state.doc.length, 100)!;
    expect(tree.toString()).toContain("ATXHeading2(HeaderMark)");
    expect(adapter.getValue().endsWith("\n    2. 后项")).toBe(true);
  });

  it("已有笔记中未留空行的列表续段可单独设为标题", () => {
    const source = "1. 原条目\n已取消的编号\n下一节";
    const { adapter, view } = open(source);
    adapter.setSelection(source.length);
    press(view, "1");
    expect(adapter.getValue()).toBe("1. 原条目\n已取消的编号\n# 下一节");
    adapter.undo();
    expect(adapter.getValue()).toBe(source);
  });

  it.each(["inline", "source"] as const)("%s 嵌套正文换段不重编父级的后续编号", (mode) => {
    const source = "1. 父项\n   5. 前项\n   6. 取消编号\n   7. 后项\n2. 下一父项";
    const { adapter, view } = open(source, mode);
    adapter.setSelection(source.indexOf("取消编号") + 4);
    press(view, "{", true);
    press(view, "Enter", false, false);
    adapter.insertText("章节");
    press(view, "1");
    const separator = mode === "inline" ? "\n\n" : "\n";
    expect(adapter.getValue()).toBe(
      "1. 父项\n   5. 前项\n\n   取消编号" + separator + "   # 章节\n\n   7. 后项\n2. 下一父项",
    );
  });

  it("取消夹在无序列表和分隔线之间的编号后保持三个独立块", () => {
    const source = "- 其他清单\n1. 正文\n---";
    const { adapter, view } = open(source);
    adapter.setSelection(source.indexOf("正文") + 2);
    press(view, "{", true);
    expect(adapter.getValue()).toBe("- 其他清单\n\n正文\n\n---");
    expect(ensureSyntaxTree(view.state, view.state.doc.length, 100)?.toString()).toBe(
      "Document(BulletList(ListItem(ListMark,Paragraph)),Paragraph,HorizontalRule)",
    );
  });

  it.each(["inline", "source"] as const)("%s 可在退出的三层列表先设级别再输入标题", (mode) => {
    const source = "1. 甲\n   1. 乙\n      1. 丙";
    const { adapter, view } = open(source, mode);
    adapter.setSelection(source.length);
    press(view, "{", true);
    press(view, "Enter", false, false);
    press(view, "2");
    adapter.insertText("后续");
    const tree = ensureSyntaxTree(view.state, view.state.doc.length, 100)!;
    expect(adapter.getValue().endsWith("\n      ## 后续")).toBe(true);
    expect(tree.toString()).toContain("ATXHeading2(HeaderMark)");
  });

  it.each(["    代码\n    ", "```md\n\n```"])("代码中的空行仍保留原文 %j", (source) => {
    const { adapter, view } = open(source);
    adapter.setSelection(source.startsWith(" ") ? source.length : source.indexOf("\n") + 1);
    press(view, "2");
    expect(adapter.getValue()).toBe(source);
  });

  it("创建列表不会改写代码块和表格源码", () => {
    const source = "```ts\nitem\n```\n\n| A | B |\n| --- | --- |\n| x | y |";
    const { adapter, view } = open(source, "source");
    adapter.setSelection(0, source.length);
    press(view, "{", true);
    expect(adapter.getValue()).toBe(source);
  });

  it.each(["inline", "source"] as const)("%s 模式在新建的第二项按 Tab 创建子列表", (mode) => {
    const { adapter, view } = open("第一项", mode);
    adapter.setSelection(0, 3);
    press(view, "{", true);
    adapter.setSelection(adapter.getValue().length);
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe("1. 第一项\n2. ");
    expect(press(view, "Tab", false, false)).toBe(true);
    const nested = adapter.getValue();
    expect(nested).toMatch(/^1\. 第一项\n {3,}1\. $/);
    expect(adapter.getSelection()?.from).toBe(nested.length);
    expect(press(view, "Tab", true, false)).toBe(true);
    expect(adapter.getValue()).toBe("1. 第一项\n2. ");
    adapter.undo();
    expect(adapter.getValue()).toBe(nested);
  });

  it.each(["inline", "source"] as const)("%s indents a new Chinese-numbered item", (mode) => {
    const { adapter, view } = open("", mode);
    adapter.insertText("1、事项");
    expect(press(view, "Enter", false, false)).toBe(true);
    expect(adapter.getValue()).toBe("1、事项\n2、");
    expect(press(view, "Tab", false, false)).toBe(true);
    expect(adapter.getValue()).toBe("1、事项\n  1、");
    adapter.undo();
    expect(adapter.getValue()).toBe("1、事项\n2、");
    press(view, "Tab", false, false);
    adapter.insertText("子项");
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe("1、事项\n  1、子项\n  2、");
    press(view, "Tab", true, false);
    expect(adapter.getValue()).toBe("1、事项\n  1、子项\n2、");
  });

  it.each(["1. 事项", "1、事项"])("converts only the generated second item of %s", (first) => {
    const { adapter, view } = open("", "inline");
    adapter.insertText(first);
    expect(press(view, "Enter", false, false)).toBe(true);
    const before = adapter.getValue();
    expect(adapter.runCommand("bulletList")).toBe(true);
    expect(adapter.getValue()).toBe(first + "\n\n- ");
    expect(adapter.getSelection()?.from).toBe(adapter.getValue().length);
    expect(ensureSyntaxTree(view.state, view.state.doc.length, 100)?.topNode.lastChild?.name).toBe(
      "BulletList",
    );
    adapter.undo();
    expect(adapter.getValue()).toBe(before);
    adapter.insertText("第二项");
    expect(adapter.runCommand("bulletList")).toBe(true);
    expect(adapter.getValue()).toBe(first + "\n- 第二项");
  });
  it.each(["inline", "source"] as const)("%s 退出中文子编号时只顺延冲突的同级后项", (mode) => {
    const original =
      "01、父项\n  01、子项\n  02、\n02、后项\n  01、后项的子项\n03、第三项\n08、跳号";
    const { adapter, view } = open(original, mode);
    adapter.setSelection(original.indexOf("  02、") + "  02、".length);
    expect(press(view, "Tab", true, false)).toBe(true);
    const expected = "01、父项\n  01、子项\n02、\n03、后项\n  01、后项的子项\n04、第三项\n08、跳号";
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.indexOf("\n03、后项"));
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
    adapter.redo();
    expect(adapter.getValue()).toBe(expected);
  });

  it("退出中间的空中文子项时，后面的子项仍属于原父项", () => {
    const original = "1、父项\n  1、前子项\n  2、\n  3、后子项\n2、后父项";
    const { adapter, view } = open(original);
    adapter.setSelection(original.indexOf("  2、") + "  2、".length);
    expect(press(view, "Tab", true, false)).toBe(true);
    const expected = "1、父项\n  1、前子项\n  3、后子项\n2、\n3、后父项";
    expect(adapter.getValue()).toBe(expected);
    expect(adapter.getSelection()?.from).toBe(expected.indexOf("\n3、后父项"));
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
  });

  it.each(["2、改无序", "2、"])("中文中间项 %s 改成无序时不会吞掉后项", (selected) => {
    const original = "1、保留\n" + selected + "\n3、下一项";
    const { adapter } = open(original);
    adapter.setSelection(original.indexOf(selected) + selected.length);
    expect(adapter.runCommand("bulletList")).toBe(true);
    const expected =
      selected === "2、" ? "1、保留\n\n- \n\n3、下一项" : "1、保留\n- 改无序\n\n3、下一项";
    expect(adapter.getValue()).toBe(expected);
    adapter.undo();
    expect(adapter.getValue()).toBe(original);
    adapter.redo();
    expect(adapter.getValue()).toBe(expected);
  });

  it("多位编号的列表按上一项的正文列缩进，回车继续子列表编号", () => {
    const { adapter, view } = open("10. 第一项", "source");
    adapter.setSelection(adapter.getValue().length);
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe("10. 第一项\n11. ");
    press(view, "[");
    expect(adapter.getValue()).toMatch(/^10\. 第一项\n {4,}1\. $/);
    adapter.insertText("子项");
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toMatch(/\n {4,}1\. 子项\n {4,}2\. $/);
    press(view, "]");
    expect(adapter.getValue()).toMatch(/\n {4,}1\. 子项\n11\. $/);
  });

  it.each(["]", "Tab"])("%s 等待多位编号子项的语法树，再退到父级编号", (key) => {
    const { adapter, view } = open("10. 第一项", "source");
    adapter.setSelection(adapter.getValue().length);
    press(view, "Enter", false, false);
    press(view, "[");
    adapter.insertText("子项");
    expireSyntaxBudget(() => press(view, "Enter", false, false));
    expect(adapter.getValue()).toBe("10. 第一项\n    1. 子项\n    2. ");
    expect(syntaxTreeAvailable(view.state)).toBe(false);

    expect(press(view, key, key === "Tab", key !== "Tab")).toBe(true);
    expect(adapter.getValue()).toBe("10. 第一项\n    1. 子项\n11. ");
  });

  it.each(["[", "Tab"])("%s 在回车后的未解析列表项中创建正确子编号", (key) => {
    const { adapter, view } = open("10. 第一项", "source");
    adapter.setSelection(adapter.getValue().length);
    expireSyntaxBudget(() => press(view, "Enter", false, false));
    expect(adapter.getValue()).toBe("10. 第一项\n11. ");
    expect(syntaxTreeAvailable(view.state)).toBe(false);

    expect(press(view, key, false, key !== "Tab")).toBe(true);
    expect(adapter.getValue()).toBe("10. 第一项\n    1. ");
  });

  it("解析仍未完成时不改列表空白，解析完成的普通段落保留正常退缩进", () => {
    const padding = Array.from({ length: 200 }, () => "前置笔记\n\n").join("");
    const list = "10. 第一项\n    1. 子项\n    2. ";
    const { adapter, view } = open(padding, "source");
    adapter.setSelection(padding.length);
    expireSyntaxBudget(() => adapter.insertText(list));
    expect(syntaxTreeAvailable(view.state)).toBe(false);
    expireSyntaxBudget(() => expect(press(view, "]")).toBe(true));
    expect(adapter.getValue()).toBe(padding + list);

    adapter.setValue("  普通正文");
    adapter.setSelection(0);
    expect(press(view, "]")).toBe(true);
    expect(adapter.getValue()).toBe("普通正文");
  });

  it("无序列表的 Tab 与 Shift+Tab 保持项目标记", () => {
    const { adapter, view } = open("- 第一项");
    adapter.setSelection(adapter.getValue().length);
    press(view, "Enter", false, false);
    expect(adapter.getValue()).toBe("- 第一项\n- ");
    expect(press(view, "Tab", false, false)).toBe(true);
    expect(adapter.getValue()).toMatch(/\n {2,}- $/);
    expect(press(view, "Tab", true, false)).toBe(true);
    expect(adapter.getValue()).toBe("- 第一项\n- ");
  });

  it("引用快捷键开关选中的多行", () => {
    const { adapter, view } = open("甲\n乙");
    adapter.setSelection(0, 3);
    expect(press(view, "Q", true)).toBe(true);
    expect(adapter.getValue()).toBe("> 甲\n> 乙");
    expect(press(view, "Q", true)).toBe(true);
    expect(adapter.getValue()).toBe("甲\n乙");
  });

  it("Ctrl+F 和 Ctrl+H 分别聚焦正文查找与替换输入框", () => {
    const { view } = open("甲乙甲");
    expect(press(view, "f")).toBe(true);
    expect(document.activeElement?.getAttribute("name")).toBe("search");
    expect(press(view, "h")).toBe(true);
    expect(document.activeElement?.getAttribute("name")).toBe("replace");
  });

  it.each(["inline", "source"] as const)("%s 模式查找实时计数，方向键和 Esc 可操作", (mode) => {
    const { adapter, view } = open("天气晴\n天气阴\n天气雨", mode);
    expect(press(view, "f")).toBe(true);
    const strip = view.dom.querySelector('[role="search"]')!;
    const search = strip.querySelector<HTMLInputElement>('[name="search"]')!;
    const replace = strip.querySelector<HTMLInputElement>('[name="replace"]')!;
    const status = strip.querySelector('[role="status"]')!;
    expect(replace.closest(".qn-find-row")?.hasAttribute("hidden")).toBe(true);

    fill(search, "天气");
    expect(status.textContent).toBe("1 / 3");
    expect(adapter.getSelection()).toEqual({ from: 0, to: 2 });
    expect(press(view, "Enter", false, false, search)).toBe(true);
    expect(status.textContent).toBe("2 / 3");
    expect(press(view, "F3", false, false, search)).toBe(true);
    expect(status.textContent).toBe("3 / 3");
    expect(press(view, "F3", false, false, search)).toBe(true);
    expect(status.textContent).toBe("1 / 3");
    expect(press(view, "F3", true, false, search)).toBe(true);
    expect(status.textContent).toBe("3 / 3");
    expect(press(view, "Enter", true, false, search)).toBe(true);
    expect(status.textContent).toBe("2 / 3");
    expect(press(view, "Escape", false, false, search)).toBe(true);
    expect(view.dom.querySelector('[role="search"]')).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("输入法候选选定前不查找，完成后更新匹配计数", () => {
    const { view } = open("甲乙 甲丙");
    press(view, "f");
    const search = view.dom.querySelector<HTMLInputElement>('[name="search"]')!;
    search.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    fill(search, "甲", true);
    expect(getSearchQuery(view.state).search).toBe("");
    expect(press(view, "Enter", false, false, search)).toBe(false);
    search.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(getSearchQuery(view.state).search).toBe("甲");
    expect(view.dom.querySelector('[role="status"]')?.textContent).toBe("1 / 2");

    fill(search, "不存在");
    expect(view.dom.querySelector('[role="status"]')?.textContent).toBe("无匹配");
  });

  it("查找选项和替换可按需展开，只读时隐藏替换", () => {
    const { adapter, view } = open("apple Apple pineapple", "source");
    press(view, "f");
    const strip = view.dom.querySelector('[role="search"]')!;
    const search = strip.querySelector<HTMLInputElement>('[name="search"]')!;
    const replacement = strip.querySelector<HTMLInputElement>('[name="replace"]')!;
    const status = strip.querySelector('[role="status"]')!;
    strip.querySelector<HTMLButtonElement>('[aria-label="查找选项"]')!.click();
    const [matchCase, wholeWord, regex] =
      strip.querySelectorAll<HTMLInputElement>('[type="checkbox"]');
    fill(search, "apple");
    expect(status.textContent).toBe("1 / 3");
    matchCase!.click();
    wholeWord!.click();
    expect(status.textContent).toBe("1 / 1");
    regex!.click();
    fill(search, "[");
    expect(status.textContent).toBe("正则表达式无效");
    expect(search.getAttribute("aria-invalid")).toBe("true");
    regex!.click();
    fill(search, "apple");
    expect(press(view, "h", false, true, search)).toBe(true);
    expect(document.activeElement).toBe(replacement);
    fill(replacement, "pear");
    strip.querySelector<HTMLButtonElement>('[aria-label="替换所有匹配"]')!.click();
    expect(adapter.getValue()).toBe("pear Apple pineapple");

    adapter.setReadOnly(true);
    expect(replacement.closest(".qn-find-row")?.hasAttribute("hidden")).toBe(true);
    expect(press(view, "h", false, true, search)).toBe(true);
    expect(document.activeElement).toBe(search);
  });

  it("从行内表格查找时提交单元格编辑并标亮匹配位置", async () => {
    const { adapter, view } = open("| 标题 | 内容 |\n| --- | --- |\n| 第一项 | 测试 |");
    const selector = '.cm-table-cell[data-row="1"][data-col="1"]';
    const cell = await vi.waitFor(() => {
      const element = view.dom.querySelector<HTMLTextAreaElement>(selector);
      expect(element).not.toBeNull();
      return element!;
    });
    cell.focus();
    cell.value = "刚输入的关键词";
    cell.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(press(view, "f", false, true, cell)).toBe(true);
    expect(adapter.getValue()).toContain("刚输入的关键词");
    const search = view.dom.querySelector<HTMLInputElement>('[name="search"]')!;
    fill(search, "关键词");
    expect(view.dom.querySelector('[role="status"]')?.textContent).toBe("1 / 1");
    await vi.waitFor(() =>
      expect(view.dom.querySelector(selector)?.classList.contains("qn-find-table-match")).toBe(
        true,
      ),
    );
    expect(document.activeElement).toBe(search);
  });

  it("查找可翻到长表格匹配行所在页并保留输入焦点", async () => {
    const rows = Array.from({ length: 101 }, (_, i) => {
      const row = i + 1;
      return `| ${row} | ${row === 1 || row === 101 ? "匹配" : "其他"} |`;
    });
    const { view } = open(
      ["## 长表格", "", "| 序号 | 内容 |", "| --- | --- |", ...rows].join("\n"),
    );
    const first = '.cm-table-cell[data-row="1"][data-col="1"]';
    const last = '.cm-table-cell[data-row="101"][data-col="1"]';
    await vi.waitFor(() => expect(view.dom.querySelector(first)).not.toBeNull());
    expect(view.dom.querySelector(last)).toBeNull();
    press(view, "f");
    const search = view.dom.querySelector<HTMLInputElement>('[name="search"]')!;
    fill(search, "匹配");
    expect(view.dom.querySelector('[role="status"]')?.textContent).toBe("1 / 2");
    press(view, "F3", false, false, search);

    expect(view.dom.querySelector('[role="status"]')?.textContent).toBe("2 / 2");
    await vi.waitFor(() =>
      expect(view.dom.querySelector(last)?.classList.contains("qn-find-table-match")).toBe(true),
    );
    expect(view.dom.querySelector(first)).toBeNull();
    expect(document.activeElement).toBe(search);

    press(view, "F3", true, false, search);
    await vi.waitFor(() =>
      expect(view.dom.querySelector(first)?.classList.contains("qn-find-table-match")).toBe(true),
    );
    expect(document.activeElement).toBe(search);
  });

  it("只读或输入法合成时不会应用格式", () => {
    const { adapter, view } = open("正在输入");
    adapter.setSelection(0, 4);
    adapter.setReadOnly(true);
    expect(press(view, "b")).toBe(false);
    expect(adapter.getValue()).toBe("正在输入");
    adapter.setReadOnly(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view.compositionStarted).toBe(true);
    expect(press(view, "b")).toBe(false);
    expect(adapter.getValue()).toBe("正在输入");
  });
});

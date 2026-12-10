// @vitest-environment jsdom
import { createApp, h, ref, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodeMirrorAdapter, type EditorAdapter } from "@/features/editor/editor-adapter";
import ParagraphStyleSelect from "@/features/editor/ParagraphStyleSelect.vue";

let editor: EditorAdapter;
const report = vi.fn();
function open(source: string, mode: "source" | "inline" = "inline") {
  const parent = document.body.appendChild(document.createElement("div"));
  editor = createCodeMirrorAdapter({ parent, initial: source, mode, onParagraphStyle: report });
  return editor;
}
afterEach(() => {
  editor?.destroy();
  report.mockClear();
  document.body.replaceChildren();
});

describe.each(["inline", "source"] as const)("段落样式菜单 %s", (mode) => {
  it("跟随光标，子列表改为标题后一个撤销能完整还原", () => {
    const text = "1. 父项\n   - 子项\n2. 下一个";
    open(text, mode);
    editor.setSelection(text.indexOf("子项") + 1);
    expect(report).toHaveBeenLastCalledWith({ id: "bullet", label: "无序列表 · 第 2 层" });
    expect(editor.setParagraphStyle("h2")).toBe(true);
    expect(report).toHaveBeenLastCalledWith({ id: "h2", label: "标题 2" });
    expect(editor.getValue()).toContain("   ## 子项");
    expect(editor.getValue()).toContain("2. 下一个");
    editor.undo();
    expect(editor.getValue()).toBe(text);
  });
  it("同一段在正文、标题和列表间转换，重复选择保持原样", () => {
    open("段落", mode);
    editor.setSelection(2);
    for (const [id, value] of [
      ["h6", "###### 段落"],
      ["ordered", "1. 段落"],
      ["bullet", "- 段落"],
      ["body", "段落"],
    ] as const) {
      expect(editor.setParagraphStyle(id)).toBe(true);
      expect(editor.getValue()).toBe(value);
      expect(editor.setParagraphStyle(id)).toBe(true);
      expect(editor.getValue()).toBe(value);
    }
  });
  it("空笔记也可直接选择分级标题，输入内容可保存", () => {
    open("", mode);
    expect(report.mock.lastCall?.[0]).toEqual({ id: "body", label: "正文" });
    expect(editor.setParagraphStyle("h1")).toBe(true);
    editor.insertText("新标题");
    expect(editor.getSourceValue()).toBe("# 新标题");
    expect(report.mock.lastCall?.[0]).toEqual({ id: "h1", label: "标题 1" });
  });
  it("以同一选区修改连续列表项，并一次撤销", () => {
    const text = "1. 起点\n2. 终点";
    open(text, mode);
    editor.setSelection(0, text.length);
    expect(editor.setParagraphStyle("h1")).toBe(true);
    expect(editor.getValue()).toBe("# 起点\n# 终点");
    editor.undo();
    expect(editor.getValue()).toBe(text);
  });
  it("代码、元数据、表格和只读正文保留原文", () => {
    const text =
      "---\nname: 标题\n---\n\n```md\n# 假标题\n```\n\n| 一 | 二 |\n|---|---|\n| 内容 | 内容 |\n\n普通";
    open(text, mode);
    for (const keyword of ["name", "# 假标题", "内容"]) {
      editor.setSelection(text.indexOf(keyword) + 1);
      expect(editor.setParagraphStyle("h2")).toBe(false);
      expect(report.mock.lastCall?.[0].id).toBe("protected");
    }
    editor.setSelection(text.length);
    editor.setReadOnly(true);
    expect(editor.setParagraphStyle("h1")).toBe(false);
    expect(editor.getValue()).toBe(text);
  });
});
it("用菜单把含中文加粗的段落设为标题，行内光标及选区始终显示标题正文", () => {
  const paragraph = "**样机首跑前：**77 条";
  open(paragraph);
  editor.setSelection(paragraph.indexOf("机"));
  expect(editor.setParagraphStyle("h1")).toBe(true);
  const source = "# " + paragraph;
  const visible = "样机首跑前：77 条";
  const line = () => document.querySelector(".cm-content .cm-line")!;
  expect(line().textContent).toBe(visible);
  expect(line().querySelector(".cm-md-strong")?.textContent).toBe("样机首跑前：");

  editor.setSelection(source.indexOf("首"), source.indexOf("77") + 2);
  expect(line().textContent).toBe(visible);
  editor.setRenderMode("source");
  expect(line().textContent).toBe(source);
  editor.setRenderMode("inline");
  expect(line().textContent).toBe(visible);

  editor.setSelection(source.indexOf("机") + 1);
  editor.insertText("A");
  expect(line().textContent).toBe("样机A首跑前：77 条");
  expect(editor.getSourceValue()).toBe("# **样机A首跑前：**77 条");
});
it.each([
  {
    kind: "ATX",
    source: "## \u3000C# **入门** 与 #标签\u3000 ###",
    visibleLines: ["\u3000C# 入门 与 #标签\u3000"],
  },
  {
    kind: "Setext",
    source: "C# **入门**\n第二行 #标签\n===",
    visibleLines: ["C# 入门", "第二行 #标签", ""],
  },
])("$kind 标题仅隐藏语法标记，保留正文空格和原义井号", ({ source, visibleLines }) => {
  open(source);
  for (const cursor of [0, source.indexOf("入门") + 1, source.indexOf("#标签"), source.length]) {
    editor.setSelection(cursor);
    const lines = [...document.querySelectorAll(".cm-content .cm-line")];
    expect(lines.map((line) => line.textContent)).toEqual(visibleLines);
    expect(editor.getSourceValue()).toBe(source);
  }
});
it.each([
  ["Delete", "# 前言：|**样机** 后文", "# 前言：**机** 后文"],
  ["Backspace", "# 前言：**样机**| 后文", "# 前言：**样** 后文"],
  ["Delete", "# 前言：**|样** 后文", "# 前言： 后文"],
  ["Backspace", "# 前言：**样|** 后文", "# 前言： 后文"],
  ["Backspace", "# **|样机** 后文", "**样机** 后文"],
])("行内标题按 %s 处理隐藏标记边界 %s", (key, marked, expected) => {
  const source = marked.replace("|", "");
  open(source);
  editor.setSelection(marked.indexOf("|"));
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  document.querySelector(".cm-content")!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(editor.getSourceValue()).toBe(expected);
  editor.undo();
  expect(editor.getSourceValue()).toBe(source);
});
it("原生样式菜单支持键盘选择，显示退出列表和标题快捷键", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const current = ref({ id: "ordered", label: "有序列表 · 第 2 层" });
  const picked = vi.fn();
  const app = createApp(() =>
    h(ParagraphStyleSelect, { current: current.value, onChoose: picked }),
  );
  app.mount(host);
  try {
    expect(host.textContent).toContain("有序列表 · 第 2 层");
    expect(host.querySelector('option[value="body"]')?.textContent).toContain("退出列表");
    expect(host.querySelector('option[value="h2"]')?.textContent).toContain("Ctrl+2");
    const field = host.querySelector("select")!;
    field.value = "h2";
    field.dispatchEvent(new Event("change"));
    expect(picked).toHaveBeenCalledWith("h2");
    current.value = { id: "protected", label: "代码块" };
    await nextTick();
    expect(field.disabled).toBe(true);
  } finally {
    app.unmount();
  }
});

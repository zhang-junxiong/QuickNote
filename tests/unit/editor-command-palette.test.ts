// @vitest-environment jsdom

import { createApp, h, nextTick, type App } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import EditorCommandPalette from "@/features/editor/EditorCommandPalette.vue";
import { parseEditorLineJump } from "@/features/editor/editor-line-jump";

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function open(lineCount?: number) {
  const close = vi.fn();
  const select = vi.fn();
  const previewLine = vi.fn();
  const selectLine = vi.fn();
  const items = [
    { id: "find", label: "查找正文", shortcut: "Ctrl+F" },
    { id: "table", label: "插入表格", shortcut: "Ctrl+T" },
    { id: "link", label: "插入链接", shortcut: "Ctrl+K" },
    { id: "copy-table-markdown", label: "复制整张表格为 Markdown" },
  ];
  app = createApp({
    render: () =>
      h(EditorCommandPalette, {
        items,
        lineCount,
        onClose: close,
        onSelect: select,
        onPreviewLine: previewLine,
        onSelectLine: selectLine,
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const input = dialog.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const options = () => [...dialog.querySelectorAll<HTMLElement>('[role="option"]')];
  return { dialog, input, options, close, select, previewLine, selectLine };
}

async function filter(input: HTMLInputElement, query: string) {
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function press(input: HTMLInputElement, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  input.dispatchEvent(event);
  return event.defaultPrevented;
}

it("焦点进入搜索框，方向键循环选择，回车执行高亮命令", async () => {
  const { dialog, input, options, select } = open();
  expect(document.activeElement).toBe(input);
  expect(dialog.querySelector('[role="listbox"]')?.id).toBe(input.getAttribute("aria-controls"));
  expect(input.getAttribute("aria-activedescendant")).toBe(options()[0]?.id);
  expect(press(input, "ArrowUp")).toBe(true);
  await nextTick();
  expect(input.getAttribute("aria-activedescendant")).toBe(options().at(-1)?.id);
  expect(options().at(-1)?.getAttribute("aria-selected")).toBe("true");
  expect(press(input, "Enter")).toBe(true);
  expect(select).toHaveBeenCalledExactlyOnceWith("copy-table-markdown");
});

it("支持中文、英文别名和全角快捷键，清空匹配时不执行命令", async () => {
  const { dialog, input, options, select } = open();
  await filter(input, "插入链接");
  expect(options().map((item) => item.textContent?.trim())).toEqual(["插入链接Ctrl+K"]);
  await filter(input, "SEARCH");
  expect(options()).toHaveLength(1);
  expect(options()[0]?.textContent).toContain("查找正文");
  await filter(input, "Ｃｔｒｌ ＋ Ｔ");
  expect(options()).toHaveLength(1);
  options()[0]!.click();
  expect(select).toHaveBeenCalledExactlyOnceWith("table");
  await filter(input, "没有的命令");
  expect(options()).toHaveLength(0);
  expect(input.getAttribute("aria-activedescendant")).toBeNull();
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("没有匹配");
  press(input, "Enter");
  expect(select).toHaveBeenCalledTimes(1);
});

it("IME 组字时 Enter 和 Escape 不执行或关闭，结束后 Escape 正常关闭", () => {
  const { input, close, select } = open();
  input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  expect(press(input, "Enter")).toBe(false);
  expect(press(input, "Escape")).toBe(false);
  expect(select).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("compositionend", { bubbles: true }));
  expect(press(input, "Escape", { isComposing: true })).toBe(false);
  expect(close).not.toHaveBeenCalled();
  expect(press(input, "Escape")).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it("行号语法接受行和列、空格与全角字符，区分不可用目标", () => {
  expect(parseEditorLineJump("查找", 20)).toBeNull();
  expect(parseEditorLineJump("：  ", 20)).toEqual({ kind: "empty" });
  expect(parseEditorLineJump(":12", 20)).toEqual({ kind: "valid", target: { line: 12 } });
  for (const text of [":12:5", ":12,5", "  ： １２ ， ５ "]) {
    expect(parseEditorLineJump(text, 20)).toEqual({
      kind: "valid",
      target: { line: 12, column: 5 },
    });
  }
  expect(parseEditorLineJump(":0", 20)).toEqual({ kind: "invalid", reason: "line-zero" });
  expect(parseEditorLineJump(":1:0", 20)).toEqual({ kind: "invalid", reason: "column-zero" });
  expect(parseEditorLineJump(":12.5", 20)).toEqual({ kind: "invalid", reason: "syntax" });
  expect(parseEditorLineJump(":2:9007199254740992", 20)).toEqual({
    kind: "invalid",
    reason: "overflow",
  });
  expect(parseEditorLineJump(":21", 20)).toEqual({ kind: "invalid", reason: "line-limit" });
});

it("跳转到行命令留在面板内，行号可用回车或点击执行", async () => {
  const { dialog, input, options, select, previewLine, selectLine } = open(20);
  await filter(input, "goto line");
  expect(options()[0]?.textContent).toContain("跳转到行");
  options()[0]!.click();
  await nextTick();
  expect(select).not.toHaveBeenCalled();
  expect(input.value).toBe(":");
  expect(document.activeElement).toBe(input);
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("输入行号");
  expect(previewLine).not.toHaveBeenCalled();

  await filter(input, "：１２：５");
  expect(previewLine).toHaveBeenCalledExactlyOnceWith({ line: 12, column: 5 });
  expect(press(input, "Enter")).toBe(true);
  expect(selectLine).toHaveBeenCalledExactlyOnceWith({ line: 12, column: 5 });

  await filter(input, ":17");
  const action = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("跳到第 17 行"),
  );
  expect(action).toBeDefined();
  action!.click();
  expect(selectLine).toHaveBeenLastCalledWith({ line: 17 });
});

it("越界和无效输入清除预览，回到命令搜索时恢复正常选择", async () => {
  const { dialog, input, select, previewLine, selectLine } = open(20);
  await filter(input, ":12");
  expect(previewLine).toHaveBeenLastCalledWith({ line: 12 });
  await filter(input, ":12:0");
  expect(previewLine).toHaveBeenLastCalledWith(null);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("列号从 1 开始");
  await filter(input, ":21");
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("只有 20 行");
  expect(previewLine).toHaveBeenCalledTimes(2);
  press(input, "Enter");
  expect(selectLine).not.toHaveBeenCalled();
  await filter(input, ":2");
  expect(previewLine).toHaveBeenLastCalledWith({ line: 2 });
  await filter(input, "find");
  expect(previewLine).toHaveBeenLastCalledWith(null);
  press(input, "Enter");
  expect(select).toHaveBeenCalledExactlyOnceWith("find");
});

it("输入法交付行号前不会预览或跳转", async () => {
  const { input, previewLine, selectLine } = open(20);
  input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  await filter(input, "：１２，５");
  expect(press(input, "Enter")).toBe(false);
  expect(previewLine).not.toHaveBeenCalled();
  expect(selectLine).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("compositionend", { bubbles: true }));
  await nextTick();
  expect(previewLine).toHaveBeenCalledExactlyOnceWith({ line: 12, column: 5 });
  press(input, "Enter");
  expect(selectLine).toHaveBeenCalledExactlyOnceWith({ line: 12, column: 5 });
});

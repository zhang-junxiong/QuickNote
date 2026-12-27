// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import QuickOpenDialog from "@/features/notes/QuickOpenDialog.vue";
import type { QuickOpenHeading } from "@/features/notes/document-outline";
import { rankQuickOpenHeadings } from "@/features/notes/quick-open";
import type { NoteSummary } from "@/types/api";

const headings: QuickOpenHeading[] = [
  { label: "检查事项", context: "台式机 › 第 1 处", position: 20, level: 2 },
  { label: "检查事项", context: "笔记本 › 第 2 处", position: 80, level: 2 },
  { label: "API 回归", position: 125, level: 1 },
];
const note: NoteSummary = {
  relativePath: "资料/@手册.md",
  title: "手册",
  modifiedAt: null,
  size: 2,
  pinned: false,
  lastOpenedAt: null,
};
let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

async function open(headings?: readonly QuickOpenHeading[], headingsOnly = false, notes = [note]) {
  const shown = ref(true);
  const select = vi.fn();
  const selectHeading = vi.fn();
  const close = vi.fn();
  app = createApp({
    render: () =>
      h(QuickOpenDialog, {
        open: shown.value,
        headings,
        notes: headingsOnly ? undefined : notes,
        busy: false,
        onSelect: select,
        onSelectHeading: selectHeading,
        onClose: close,
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const input = () => dialog().querySelector<HTMLInputElement>('[role="combobox"]')!;
  const results = () => [...dialog().querySelectorAll<HTMLElement>('[role="option"]')];
  const button = (label: string) =>
    [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === label,
    )!;
  return { shown, dialog, input, results, button, select, selectHeading, close };
}

async function search(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function press(input: HTMLInputElement, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  input.dispatchEvent(event);
  return event.defaultPrevented;
}

it("按标题和上级路径模糊搜索，并保留重名标题的文档顺序", () => {
  expect(rankQuickOpenHeadings([headings[1]!, headings[0]!], "检查")).toEqual(headings.slice(0, 2));
  expect(rankQuickOpenHeadings(headings, "笔本 检项")).toEqual([headings[1]]);
  expect(rankQuickOpenHeadings(headings, "ＡＰＩ")).toEqual([headings[2]]);
  expect(rankQuickOpenHeadings(headings, "不存在")).toEqual([]);
});

it("最近打开分组不会占用结果索引，筛选后只显示匹配笔记", async () => {
  const recent = { ...note, relativePath: "会议/本周.md", lastOpenedAt: "2026-12-10T08:00:00Z" };
  const ui = await open(headings, false, [note, recent]);
  const groups = () =>
    [...ui.dialog().querySelectorAll(".result-group")].map((el) => el.textContent);
  expect(groups()).toEqual(["最近打开", "其他笔记"]);
  expect(ui.results()).toHaveLength(2);
  expect(ui.results()[0]?.textContent).toContain("本周.md");
  press(ui.input(), "ArrowDown");
  await nextTick();
  expect(ui.input().getAttribute("aria-activedescendant")).toBe(ui.results()[1]?.id);
  press(ui.input(), "Enter");
  expect(ui.select).toHaveBeenCalledExactlyOnceWith(note.relativePath);
  await search(ui.input(), "本周");
  expect(groups()).toEqual([]);
  expect(ui.results()[0]?.getAttribute("aria-selected")).toBe("true");
});

it("默认搜索笔记，@ 和 ＠ 临时搜索标题，删除前缀后回到显式范围", async () => {
  const ui = await open(headings);
  expect(document.activeElement).toBe(ui.input());
  expect(ui.button("笔记").getAttribute("aria-pressed")).toBe("true");
  expect(ui.results()[0]?.textContent).toContain("@手册.md");
  await search(ui.input(), "＠检查");
  expect(ui.button("当前文档标题").getAttribute("aria-pressed")).toBe("true");
  expect(ui.results().map((item) => item.textContent)).toEqual([
    "检查事项台式机 › 第 1 处",
    "检查事项笔记本 › 第 2 处",
  ]);
  await search(ui.input(), "手册");
  expect(ui.button("笔记").getAttribute("aria-pressed")).toBe("true");
  expect(ui.results()).toHaveLength(1);
  press(ui.input(), "Enter");
  expect(ui.select).toHaveBeenCalledExactlyOnceWith(note.relativePath);
  expect(ui.selectHeading).not.toHaveBeenCalled();

  await search(ui.input(), "");
  ui.button("当前文档标题").click();
  await search(ui.input(), "@检查");
  await search(ui.input(), "检查");
  expect(ui.button("当前文档标题").getAttribute("aria-pressed")).toBe("true");
  press(ui.input(), "ArrowDown");
  await nextTick();
  expect(ui.input().getAttribute("aria-activedescendant")).toBe(ui.results()[1]?.id);
  press(ui.input(), "Enter");
  expect(ui.selectHeading).toHaveBeenCalledExactlyOnceWith(headings[1]);

  ui.shown.value = false;
  await nextTick();
  ui.shown.value = true;
  await nextTick();
  expect(ui.button("笔记").getAttribute("aria-pressed")).toBe("true");
  expect(ui.input().value).toBe("");
});

it("可用但空的标题范围给出提示，缺少标题范围时保留 @ 文件名搜索", async () => {
  const ui = await open([]);
  ui.button("当前文档标题").click();
  await nextTick();
  expect(ui.results()).toHaveLength(0);
  expect(ui.dialog().querySelector('[role="status"]')?.textContent).toContain("当前文档没有标题");
  app?.unmount();
  const legacy = await open();
  expect(legacy.dialog().querySelector('[aria-label="搜索范围"]')).toBeNull();
  await search(legacy.input(), "@手册");
  legacy.results()[0]!.click();
  expect(legacy.select).toHaveBeenCalledExactlyOnceWith(note.relativePath);
});

it("标题模式可以用鼠标选择，IME 组字期间不执行或关闭", async () => {
  const ui = await open(headings);
  await search(ui.input(), "@笔本 检项");
  ui.input().dispatchEvent(new Event("compositionstart", { bubbles: true }));
  expect(press(ui.input(), "Enter")).toBe(false);
  expect(press(ui.input(), "Escape")).toBe(false);
  expect(ui.selectHeading).not.toHaveBeenCalled();
  expect(ui.close).not.toHaveBeenCalled();
  ui.input().dispatchEvent(new Event("compositionend", { bubbles: true }));
  ui.results()[0]!.click();
  expect(ui.selectHeading).toHaveBeenCalledExactlyOnceWith(headings[1]);
  expect(press(ui.input(), "Escape", { isComposing: true })).toBe(false);
  expect(press(ui.input(), "Escape")).toBe(true);
  expect(ui.close).toHaveBeenCalledOnce();
});

it("独立文档直接搜索本篇标题，重名结果保留上级和顺序", async () => {
  const ui = await open(headings, true);
  expect(ui.dialog().getAttribute("aria-label")).toBe("快速打开标题");
  expect(ui.dialog().querySelector('[aria-label="搜索范围"]')).toBeNull();
  expect(document.activeElement).toBe(ui.input());
  await search(ui.input(), "检查");
  expect(ui.results().map((item) => item.textContent)).toEqual([
    "检查事项台式机 › 第 1 处",
    "检查事项笔记本 › 第 2 处",
  ]);
  press(ui.input(), "ArrowDown");
  press(ui.input(), "Enter");
  expect(ui.selectHeading).toHaveBeenCalledExactlyOnceWith(headings[1]);
  expect(ui.select).not.toHaveBeenCalled();

  await search(ui.input(), "@笔记本");
  expect(ui.results()).toHaveLength(1);
  await search(ui.input(), "手册");
  expect(ui.results()).toHaveLength(0);
  expect(ui.dialog().querySelector('[role="status"]')?.textContent).toBe("没有匹配的标题。");

  ui.input().dispatchEvent(new Event("compositionstart", { bubbles: true }));
  press(ui.input(), "p", { ctrlKey: true });
  expect(ui.close).not.toHaveBeenCalled();
  ui.input().dispatchEvent(new Event("compositionend", { bubbles: true }));
  expect(press(ui.input(), "p", { ctrlKey: true })).toBe(true);
  expect(ui.close).toHaveBeenCalledOnce();
});

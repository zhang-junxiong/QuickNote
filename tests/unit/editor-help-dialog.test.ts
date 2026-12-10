// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import EditorHelpDialog from "@/features/editor/EditorHelpDialog.vue";
import { editorHelpTopics, type EditorHelpTopic } from "@/features/editor/editor-help-topics";
import type { EditorFormatShortcuts } from "@/features/editor/format-shortcuts";

let app: App | undefined;

const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterAll(() => {
  if (originalShowModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShowModal);
  } else {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  }
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function open(initialTopic?: EditorHelpTopic) {
  const close = vi.fn();
  const formatShortcuts = ref<EditorFormatShortcuts>({});
  app = createApp({
    render: () =>
      h(EditorHelpDialog, { initialTopic, formatShortcuts: formatShortcuts.value, onClose: close }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));

  const dialog = document.querySelector<HTMLDialogElement>(".editor-help[open]")!;
  const input = dialog.querySelector<HTMLInputElement>('input[aria-label="搜索使用说明"]')!;
  const categories = dialog.querySelector<HTMLElement>('[aria-label="帮助分类"]')!;

  return { dialog, input, categories, close, formatShortcuts };
}

function visibleArticles(dialog: HTMLDialogElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>("[data-help-topic]")).filter(
    (article) => !article.closest('[hidden], [style*="display: none"]'),
  );
}

function visibleTopics(dialog: HTMLDialogElement) {
  return visibleArticles(dialog).map((article) => article.dataset.helpTopic);
}

async function search(input: HTMLInputElement, query: string) {
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

it.each(editorHelpTopics)("opens $title and focuses search", ({ id, title }) => {
  const { dialog, input, categories } = open(id);
  expect(visibleTopics(dialog)).toEqual([id]);
  expect(categories.querySelector('button[aria-pressed="true"]')?.textContent).toBe(title);
  expect(categories.querySelectorAll("button")).toHaveLength(editorHelpTopics.length);
  expect(document.activeElement).toBe(input);
});

it("defaults to editing and finds shortcuts and content from other categories", async () => {
  const { dialog, input } = open();
  expect(visibleTopics(dialog)).toEqual(["editing"]);

  await search(input, "Ｃｔｒｌ ＋ Ｔ");
  expect(visibleTopics(dialog)).toContain("table");
  expect(dialog.querySelector("[role=status]")?.textContent).toContain("相关分类");

  await search(input, "#标题");
  expect(visibleTopics(dialog)).toEqual(["links"]);

  await search(input, "复制多格");
  expect(visibleTopics(dialog)).toEqual(["table"]);

  await search(input, "拖动左侧把手");
  expect(visibleTopics(dialog)).toEqual(["editing"]);
  expect(visibleArticles(dialog)[0]?.textContent).toContain("插入线");

  await search(input, "Ctrl+Shift+E 上次成功导出");
  expect(visibleTopics(dialog)).toEqual(["export"]);

  await search(input, "");
  expect(visibleTopics(dialog)).toEqual(["editing"]);
  expect(dialog.querySelector("[role=status]")).toBeNull();
});

it.each(["创建表格", "复制表格", "表格查找"])(
  "输入常用操作名称“%s”能找到表格说明",
  async (query) => {
    const { dialog, input } = open();
    await search(input, query);
    expect(visibleTopics(dialog)).toContain("table");
  },
);

it.each(["editing", "links", "table"] as const)(
  "长分类 %s 可以通过分组标题展开和折叠，初始只展开第一组",
  (id) => {
    const { dialog } = open(id);
    const groups = Array.from(visibleArticles(dialog)[0]!.querySelectorAll("details"));
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.filter((group) => group.open)).toEqual([groups[0]]);
    for (const group of groups) {
      expect(group.querySelector("summary")?.textContent?.trim()).toBeTruthy();
    }
    const second = groups[1]!;
    second.querySelector("summary")!.click();
    expect(second.open).toBe(true);
    second.querySelector("summary")!.click();
    expect(second.open).toBe(false);
  },
);

it("搜索只显示匹配段落，点击后进入所属分类并展开对应分组", async () => {
  const { dialog, input, categories } = open("tabs");
  const keyword = "清空矩形选区";
  await search(input, keyword);
  expect(visibleTopics(dialog)).toEqual(["table"]);
  const results = visibleArticles(dialog)[0]!;
  expect(results.textContent).not.toContain("从 Excel 或网页复制矩形数据");
  const matches = results.querySelectorAll<HTMLButtonElement>("button.editor-help-result");
  expect(matches).toHaveLength(1);
  expect(matches[0]!.textContent).toContain(keyword);

  matches[0]!.click();
  await nextTick();
  expect(input.value).toBe("");
  expect(categories.querySelector('button[aria-pressed="true"]')?.textContent).toBe("表格");
  expect(visibleTopics(dialog)).toEqual(["table"]);
  const paragraph = Array.from(visibleArticles(dialog)[0]!.querySelectorAll("p")).find((entry) =>
    entry.textContent?.includes(keyword),
  );
  expect(paragraph?.closest("details")?.open).toBe(true);
});

it("清空搜索返回原先选中的分类", async () => {
  const { dialog, input, categories } = open("tabs");
  await search(input, "清空矩形选区");
  expect(visibleTopics(dialog)).toEqual(["table"]);
  await search(input, "");
  expect(visibleTopics(dialog)).toEqual(["tabs"]);
  expect(categories.querySelector('button[aria-pressed="true"]')?.textContent).toBe("标签和副本");
});

it("搜索结果随自定义快捷键变化，旧键位不会命中已改键的段落", async () => {
  const { dialog, input, formatShortcuts } = open();
  const shortcut = "Ctrl+Alt+Y";
  await search(input, shortcut);
  expect(visibleTopics(dialog)).toEqual([]);
  formatShortcuts.value = { table: shortcut };
  await nextTick();
  expect(visibleTopics(dialog)).toContain("table");
  expect(
    visibleArticles(dialog).find((article) => article.dataset.helpTopic === "table")?.textContent,
  ).toContain("创建表格");
  formatShortcuts.value = {};
  await nextTick();
  expect(visibleTopics(dialog)).toEqual([]);
});

it("shows an empty state and clears search when selecting another category", async () => {
  const { dialog, input, categories } = open("table");
  await search(input, "找不到的测试内容");
  expect(visibleTopics(dialog)).toEqual([]);
  expect(dialog.querySelector("[role=status]")?.textContent).toContain("没有找到相关操作");

  const writing = Array.from(categories.querySelectorAll("button")).find(
    (button) => button.textContent === "写作视图",
  )!;
  writing.click();
  await nextTick();

  expect(input.value).toBe("");
  expect(writing.getAttribute("aria-pressed")).toBe("true");
  expect(visibleTopics(dialog)).toEqual(["writing"]);
});

it("closes on Escape while searching, leaving IME composition alone", () => {
  const { input, close } = open();
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
  );
  expect(close).not.toHaveBeenCalled();

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  input.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

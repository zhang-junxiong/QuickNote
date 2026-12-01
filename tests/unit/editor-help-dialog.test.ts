// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import EditorHelpDialog from "@/features/editor/EditorHelpDialog.vue";
import { editorHelpTopics, type EditorHelpTopic } from "@/features/editor/editor-help-topics";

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
  app = createApp({ render: () => h(EditorHelpDialog, { initialTopic, onClose: close }) });
  app.mount(document.body.appendChild(document.createElement("div")));

  const dialog = document.querySelector<HTMLDialogElement>(".editor-help[open]")!;
  const input = dialog.querySelector<HTMLInputElement>('input[aria-label="搜索使用说明"]')!;
  const categories = dialog.querySelector<HTMLElement>('[aria-label="帮助分类"]')!;

  return { dialog, input, categories, close };
}

function visibleTopics(dialog: HTMLDialogElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>("[data-help-topic]"))
    .filter((article) => article.style.display !== "none")
    .map((article) => article.dataset.helpTopic);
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
  expect(dialog.querySelector('[data-help-topic="editing"]')?.textContent).toContain("插入线");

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

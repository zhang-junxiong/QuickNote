// @vitest-environment jsdom

import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { undo } from "@codemirror/commands";
import { currentCompletions } from "@codemirror/autocomplete";
import { createPinia } from "pinia";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, shallowRef, type App } from "vue";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import type { LinkPickerCatalog } from "@/features/editor/link-picker-target";
import { withClipboardOrigin } from "@/features/editor/markdown/clipboard-origin";
import { scanFootnotes } from "@/features/editor/markdown/footnote-syntax";
import { PRINT_PAGE_BREAK } from "@/features/editor/markdown/page-break-syntax";
import { markdownToClipboardHtml } from "@/features/editor/markdown/rich-clipboard";
import {
  readTableStructureClipboard,
  tableClipboardPayload,
} from "@/features/editor/markdown/table-clipboard";
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";

let app: App | undefined;
const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const originalBoundingRect = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getBoundingClientRect",
);
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");

beforeAll(() => {
  if (!originalClientRects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  if (!originalBoundingRect)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
  if (!originalShowModal)
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
  if (!originalClose)
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    });
});

afterAll(() => {
  if (!originalClientRects) Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (!originalBoundingRect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  if (!originalShowModal) Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (!originalClose) Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

afterEach(() => {
  document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")?.close();
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

function open(
  source: string,
  readonly = false,
  enableLinkPicker = false,
  renderMode: "inline" | "source" = "inline",
  pasteImage?: () => Promise<string | null>,
  workspaceId?: string,
  trackNavigation = false,
) {
  const model = ref(source);
  const readOnly = ref(readonly);
  const mode = ref(renderMode);
  const linkPicker = shallowRef<LinkPickerCatalog>();
  const openLink = vi.fn();
  const anchorNavigated = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const wrapper = defineComponent({
    setup: () => () =>
      h(MarkdownEditor, {
        modelValue: model.value,
        readOnly: readOnly.value,
        mode: mode.value,
        pasteImage,
        enableLinkPicker,
        linkPicker: linkPicker.value,
        notePath: enableLinkPicker || workspaceId ? "Inbox/current.md" : undefined,
        workspaceId,
        trackNavigation,
        onOpenLink: openLink,
        onAnchorNavigated: anchorNavigated,
        "onUpdate:modelValue": (value: string) => (model.value = value),
      }),
  });
  const pinia = createPinia();
  app = createApp(wrapper).use(pinia);
  app.mount(host);
  const root = host.querySelector<HTMLElement>(".cm-editor")!;
  const view = EditorView.findFromDOM(root)!;
  view.focus();
  return {
    view,
    model,
    mode,
    readOnly,
    linkPicker,
    openLink,
    anchorNavigated,
    appSettings: useAppStore(pinia),
    toast: useToastStore(pinia),
  };
}

function press(
  element: HTMLElement,
  key: string,
  shiftKey = false,
  ctrlKey = false,
  altKey = false,
) {
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey,
    ctrlKey,
    altKey,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

it("更改格式快捷键立即作用于行内和源码，菜单显示新键，恢复默认后旧键可用", async () => {
  const { view, model, mode, appSettings } = open("正文");
  appSettings.editorFormatShortcuts = { bold: "Ctrl+Alt+B" };
  await nextTick();
  view.dispatch({ selection: { anchor: 0, head: 2 } });
  expect(press(view.contentDOM, "b", false, true)).toBe(true);
  expect(model.value).toBe("正文");
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  expect(item("加粗").textContent).toContain("Ctrl+Alt+B");
  press(item("加粗"), "ArrowLeft");
  await nextTick();
  press(item("文字格式"), "Escape");
  await nextTick();
  expect(press(view.contentDOM, "b", false, true, true)).toBe(true);
  expect(model.value).toBe("**正文**");
  expect(undo(view)).toBe(true);

  mode.value = "source";
  await nextTick();
  view.dispatch({ selection: { anchor: 0, head: 2 } });
  expect(press(view.contentDOM, "b", false, true, true)).toBe(true);
  expect(model.value).toBe("**正文**");
  expect(undo(view)).toBe(true);

  appSettings.editorFormatShortcuts = {};
  await nextTick();
  expect(press(view.contentDOM, "b", false, true)).toBe(true);
  expect(model.value).toBe("**正文**");
});

it("同一自定义快捷键适用于单元格格式和表格尺寸，原按键不会触发旧动作", async () => {
  const source = "# 表格\n\n| 标题 | 值 |\n| --- | --- |\n| 正文 | 保留 |\n";
  const { view, model, appSettings } = open(source);
  appSettings.editorFormatShortcuts = { italic: "Ctrl+Alt+I", table: "Ctrl+Alt+T" };
  await nextTick();
  const cell = () => view.dom.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]')!;
  await vi.waitFor(() => expect(cell()).not.toBeNull());
  cell().focus();
  cell().select();
  expect(press(cell(), "i", false, true)).toBe(true);
  expect(model.value).toBe(source);
  expect(press(cell(), "i", false, true, true)).toBe(true);
  await vi.waitFor(() => expect(model.value).toContain("*正文*"));

  cell().focus();
  expect(press(cell(), "F1")).toBe(true);
  const help = await vi.waitFor(() => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog.editor-help[open]");
    expect(dialog).not.toBeNull();
    return dialog!;
  });
  const tableTopic = help.querySelector<HTMLElement>('[data-help-topic="table"]')!;
  const keys = [...tableTopic.querySelectorAll("kbd")].map((element) => element.textContent);
  expect(keys).toContain("Ctrl+Alt+T");
  expect(keys).not.toContain("Ctrl+T");
  const search = help.querySelector<HTMLInputElement>('input[type="search"]')!;
  const tableResult = () => help.querySelector('[data-help-topic="table"] .editor-help-result');
  search.value = "Ctrl+Alt+T";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  expect(tableResult()?.textContent).toContain("Ctrl+Alt+T");
  const shortcuts = appSettings.editorFormatShortcuts;
  appSettings.editorFormatShortcuts = {};
  await nextTick();
  expect(tableResult()).toBeNull();
  appSettings.editorFormatShortcuts = shortcuts;
  await nextTick();
  expect(tableResult()?.textContent).toContain("Ctrl+Alt+T");
  press(search, "Escape");
  await nextTick();

  cell().focus();
  expect(press(cell(), "t", false, true)).toBe(true);
  expect(document.querySelector(".qn-table-insert[open]")).toBeNull();
  expect(press(cell(), "t", false, true, true)).toBe(true);
  await vi.waitFor(() => expect(document.querySelector(".qn-table-insert[open]")).not.toBeNull());
});

it("主编辑器在标签切换的锁定期间挂载，解锁后仍打开链接选择器", async () => {
  const source = "# 章节\n\n原文";
  const { view, model, readOnly, linkPicker, appSettings } = open(source, true, true);
  press(view.contentDOM, "k", false, true);
  expect(document.querySelector(".link-picker")).toBeNull();
  expect(model.value).toBe(source);

  const readMarkdown = vi.fn(async () => "");
  linkPicker.value = { notes: [], readMarkdown };
  appSettings.editorFormatShortcuts = { link: "Ctrl+Alt+K" };
  readOnly.value = false;
  await nextTick();
  view.dispatch({ selection: { anchor: source.length - 2, head: source.length } });
  expect(press(view.contentDOM, "k", false, true)).toBe(true);
  expect(document.querySelector(".link-picker")).toBeNull();
  expect(press(view.contentDOM, "k", false, true, true)).toBe(true);
  await vi.waitFor(() => {
    const dialog = document.querySelector('dialog[open][aria-label="插入链接"]');
    expect(dialog?.querySelector("select")).not.toBeNull();
    expect(dialog?.querySelector("select")?.textContent).toContain("章节");
  });
  expect(readMarkdown).not.toHaveBeenCalled();
  expect(model.value).toBe(source);
});

function context(element: HTMLElement) {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

function item(label: string) {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const button = buttons.find((element) => element.firstElementChild?.textContent === label);
  if (!button) throw new Error("Missing menu command: " + label);
  return button;
}

async function openGroup(label: string) {
  await nextTick();
  const trigger = item(label);
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  trigger.click();
  await nextTick();
  const panel = document.getElementById(trigger.getAttribute("aria-controls")!);
  expect(panel?.getAttribute("aria-label")).toBe(label);
  return panel!;
}

it("正文链接从右键编辑时，取消保留反向选区，改地址可一次撤销", async () => {
  const source = "# 原章\r\n\r\n左 [检查章节](#原章) 右  \r\n\r\n## 新章\r\n";
  const { view, model, linkPicker } = open(source, false, true);
  linkPicker.value = { notes: [] };
  await nextTick();
  const start = view.state.doc.toString().indexOf("查章节");
  const original = EditorSelection.single(start + 3, start);
  view.dispatch({ selection: original });
  async function editLink() {
    expect(press(view.contentDOM, "F10", true)).toBe(true);
    await nextTick();
    await openGroup("链接操作");
    item("编辑链接").click();
    return vi.waitFor(() => {
      const dialog = document.querySelector<HTMLDialogElement>(
        'dialog[open][aria-label="编辑链接"]',
      );
      expect(dialog).not.toBeNull();
      return dialog!;
    });
  }
  const canceled = await editLink();
  canceled.dispatchEvent(new Event("cancel", { cancelable: true }));
  await nextTick();
  expect(view.state.selection.eq(original)).toBe(true);
  expect(model.value).toBe(source);

  const dialog = await editLink();
  const chapters = dialog.querySelector("select")!;
  await vi.waitFor(() => expect(chapters.options.length).toBe(3));
  chapters.value = "#" + encodeURIComponent("新章");
  chapters.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await nextTick();
  expect(model.value).toBe(source.replace("](#原章)", `](#${encodeURIComponent("新章")})`));
  expect(view.state.selection.main.anchor).toBeGreaterThan(view.state.selection.main.head);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

async function paletteInput() {
  return vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索编辑命令"]');
    expect(input).not.toBeNull();
    return input!;
  });
}

function filterCommands(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

async function chooseCallout(title: string, kind: string) {
  const dialog = await vi.waitFor(() => {
    const current = document.querySelector<HTMLDialogElement>(".callout-kind-dialog[open]");
    expect(current?.querySelector("h2")?.textContent).toBe(title);
    return current!;
  });
  const select = dialog.querySelector("select")!;
  expect([...select.options].map((option) => option.value)).toEqual([
    "note",
    "tip",
    "important",
    "warning",
    "caution",
  ]);
  const previouslySelected = select.value;
  select.value = kind;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await nextTick();
  return previouslySelected;
}

it("右键切换提示块只改变类型标记，反向选区、CRLF 和正文原样保留", async () => {
  const source = "> [!note]\r\n> 这是**正文**。\r\n\r\n后面";
  const { view, model } = open(source);
  const body = view.state.doc.toString().indexOf("正文");
  view.dispatch({ selection: EditorSelection.single(body + 2, body) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("插入");
  item("更改提示块类型…").click();
  expect(await chooseCallout("更改提示块类型", "warning")).toBe("note");
  expect(model.value).toBe(source.replace("[!note]", "[!WARNING]"));
  const { anchor, head } = view.state.selection.main;
  expect(anchor).toBeGreaterThan(head);
  expect(view.state.sliceDoc(head, anchor)).toBe("正文");
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("命令面板可将现有引用转换成所选提示块", async () => {
  const quote = "> 正文**保留**\n> 下一行";
  const { view, model } = open(quote);
  view.dispatch({ selection: EditorSelection.single(quote.indexOf("保留")) });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "转换为提示块");
  await nextTick();
  press(input, "Enter");
  await chooseCallout("转换为提示块", "tip");
  expect(model.value).toBe(`> [!TIP]\n>\n${quote}`);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(quote);
});

it("提示块对话框打开后旧内容被替换，会关掉且不能误改新内容", async () => {
  const { view, model, readOnly } = open("> [!NOTE]\n> 正文");
  view.dispatch({ selection: EditorSelection.single(13) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("插入");
  item("更改提示块类型…").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".callout-kind-dialog[open]")).not.toBeNull(),
  );
  const confirm = document.querySelector<HTMLButtonElement>(
    ".callout-kind-dialog button[type=submit]",
  )!;
  const replacement = "> [!TIP]\n> 新内容";
  model.value = replacement;
  await nextTick();
  expect(document.querySelector(".callout-kind-dialog")).toBeNull();
  confirm.click();
  expect(model.value).toBe(replacement);
  readOnly.value = true;
  await nextTick();
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("插入");
  expect(() => item("更改提示块类型…")).toThrow("Missing menu command");
});

it.each(["inline", "source"] as const)("%s 从引用跳到第一条定义并记录原选区", async (mode) => {
  const source =
    "看 [会议][手册]，以及[手册][]。\n\n[手册]: <../common/guide%20a.md#目标> '原题'\n[手册]: #后续";
  const { view, model, openLink, anchorNavigated } = open(
    source,
    false,
    true,
    mode,
    undefined,
    undefined,
    true,
  );
  const linkText = source.indexOf("会议");
  const origin = EditorSelection.single(linkText + 2, linkText);
  view.dispatch({ selection: origin });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("链接操作");
  item("跳到链接定义").click();
  const destination = "../common/guide%20a.md#目标";
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    destination,
  );
  expect(anchorNavigated).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ selection: origin }),
    expect.anything(),
  );
  expect(openLink).not.toHaveBeenCalled();
  expect(model.value).toBe(source);
  expect(undo(view)).toBe(false);
});

it("正文命令面板只在引用式链接提供跳到定义", async () => {
  const source = "[引用][id] [直链](#目标) [未定义][missing]\n\n[id]: #目标";
  const { view } = open(source);
  view.dispatch({ selection: { anchor: 2 } });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "reference definition");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain(
    "跳到链接定义",
  );
  press(input, "Enter");
  expect(view.state.selection.main.from).toBe(source.lastIndexOf("#目标"));
  for (const word of ["直链", "未定义"]) {
    view.dispatch({ selection: { anchor: source.indexOf(word) + 1 } });
    expect(press(view.contentDOM, "F10", true)).toBe(true);
    await nextTick();
    if (word === "直链") await openGroup("链接操作");
    expect(() => item("跳到链接定义")).toThrow("Missing menu command");
    press(item("使用说明"), "Escape");
    await nextTick();
  }
});

it("表格的引用和同地址直链用各自的菜单，跳转保留链接阅读位置", async () => {
  const source =
    "# 标题\n\n| 名称 | 状态 |\n| --- | --- |\n| [引用][id] [直链](#目标) | 完成 |\n\n[id]: #目标\n";
  const { view, model, anchorNavigated } = open(
    source,
    false,
    true,
    "inline",
    undefined,
    undefined,
    true,
  );
  const anchors = await vi.waitFor(() => {
    const links = [
      ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-cell-preview [data-href]"),
    ];
    expect(links).toHaveLength(2);
    return links;
  });
  expect(anchors.map((link) => link.dataset.referenceKey)).toEqual(["ID", undefined]);
  for (const link of [...anchors].reverse()) {
    link.focus();
    expect(press(link, "F10", true)).toBe(true);
    await nextTick();
    await openGroup("链接操作");
    if (link.dataset.referenceKey) item("跳到链接定义").click();
    else {
      expect(() => item("跳到链接定义")).toThrow("Missing menu command");
      press(item("使用说明"), "Escape");
    }
    await nextTick();
  }
  expect(view.state.selection.main.from).toBe(source.lastIndexOf("#目标"));
  expect(anchorNavigated.mock.calls[0]?.[0].tableCell?.focus).toEqual({
    kind: "link",
    href: anchors[0]?.dataset.href,
    index: 0,
  });
  expect(model.value).toBe(source);
});

it("表格草稿提交后，从命令面板选择同一引用的定义并保留原光标", async () => {
  const source = "# 标题\n\n| 名称 | 状态 |\n| --- | --- |\n| [引用][id] | 完成 |\n\n[id]: #目标\n";
  const { view, model, anchorNavigated } = open(
    source,
    false,
    true,
    "inline",
    undefined,
    undefined,
    true,
  );
  const cell = await vi.waitFor(() => {
    const input = view.contentDOM.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "草稿 [引用][id]";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(4, 6, "backward");
  expect(press(cell, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "跳到链接定义");
  await nextTick();
  press(input, "Enter");
  const committed = source.replace("[引用]", "草稿 [引用]");
  await vi.waitFor(() =>
    expect(view.state.selection.main.from).toBe(committed.lastIndexOf("#目标")),
  );
  expect(anchorNavigated.mock.calls[0]?.[0].tableCell?.focus).toEqual({
    kind: "cell",
    from: 4,
    to: 6,
    direction: "backward",
  });
  expect(model.value).toBe(committed);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("编辑表格时，转义拼写不同的同名引用仍分别指向正确的定义", async () => {
  const source = [
    "| 名称 | 状态 |",
    "| --- | --- |",
    "| [甲][ab\\!] [乙][ab!] | 完成 |",
    "",
    "[ab\\!]: https://example.test/first",
    "[ab!]: https://example.test/second",
  ].join("\n");
  const { view } = open(source, false, true);
  const cell = await vi.waitFor(() => {
    const input = view.contentDOM.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  for (const [label, expected] of [
    ["甲", "first"],
    ["乙", "second"],
  ] as const) {
    cell.focus();
    const offset = cell.value.indexOf(label);
    cell.setSelectionRange(offset, offset + 1);
    expect(press(cell, "F10", true)).toBe(true);
    await nextTick();
    await openGroup("链接操作");
    item("跳到链接定义").click();
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe(`https://example.test/${expected}`);
  }
});

it("命令面板以原正文选区执行格式操作", async () => {
  const { view, model } = open("前 测试 后");
  view.dispatch({ selection: { anchor: 4, head: 2 } });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "bold");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain("加粗");
  press(input, "Enter");
  expect(model.value).toBe("前 **测试** 后");
  expect(view.root.activeElement).toBe(view.contentDOM);
});

function typeSlashText(view: EditorView, text: string) {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    userEvent: "input.type",
  });
}

it("斜杠提示块命令可按类型插入，一次撤销只移除新提示块", async () => {
  const source = "既有正文\n\n";
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.length) });
  typeSlashText(view, "/");
  typeSlashText(view, "提示块");
  await vi.waitFor(() =>
    expect(currentCompletions(view.state).map((item) => item.label)).toContain("提示块"),
  );
  expect(press(view.contentDOM, "Enter")).toBe(true);
  await chooseCallout("插入提示块", "caution");
  expect(model.value).toContain(`${source}> [!CAUTION]\n> 提示内容`);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("空白段落斜杠命令打开真实表格尺寸选择，一次撤销只移除插入的表格", async () => {
  const source = "开头\n\n";
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.length) });
  typeSlashText(view, "/");
  typeSlashText(view, "表格");
  await vi.waitFor(() => {
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual(["插入表格"]);
  });
  expect(press(view.contentDOM, "Enter")).toBe(true);
  const form = await vi.waitFor(() => {
    const element = document.querySelector<HTMLFormElement>(
      'dialog[open][aria-label="插入表格"] form',
    );
    expect(element).not.toBeNull();
    return element!;
  });
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(model.value).toContain("| 列 1 | 列 2 |");
  expect(model.value).not.toContain("/表格");
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("斜杠命令支持标题别名，取消后保留原始文字", async () => {
  const { view, model } = open("");
  typeSlashText(view, "/");
  typeSlashText(view, "h2");
  await vi.waitFor(() => expect(currentCompletions(view.state)[0]?.label).toBe("二级标题"));
  expect(press(view.contentDOM, "Enter")).toBe(true);
  expect(model.value).toBe("## ");
  expect(undo(view)).toBe(true);
  expect(model.value).toBe("");

  typeSlashText(view, "/");
  typeSlashText(view, "代码");
  await vi.waitFor(() => expect(currentCompletions(view.state)[0]?.label).toBe("代码块"));
  expect(press(view.contentDOM, "Escape")).toBe(true);
  expect(currentCompletions(view.state)).toHaveLength(0);
  expect(model.value).toBe("/代码");
});

it("快捷键选择两行段落，命令面板删除整段，单次撤销恢复原文", async () => {
  const paragraph = "多行段落第一行\n多行段落第二行";
  const source = `# 说明\n\n${paragraph}\n\n下一段\n`;
  const { view, model } = open(source);
  const start = source.indexOf(paragraph);
  view.dispatch({ selection: EditorSelection.single(start + 3) });
  expect(press(view.contentDOM, "p", false, true, true)).toBe(true);
  expect(view.state.selection).toEqual(EditorSelection.single(start, start + paragraph.length));

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "删除内容块");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain("删除内容块");
  expect(press(input, "Enter")).toBe(true);
  expect(model.value).toBe("# 说明\n\n下一段\n");
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
  expect(document.activeElement).toBe(view.contentDOM);
});

it("右键整理当前段落的中英文空格，保留代码和相邻段落", async () => {
  const body = "用QuickNote写第2篇，函数 `变量x`。";
  const source = "# QuickNote2标题\n\n" + body + "\n\n第3段";
  const { view, model } = open(source);
  const from = source.indexOf(body);
  view.dispatch({ selection: EditorSelection.single(from + 1) });

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  item("添加中英文空格").click();
  expect(model.value).toBe(source.replace(body, "用 QuickNote 写第 2 篇，函数 `变量x`。"));
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  const stale = item("添加中英文空格");
  view.dispatch({ selection: EditorSelection.single(source.length) });
  stale.click();
  expect(model.value).toBe(source);
});

it("命令面板转换选区内的成对引号，保留反向选区和英文缩写", async () => {
  const quoted = "“他说‘可以’，it’s fine。”";
  const source = "开头。 " + quoted + " “另一个”。";
  const { view, model, mode, readOnly } = open(source);
  const from = source.indexOf(quoted);
  const selection = EditorSelection.single(from + quoted.length, from);
  view.dispatch({ selection });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "chinese corner quotes");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain(
    "转换中文直角引号",
  );
  expect(press(input, "Enter")).toBe(true);
  expect(model.value).toBe(source.replace(quoted, "「他说『可以』，it’s fine。」"));
  expect(view.state.selection).toEqual(selection);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);

  readOnly.value = true;
  await nextTick();
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  expect(item("转换中文直角引号").disabled).toBe(true);
  mode.value = "source";
  await nextTick();
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  expect((await openGroup("文字格式")).textContent).not.toContain("转换中文直角引号");
});

it("标题层级编号实时生效并重新计算，保持原 Markdown 与选区", async () => {
  const source = "# 首章\n\n### 甲\n\n## 重复\n\n## 重复\n\n次章\n====\n\n#### 后记";
  const { view, model, mode, appSettings } = open(source);
  const labels = () =>
    [...view.dom.querySelectorAll("[data-qn-heading-number]")].map((row) =>
      row.getAttribute("data-qn-heading-number"),
    );
  const from = source.indexOf("重复");
  const selection = EditorSelection.single(from + 2, from);
  view.dispatch({ selection });
  const doc = view.state.doc;

  expect(labels()).toEqual([]);
  appSettings.editorHeadingNumbering = true;
  await vi.waitFor(() => expect(labels()).toEqual(["1", "1.1", "1.2", "1.3", "2", "2.1"]));
  expect(view.state.doc).toBe(doc);
  expect(view.state.selection).toEqual(selection);

  const insert = "# 前章\n\n";
  view.dispatch({ changes: { from: 0, insert } });
  await vi.waitFor(() => expect(labels()).toEqual(["1", "2", "2.1", "2.2", "2.3", "3", "3.1"]));
  expect(model.value).toBe(insert + source);
  expect(undo(view)).toBe(true);
  await vi.waitFor(() => expect(labels()).toEqual(["1", "1.1", "1.2", "1.3", "2", "2.1"]));
  expect(model.value).toBe(source);
  expect(view.state.selection).toEqual(selection);

  mode.value = "source";
  await nextTick();
  expect(labels()).toEqual([]);
  expect(model.value).toBe(source);
  mode.value = "inline";
  await vi.waitFor(() => expect(labels()).toEqual(["1", "1.1", "1.2", "1.3", "2", "2.1"]));

  appSettings.editorHeadingNumbering = false;
  await nextTick();
  expect(labels()).toEqual([]);
  expect(model.value).toBe(source);
});

it("代码显示设置实时切换，保留正文、选区和撤销历史", async () => {
  const source = "~~~js\nlet value = 1\n~~~\n\n正文";
  const { view, model, mode, appSettings } = open(source);
  expect(view.dom.classList.contains("qn-code-line-numbers")).toBe(false);
  expect(view.dom.classList.contains("qn-code-no-wrap")).toBe(false);
  const at = source.indexOf("1") + 1;
  view.dispatch({
    changes: { from: at, insert: ";" },
    selection: EditorSelection.single(at, at - 3),
  });
  const edited = view.state.doc;
  const selection = view.state.selection;

  appSettings.editorCodeLineNumbers = true;
  await nextTick();
  expect(view.dom.classList.contains("qn-code-line-numbers")).toBe(true);
  expect(view.dom.classList.contains("qn-code-no-wrap")).toBe(false);
  appSettings.editorCodeWrapLongLines = false;
  await nextTick();
  expect(view.dom.classList.contains("qn-code-no-wrap")).toBe(true);
  expect(view.state.doc).toBe(edited);
  expect(view.state.selection).toEqual(selection);

  mode.value = "source";
  await nextTick();
  expect(view.dom.classList.contains("qn-code-line-numbers")).toBe(false);
  expect(view.dom.classList.contains("qn-code-no-wrap")).toBe(false);
  appSettings.editorCodeLineNumbers = false;
  await nextTick();
  mode.value = "inline";
  await nextTick();
  expect(view.dom.classList.contains("qn-code-line-numbers")).toBe(false);
  expect(view.dom.classList.contains("qn-code-no-wrap")).toBe(true);
  expect(view.state.doc).toBe(edited);
  expect(view.state.selection).toEqual(selection);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("右键复制引用内的代码，保留空行与缩进，并拒绝过期位置", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const source = "> ~~~js title=demo\n> const first = 1;\n>\n>   const second = 2;\n> ~~~\n\n正文";
  const { view, model, mode } = open(source);
  const caret = source.indexOf("first");
  view.dispatch({ selection: EditorSelection.single(caret) });

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("代码块操作");
  item("复制代码").click();
  await vi.waitFor(() =>
    expect(writeText).toHaveBeenCalledExactlyOnceWith("const first = 1;\n\n  const second = 2;"),
  );
  expect(view.state.selection).toEqual(EditorSelection.single(caret));

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("代码块操作");
  const stale = item("复制代码");
  view.dispatch({ selection: EditorSelection.single(source.length) });
  stale.click();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(model.value).toBe(source);

  mode.value = "source";
  await nextTick();
  view.dispatch({ selection: EditorSelection.single(caret) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  expect(() => item("代码块操作")).toThrow("Missing menu command");
  expect(() => item("复制代码")).toThrow("Missing menu command");
});

it("右键只自动缩进选中代码行，命令面板可继续缩进全块", async () => {
  const source = "~~~js title=demo\nif (ready) {\nfirst();\nsecond();\n}\n~~~\n\n正文";
  const { view, model } = open(source);
  const from = source.indexOf("first");
  view.dispatch({ selection: EditorSelection.single(from + 5, from) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("代码块操作");
  item("自动缩进所选代码").click();
  const selected = source.replace("first();", "  first();");
  await vi.waitFor(() => expect(model.value).toBe(selected));
  expect(view.state.selection).toEqual(EditorSelection.single(from + 7, from + 2));

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "auto indent whole");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain(
    "自动缩进整块代码",
  );
  expect(press(input, "Enter")).toBe(true);
  await vi.waitFor(() => expect(model.value).toBe(selected.replace("second();", "  second();")));
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(selected);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("右键在标题前插入正文，光标落在独立段落且可一次撤销", async () => {
  const source = "# 标题\n\n介绍";
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(3) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("段落");
  item("在前方插入段落").click();

  expect(model.value).toBe(`\n\n${source}`);
  expect(view.state.selection).toEqual(EditorSelection.single(0));
  expect(document.activeElement).toBe(view.contentDOM);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("命令面板在整个嵌套列表后留出正文位置", async () => {
  const list = "1. 第一项\n   - 子项\n2. 第二项";
  const source = `${list}\n\n结尾`;
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("子项") + 1) });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "paragraph after");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain(
    "在后方插入段落",
  );
  expect(press(input, "Enter")).toBe(true);
  expect(view.state.selection).toEqual(EditorSelection.single(list.length + 2));
  expect(model.value).toBe(`${list}\n\n\n\n结尾`);
});

it("Ctrl+Shift+Enter 跳出已闭合的代码块并保留后文", () => {
  const block = "```txt\n示例代码\n```";
  const source = `${block}\n\n后文`;
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("示例") + 1) });

  expect(press(view.contentDOM, "Enter", true, true)).toBe(true);
  const insertAt = view.state.selection.main.from;
  expect(insertAt).toBe(block.length + 2);
  view.dispatch({ changes: { from: insertAt, insert: "新的正文" } });
  expect(model.value).toBe(`${block}\n\n新的正文\n\n后文`);
});

it("过期正文菜单不能删除新位置，切换只读后可选中而不能删除", async () => {
  const source = "第一段\n\n第二段";
  const { view, model, readOnly, mode } = open(source);
  view.dispatch({ selection: EditorSelection.single(1) });
  press(view.contentDOM, "F10", true);
  await nextTick();
  await openGroup("段落");
  const oldAction = item("删除内容块");
  view.dispatch({ selection: EditorSelection.single(source.length) });
  oldAction.click();
  expect(model.value).toBe(source);

  readOnly.value = true;
  await nextTick();
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("段落");
  expect(item("删除内容块").disabled).toBe(true);
  expect(item("在前方插入段落").disabled).toBe(true);
  expect(item("在后方插入段落").disabled).toBe(true);
  item("选择内容块").click();
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    "第二段",
  );
  expect(model.value).toBe(source);

  mode.value = "source";
  await nextTick();
  view.focus();
  press(view.contentDOM, "F10", true);
  await nextTick();
  const menu = await openGroup("段落");
  expect(menu?.textContent).not.toContain("删除内容块");
  expect(menu?.textContent).not.toContain("在后方插入段落");
});

it("右键和命令面板可从只读正文复制 HTML 代码，保留原反向选区", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const source = "前 **操作说明** 后";
  const { view, model, mode } = open(source, true);
  const from = source.indexOf("操作说明");
  const selection = EditorSelection.single(from + "操作说明".length, from);
  view.dispatch({ selection });

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  const action = item("复制为 HTML 代码");
  expect(action.disabled).toBe(false);
  action.click();
  expect(writeText).toHaveBeenCalledExactlyOnceWith("<p><strong>操作说明</strong></p>\n");
  expect(view.state.selection).toEqual(selection);

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "html code");
  await nextTick();
  expect(input.ownerDocument.querySelector('[role="option"]')?.textContent).toContain(
    "复制为 HTML 代码",
  );
  expect(press(input, "Enter")).toBe(true);
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(view.state.selection).toEqual(selection);
  expect(model.value).toBe(source);

  mode.value = "source";
  await nextTick();
  view.focus();
  press(view.contentDOM, "F10", true);
  await nextTick();
  expect((await openGroup("剪贴板选项")).textContent).not.toContain("复制为 HTML 代码");
});

it("右键和命令面板可插入同一个分页符，撤销只恢复这次插入", async () => {
  const { view, model } = open("正文");
  const expected = `正文\n\n${PRINT_PAGE_BREAK}\n\n`;
  expect(context(view.contentDOM)).toBe(true);
  await openGroup("插入");
  await vi.waitFor(() => expect(item("插入分页符").disabled).toBe(false));
  item("插入分页符").click();
  expect(model.value).toBe(expected);
  expect(view.dom.querySelector(".cm-md-page-break")?.textContent).toBe("分页符");
  expect(press(view.contentDOM, "z", false, true)).toBe(true);
  expect(model.value).toBe("正文");

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "page break");
  await vi.waitFor(() =>
    expect(document.querySelector('[role="option"]')?.textContent).toContain("插入分页符"),
  );
  press(input, "Enter");
  expect(model.value).toBe(expected);
  expect(view.root.activeElement).toBe(view.contentDOM);
});

it("只读图片可以从行内按钮和右键打开大图，关闭后恢复原焦点及选区", async () => {
  const source =
    "选择这段\n\n![第一张](../assets/第一张.png)\n\n![第二张][图]\n\n[图]: ../assets/b%20%23.png";
  const { view, model } = open(source, true, false, "inline", undefined, "viewer-workspace");
  view.dispatch({ selection: { anchor: 4, head: 1 } });
  const preview = () => view.dom.querySelectorAll<HTMLButtonElement>(".cm-image-view")[1]!;
  await vi.waitFor(() => expect(preview()).toBeDefined());
  expect(view.dom.querySelector(".cm-image-resize")).toBeNull();
  const button = preview();
  button.focus();
  button.click();

  const dialog = () => document.querySelector<HTMLDialogElement>(".note-image-viewer[open]");
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  const parsed = new URL(dialog()!.querySelector("img")!.src);
  expect(parsed.host).toBe("qnasset.localhost");
  expect(parsed.searchParams.get("ws")).toBe("viewer-workspace");
  expect(parsed.searchParams.get("src")).toBe("../assets/b%20%23.png");
  expect(dialog()!.querySelector(".viewer-index")?.textContent?.trim()).toBe("2 / 2");
  const close = () =>
    Array.from(dialog()!.querySelectorAll<HTMLButtonElement>("button")).find(
      ({ textContent }) => textContent?.trim() === "关闭",
    )!;
  close().focus();
  close().click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(view.contentDOM.contains(view.root.activeElement)).toBe(true);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([4, 1]);

  const image = view.dom.querySelector<HTMLImageElement>(".cm-image-widget img")!;
  expect(context(image)).toBe(true);
  await vi.waitFor(() => expect(item("查看大图").disabled).toBe(false));
  item("查看大图").click();
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(dialog()!.querySelector(".viewer-index")?.textContent?.trim()).toBe("1 / 2");
  expect(model.value).toBe(source);
});

it("大图查看遇到表格待提交或输入法组字时保全正文", async () => {
  const source = "说明\n\n| 值 |\n| --- |\n| 原稿 |\n\n![图](../assets/a.png)";
  const { view, model } = open(source, false, false, "inline", undefined, "viewer-workspace");
  const preview = () => view.dom.querySelector<HTMLButtonElement>(".cm-image-view")!;
  const input = await vi.waitFor(() => {
    const cell = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(cell).not.toBeNull();
    expect(preview()).toBeDefined();
    return cell!;
  });
  input.focus();
  input.value = "新的草稿";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(model.value).toBe(source);
  const oldButton = preview();
  oldButton.click();
  await nextTick();
  expect(model.value).toBe(source.replace("原稿", "新的草稿"));
  expect(document.querySelector(".note-image-viewer")).toBeNull();

  await vi.waitFor(() => {
    expect(preview()).toBeDefined();
    expect(preview()).not.toBe(oldButton);
  });
  view.focus();
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect(view.compositionStarted).toBe(true);
  preview().click();
  await nextTick();
  expect(document.querySelector(".note-image-viewer")).toBeNull();
});

it("正文或渲染模式变化时丢弃已经打开的图片查看器", async () => {
  const source = "说明\n\n![旧图](../assets/a.png)";
  const { view, model, mode } = open(source, false, false, "inline", undefined, "viewer-workspace");
  const preview = () => view.dom.querySelector<HTMLButtonElement>(".cm-image-view")!;
  const dialog = () => document.querySelector<HTMLDialogElement>(".note-image-viewer");
  preview().click();
  await vi.waitFor(() => expect(dialog()?.open).toBe(true));
  model.value = source.replace("a.png", "updated.png");
  await vi.waitFor(() => expect(dialog()).toBeNull());

  await vi.waitFor(() =>
    expect(preview().closest(".cm-image-widget")?.getAttribute("data-src")).toBe(
      "../assets/updated.png",
    ),
  );
  preview().click();
  await vi.waitFor(() => expect(dialog()?.open).toBe(true));
  mode.value = "source";
  await vi.waitFor(() => expect(dialog()).toBeNull());
});

it("右键编辑图片信息时提交说明并恢复反向选区，转为只读后隐藏编辑入口", async () => {
  const source = "保留正文\n\n![旧说明](../assets/a.png)";
  const { view, model, readOnly } = open(
    source,
    false,
    false,
    "inline",
    undefined,
    "metadata-workspace",
  );
  view.dispatch({ selection: { anchor: 4, head: 1 } });
  const image = () => view.dom.querySelector<HTMLImageElement>(".cm-image-widget img")!;
  expect(context(image())).toBe(true);
  await openGroup("图片操作");
  await vi.waitFor(() => expect(item("编辑图片信息").disabled).toBe(false));
  item("编辑图片信息").click();

  const dialog = () => document.querySelector<HTMLDialogElement>(".image-metadata-dialog[open]");
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  const input = dialog()!.querySelector<HTMLInputElement>("input")!;
  input.focus();
  input.value = "新的说明";
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  dialog()!
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(model.value).toBe(source.replace("旧说明", "新的说明"));
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([4, 1]);
  expect(view.root.activeElement).toBe(view.contentDOM);

  readOnly.value = true;
  await vi.waitFor(() => expect(view.dom.querySelector(".cm-image-details")).toBeNull());
  expect(context(image())).toBe(true);
  await vi.waitFor(() => expect(item("查看大图").disabled).toBe(false));
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("编辑图片信息");
});

it("右键菜单和命令面板从原选区执行同一任务列表命令", async () => {
  const source = "准备\n核对";
  const { view, model } = open(source);
  view.dispatch({ selection: { anchor: source.length, head: 0 } });
  expect(context(view.contentDOM)).toBe(true);
  await openGroup("列表");
  await vi.waitFor(() => expect(item("任务列表").textContent).toContain("Ctrl+Shift+X"));
  item("任务列表").click();
  expect(model.value).toBe("- [ ] 准备\n- [ ] 核对");
  expect(view.root.activeElement).toBe(view.contentDOM);

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "todo");
  await nextTick();
  expect(document.querySelector('[role="option"]')?.textContent).toContain("任务列表");
  press(input, "Enter");
  expect(model.value).toBe("- 准备\n- 核对");
  expect(view.root.activeElement).toBe(view.contentDOM);
});

it("右键与命令面板切换已选任务状态，保留大写、反向选区和未选子项", async () => {
  const source = "- [X] 已完成\n  - [ ] 子任务\n- [ ] 待完成\n  - [ ] 未选子项";
  const { view, model } = open(source);
  const selection = EditorSelection.single(view.state.doc.line(4).from, 0);
  view.dispatch({ selection });
  expect(context(view.contentDOM)).toBe(true);
  await openGroup("列表");
  await vi.waitFor(() => expect(item("切换任务完成状态").disabled).toBe(false));
  item("切换任务完成状态").click();
  const completed = "- [X] 已完成\n  - [x] 子任务\n- [x] 待完成\n  - [ ] 未选子项";
  expect(model.value).toBe(completed);
  expect(view.state.selection.eq(selection)).toBe(true);

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "task status");
  await nextTick();
  expect(document.querySelector('[role="option"]')?.textContent).toContain("切换任务完成状态");
  press(input, "Enter");
  expect(model.value).toBe("- [ ] 已完成\n  - [ ] 子任务\n- [ ] 待完成\n  - [ ] 未选子项");
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.root.activeElement).toBe(view.contentDOM);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(completed);
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it("源码多选区只切换真实引用任务，忽略未选任务、代码和普通方括号", async () => {
  const source = "> - [ ] 引用任务\n\n- [ ] 未选任务\n\n普通 [ ] 文字\n\n```md\n- [ ] 示例\n```";
  const { view, model } = open(source, false, false, "source");
  const selection = EditorSelection.create(
    [
      EditorSelection.cursor(source.indexOf("引用任务")),
      EditorSelection.range(view.state.doc.line(8).to, view.state.doc.line(5).from),
    ],
    1,
  );
  view.dispatch({ selection });
  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "切换任务完成状态");
  await nextTick();
  press(input, "Enter");
  expect(model.value).toBe(source.replace("> - [ ]", "> - [x]"));
  expect(view.state.selection.eq(selection)).toBe(true);
});

it("命令面板关闭后在重绘的单元格保留反向选区，再从那里查找", async () => {
  const source = "| 名称 | 值 |\n| --- | --- |\n| 原值 | 保留 |";
  const { view, model } = open(source);
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const first = await vi.waitFor(() => {
    const result = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(result).not.toBeNull();
    return result!;
  });
  first.focus();
  first.value = "  含有关键词值";
  first.dispatchEvent(new Event("input", { bubbles: true }));
  first.setSelectionRange(4, 7, "backward");
  press(first, "p", true, true);
  const input = await paletteInput();
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("在表格后插入段落");
  press(input, "Escape");
  const rebuilt = await vi.waitFor(() => {
    const result = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(result).not.toBe(first);
    expect(view.root.activeElement).toBe(result);
    return result;
  });
  expect(rebuilt.value).toBe("含有关键词值");
  expect([rebuilt.selectionStart, rebuilt.selectionEnd, rebuilt.selectionDirection]).toEqual([
    2,
    5,
    "backward",
  ]);
  expect(model.value).toContain("含有关键词值");
  press(rebuilt, "p", true, true);
  const nextInput = await paletteInput();
  filterCommands(nextInput, "查找正文");
  await nextTick();
  press(nextInput, "Enter");
  expect(view.dom.querySelector<HTMLInputElement>('.qn-find [name="search"]')?.value).toBe(
    "关键词",
  );
});

it("命令面板可清空原矩形选区并保留其他单元格", async () => {
  const source =
    "| 甲 | 乙 | 丙 |\n| --- | --- | --- |\n| 原文 | 值 | 保留 |\n| 另一行 | 甲 | 乙 |";
  const { view, model } = open(source);
  const first = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  first.focus();
  view.dom
    .querySelector('.cm-table-cell[data-row="1"][data-col="1"]')!
    .dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, shiftKey: true }),
    );
  expect(press(first, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "清空所选单元格");
  await nextTick();
  expect(document.querySelector('[role="option"]')?.textContent).toContain("清空所选单元格");
  press(input, "Enter");
  await vi.waitFor(() =>
    expect(model.value).toBe(source.replace("| 原文 | 值 | 保留 |", "|  |  | 保留 |")),
  );
});

it("快速关闭命令面板后在新单元格恢复草稿的反向选区", async () => {
  const source = "| 甲 | 乙 |\n| --- | --- |\n| 原文 | 值 |";
  const { view, model } = open(source);
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const first = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  first.focus();
  first.value = "待提交草稿";
  first.dispatchEvent(new Event("input", { bubbles: true }));
  first.setSelectionRange(1, 3, "backward");
  expect(press(first, "p", true, true)).toBe(true);
  // Close as soon as the input receives focus, before the queued redraw of the table.
  await nextTick();
  const input = document.querySelector<HTMLInputElement>('[aria-label="搜索编辑命令"]')!;
  expect(view.root.activeElement).toBe(input);
  expect(first.isConnected).toBe(true);
  expect(press(input, "Escape")).toBe(true);
  expect(model.value).toBe(source.replace("原文", "待提交草稿"));

  await vi.waitFor(() => {
    const returned = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(returned).not.toBe(first);
    expect(view.root.activeElement).toBe(returned);
    expect([returned.selectionStart, returned.selectionEnd, returned.selectionDirection]).toEqual([
      1,
      3,
      "backward",
    ]);
  });
});

it("只读命令面板保留查找，外部替换正文会关闭过时面板", async () => {
  const { view, model } = open("原文", true);
  press(view.contentDOM, "p", true, true);
  await paletteInput();
  const list = document.querySelector('[role="listbox"]');
  expect(list?.textContent).toContain("查找正文");
  expect(list?.textContent).not.toContain("加粗");
  expect(list?.textContent).not.toContain("替换正文");
  model.value = "另一版本";
  await nextTick();
  expect(document.querySelector('[aria-label="搜索编辑命令"]')).toBeNull();
  expect(view.state.doc.toString()).toBe("另一版本");
});

it("正文右键保留反向选区，并通过菜单执行编辑命令", async () => {
  const { view, model } = open("第一段");
  view.dispatch({ selection: { anchor: 3, head: 0 } });
  const coords = vi.spyOn(view, "posAtCoords").mockReturnValue(1);
  expect(context(view.contentDOM)).toBe(true);
  await nextTick();
  const rootItems = [...document.querySelectorAll('[role="menuitem"]')];
  expect(rootItems.map((button) => button.getAttribute("aria-label"))).toEqual([
    "剪切",
    "复制",
    "粘贴",
    "剪贴板选项",
    "文字格式",
    "插入",
    "列表",
    "段落",
    "使用说明",
  ]);
  await openGroup("文字格式");
  item("加粗").click();
  expect(model.value).toBe("**第一段**");
  expect(view.state.selection.main.anchor).toBe(5);
  expect(view.state.selection.main.head).toBe(2);
  coords.mockRestore();
});

it("正文右键和表格快捷键清除文字样式并保留块结构", async () => {
  const { view, model } = open("# **标题**\n\n| 甲 |\n| --- |\n| ==内容== |\n");
  view.dispatch({ selection: { anchor: 8, head: 2 } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  item("清除格式").click();
  expect(model.value).toMatch(/^# 标题\n/);

  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.select();
  const shortcut = new KeyboardEvent("keydown", {
    key: "\\",
    code: "Backslash",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  cell.dispatchEvent(shortcut);
  expect(shortcut.defaultPrevented).toBe(true);
  expect(model.value).toBe("# 标题\n\n| 甲 |\n| --- |\n| 内容 |\n");
});

it("Shift+F10 打开菜单，可用方向键和 End 定位使用说明，Esc 返回正文", async () => {
  const { view } = open("正文", true);
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(item("复制")));
  expect(item("剪切").disabled).toBe(true);
  press(item("复制"), "ArrowDown");
  expect(document.activeElement).toBe(item("剪贴板选项"));
  press(item("剪贴板选项"), "ArrowRight");
  await nextTick();
  expect(item("粘贴为表格").disabled).toBe(true);
  await openGroup("插入");
  expect(item("插入表格…").disabled).toBe(true);
  await openGroup("段落");
  expect(item("上移当前内容").disabled).toBe(true);
  press(item("上移当前内容"), "ArrowLeft");
  await nextTick();
  press(item("段落"), "End");
  expect(document.activeElement).toBe(item("使用说明"));
  item("使用说明").click();
  await nextTick();
  const help = document.querySelector<HTMLDialogElement>(".editor-help[open]")!;
  expect(help.querySelector<HTMLElement>('[data-help-topic="editing"]')?.style.display).toBe("");
  help.dispatchEvent(new Event("cancel", { cancelable: true }));
  await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM));
  expect(document.querySelector(".editor-help")).toBeNull();
  expect(press(view.contentDOM, "F1")).toBe(true);
  await nextTick();
  expect(document.querySelector(".editor-help[open]")).not.toBeNull();
});

it("行内移动整个多行段落并保留选区，可用右键移回或一次撤销", async () => {
  const source = "甲段第一行\n甲段第二行\n\n乙段";
  const { view, model } = open(source);
  view.dispatch({ selection: { anchor: 4, head: 1 } });
  expect(press(view.contentDOM, "ArrowDown", false, false, true)).toBe(true);
  expect(model.value).toBe("乙段\n\n甲段第一行\n甲段第二行");
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([8, 5]);

  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("段落");
  item("上移当前内容").click();
  expect(model.value).toBe(source);
  expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([4, 1]);
  expect(press(view.contentDOM, "z", false, true)).toBe(true);
  expect(model.value).toBe("乙段\n\n甲段第一行\n甲段第二行");
});

it("行内在首段按 Alt+上不会拆行，源码模式仍可按行移动", async () => {
  const source = "首段首行\n首段末行\n\n末段";
  const { view, model, mode } = open(source);
  view.dispatch({ selection: { anchor: 6 } });
  expect(press(view.contentDOM, "ArrowUp", false, false, true)).toBe(true);
  expect(model.value).toBe(source);
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowDown",
      altKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(model.value).toBe(source);

  mode.value = "source";
  await nextTick();
  view.dispatch({ selection: { anchor: 6 } });
  expect(press(view.contentDOM, "ArrowUp", false, false, true)).toBe(true);
  expect(model.value).toBe("首段末行\n首段首行\n\n末段");
});

it("在标题处右键复制可直接粘贴的 Markdown 地址", async () => {
  const { view } = open("# 文档导航");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  view.dispatch({ selection: { anchor: 4 } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  item("复制标题链接").click();
  expect(writeText).toHaveBeenCalledWith("#%E6%96%87%E6%A1%A3%E5%AF%BC%E8%88%AA");
  await nextTick();
  expect(document.activeElement).toBe(view.contentDOM);
});

it("右键插入表格使用尺寸对话框并写入标准 Markdown", async () => {
  const { view, model } = open("");
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("插入");
  item("插入表格…").click();
  const dialog = document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")!;
  const [columns, rows] = dialog.querySelectorAll<HTMLInputElement>("input");
  columns!.value = "3";
  rows!.value = "2";
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(model.value).toBe("| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n");
  const firstHeader = () =>
    view.dom.querySelector<HTMLTextAreaElement>('[data-row="0"][data-col="0"]')!;
  await vi.waitFor(() => expect(document.activeElement).toBe(firstHeader()));
  expect(firstHeader().selectionStart).toBe(0);
  expect(firstHeader().selectionEnd).toBe("列 1".length);
});

it("表格单元格菜单提供行列操作及使用说明", async () => {
  const source = "正文\n\n| 甲 | 乙 |\n| --- | --- |\n| 第一行 | 值 |\n";
  const { view, model } = open(source);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('[data-row="1"][data-col="0"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  expect(context(cell)).toBe(true);
  await nextTick();
  expect(() => item("在下方插入行")).toThrow("Missing menu command");
  const column = await openGroup("列操作");
  expect(column.textContent).toContain("在右侧插入列");
  expect(column.textContent).not.toContain("在下方插入行");
  await openGroup("表格操作");
  expect(item("复制整张表格")).toBeDefined();
  expect(item("使用说明")).toBeDefined();
  expect((await openGroup("剪贴板选项")).textContent).not.toContain("粘贴为表格");
  await openGroup("行操作");
  item("在下方插入行").click();
  expect(model.value).toContain("| 第一行 | 值 |\n|  |  |");
});

it("表格右键帮助保留草稿和反向选区", async () => {
  const { view, model } = open("正文\n\n| 甲 | 乙 |\n| --- | --- |\n| 原文 | 值 |\n");
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "尚未提交";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(1, 3, "backward");
  expect(context(cell)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull());
  item("使用说明").click();
  await nextTick();
  const help = document.querySelector<HTMLDialogElement>(".editor-help[open]")!;
  expect(help.querySelector<HTMLElement>('[data-help-topic="table"]')?.style.display).toBe("");
  expect(model.value).toContain("| 尚未提交 | 值 |");
  help.dispatchEvent(new Event("cancel", { cancelable: true }));
  await vi.waitFor(() => {
    const current = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement).toBe(current);
    expect([current.selectionStart, current.selectionEnd, current.selectionDirection]).toEqual([
      1,
      3,
      "backward",
    ]);
  });
});

it("快速右键复制为 Markdown 在草稿重绘后恢复原单元格和反向选区", async () => {
  const source = "正文\n\n| 甲 | 乙 |\n| --- | --- |\n| 原文 | 值 |\n";
  const { view, model } = open(source);
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  cell.focus();
  cell.value = "尚未提交";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(1, 3, "backward");

  // Invoke the menu command as soon as it takes focus, before CodeMirror's queued redraw.
  const menuFocus = new Promise<void>((resolve) => {
    cell.addEventListener("blur", () => resolve(), { once: true });
  });
  expect(context(cell)).toBe(true);
  await menuFocus;
  expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  expect(cell.isConnected).toBe(true);
  await openGroup("剪贴板选项");
  item("复制为 Markdown").click();
  expect(writeText).toHaveBeenCalledExactlyOnceWith("未提");
  expect(model.value).toBe(source.replace("原文", "尚未提交"));

  await vi.waitFor(() => {
    const returned = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(returned).not.toBe(cell);
    expect(document.activeElement).toBe(returned);
    expect([returned.selectionStart, returned.selectionEnd, returned.selectionDirection]).toEqual([
      1,
      3,
      "backward",
    ]);
  });
});

it("右键在表格前插入段落，保存原格草稿后将焦点交给正文", async () => {
  const prefix = "前文\n\n";
  const table = "| 甲 | 乙 |\n| --- | --- |\n| 原文 | 值 |";
  const { view, model } = open(prefix + table + "\n\n后文");
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "待提交|备注";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  expect(context(cell)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull());
  await openGroup("表格操作");
  item("在表格前插入段落").click();
  expect(model.value).toBe(prefix + "\n\n" + table.replace("原文", "待提交\\|备注") + "\n\n后文");
  expect(view.state.selection.main.head).toBe(prefix.length);
  await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM));
});

it("表格 Ctrl+K 通过选择器链接到另一篇笔记的章节", async () => {
  const { view, model, linkPicker } = open(
    "# 正文\n\n| 甲 | 乙 |\n| --- | --- |\n| 条目链接 | 值 |\n",
    false,
    true,
  );
  const path = "Manual/check.md";
  const readMarkdown = vi.fn(async () => "# 验证\n");
  linkPicker.value = {
    notes: [
      {
        title: "手册",
        relativePath: path,
        modifiedAt: null,
        size: 0,
        pinned: false,
        lastOpenedAt: null,
      },
    ],
    readMarkdown,
  };
  await nextTick();
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.setSelectionRange(0, 2, "backward");
  expect(press(cell, "k", false, true)).toBe(true);
  await vi.waitFor(() => expect(document.querySelector(".link-picker[open]")).not.toBeNull());
  const dialog = document.querySelector<HTMLDialogElement>(".link-picker[open]")!;
  expect(dialog.querySelector<HTMLInputElement>('input[autocomplete="off"]')?.value).toBe("条目");
  dialog.querySelector<HTMLElement>('[title="Manual/check.md"]')!.click();
  const heading = dialog.querySelector<HTMLSelectElement>("select")!;
  await vi.waitFor(() => expect(heading.textContent).toContain("验证"));
  const fragment = "#" + encodeURIComponent("验证");
  heading.value = fragment;
  heading.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect(model.value).toContain(`| [条目](../Manual/check.md${fragment})链接 | 值 |`),
  );
  expect(readMarkdown).toHaveBeenCalledWith(path);
  await vi.waitFor(() => {
    const current = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement).toBe(current);
    expect(current.value.slice(current.selectionStart, current.selectionEnd)).toBe("条目");
    expect(current.selectionDirection).toBe("backward");
  });
});

const tableMenuActions = ["整理表格源码", "调整表格尺寸"];
it.each(tableMenuActions)("第三页草稿经键盘菜单「%s」后恢复原反向选区", async (action) => {
  const source = [
    "|列一|列二|",
    "|-|-|",
    ...Array.from({ length: 205 }, (_, index) => `|${index + 1}|原文|`),
  ].join("\r\n");
  const { view, model } = open(source);
  const selector = '.cm-table-cell[data-row="204"][data-col="1"]';
  const nextPage = '[data-table-page="next"]';
  await vi.waitFor(() => expect(view.dom.querySelector(nextPage)).not.toBeNull());
  view.dom.querySelector<HTMLButtonElement>(nextPage)!.click();
  view.dom.querySelector<HTMLButtonElement>(nextPage)!.click();
  const original = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
  original.focus();
  original.value = "原文追加草稿";
  original.dispatchEvent(new Event("input", { bubbles: true }));
  original.setSelectionRange(2, 4, "backward");
  expect(press(original, "F10", true)).toBe(true);
  const committed = source.replace("|204|原文|", "|204|原文追加草稿|");
  await vi.waitFor(() => {
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
    expect(model.value).toBe(committed);
    expect(original.isConnected).toBe(false);
  });

  await openGroup("表格操作");
  item(action).click();
  if (action === "调整表格尺寸") {
    const dialog = document.querySelector<HTMLDialogElement>(".qn-table-insert[open]")!;
    const height = dialog.querySelectorAll<HTMLInputElement>('input[type="number"]')[1]!;
    height.value = "100";
    height.dispatchEvent(new Event("input"));
    dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = true;
    dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    const boundary = await vi.waitFor(() => {
      const target = view.dom.querySelector<HTMLTextAreaElement>(
        '.cm-table-cell[data-row="100"][data-col="1"]',
      );
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
      return target!;
    });
    expect(press(boundary, "z", false, true)).toBe(true);
    expect(model.value).toBe(committed);
  } else {
    expect(model.value).toContain("| 204  | 原文追加草稿 |");
  }
  await vi.waitFor(() => {
    const rebuilt = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(rebuilt).not.toBeNull();
    expect(document.activeElement).toBe(rebuilt);
    expect(rebuilt.value).toBe("原文追加草稿");
    expect([rebuilt.selectionStart, rebuilt.selectionEnd, rebuilt.selectionDirection]).toEqual([
      2,
      4,
      "backward",
    ]);
  });
  if (action === "调整表格尺寸") {
    const active = document.activeElement as HTMLTextAreaElement;
    active.setRangeText("续", active.selectionStart, active.selectionEnd, "end");
    active.dispatchEvent(new Event("input", { bubbles: true }));
    expect(press(active, "Enter")).toBe(true);
    expect(model.value).toBe(committed.replace("|204|原文追加草稿|", "|204|原文续草稿|"));
  }
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(committed);
});

it("单元格编辑状态的 Shift+F10 能打开选区内链接，同时保留待提交内容", async () => {
  const source = "| 说明 |\n| --- |\n| [章节](#target) |\n\n## target\n";
  const { view, model } = open(source);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value += " 草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(1, 3, "backward");
  expect(press(cell, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("链接操作");
  const openLink = item("打开链接");
  expect(openLink.textContent).toContain("Alt+Enter");
  openLink.click();
  expect(model.value).toBe(source.replace("[章节](#target)", "[章节](#target) 草稿"));
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("## target");
});

it("正文 Alt+Enter 跳到同篇章节并记录原反向选区", async () => {
  const source = "前面 [看章节](#target)\n\n## target\n内容";
  const { view, model, anchorNavigated } = open(
    source,
    false,
    true,
    "inline",
    undefined,
    "test",
    true,
  );
  const from = source.indexOf("看章节");
  const to = from + "看章节".length;
  view.dispatch({ selection: EditorSelection.single(to, from) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("链接操作");
  expect(item("打开链接").textContent).toContain("Alt+Enter");
  press(item("打开链接"), "ArrowLeft");
  await nextTick();
  expect(press(document.activeElement as HTMLElement, "Escape")).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM));
  view.dispatch({ selection: EditorSelection.single(to, from) });
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(true);

  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("## target");
  expect(anchorNavigated).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ selection: EditorSelection.single(to, from) }),
    "",
  );
  expect(model.value).toBe(source);
});

it("从键盘菜单选中内层样式，再从命令面板扩大到外层，保留反向选区", async () => {
  const source = "前 **外层 *内层文字* 结尾** 后";
  const { view, model } = open(source);
  const inner = source.indexOf("内层文字");
  view.dispatch({ selection: EditorSelection.single(inner + 2, inner + 1) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  item("选择样式范围").click();
  expect(view.state.selection).toEqual(EditorSelection.single(inner + "内层文字".length, inner));
  expect(document.activeElement).toBe(view.contentDOM);

  expect(press(view.contentDOM, "p", true, true)).toBe(true);
  const input = await paletteInput();
  filterCommands(input, "选择样式范围");
  await nextTick();
  expect(press(input, "Enter")).toBe(true);
  const start = source.indexOf("外层");
  const end = source.indexOf("结尾") + "结尾".length;
  expect(view.state.selection).toEqual(EditorSelection.single(end, start));
  expect(document.activeElement).toBe(view.contentDOM);
  expect(model.value).toBe(source);
  expect(undo(view)).toBe(false);
});

it("只读正文仍可选择链接文字，选区越过链接或切到源码时隐藏该命令", async () => {
  const source = "见 [链接文字](#目标) 后";
  const { view, mode, model } = open(source, true);
  const label = source.indexOf("链接文字");
  view.dispatch({ selection: EditorSelection.single(label + 1) });
  expect(press(view.contentDOM, "F10", true)).toBe(true);
  await nextTick();
  await openGroup("文字格式");
  const choose = item("选择样式范围");
  expect(choose.disabled).toBe(false);
  choose.click();
  expect(view.state.selection).toEqual(EditorSelection.single(label, label + "链接文字".length));

  view.dispatch({ selection: EditorSelection.single(0, label + 2) });
  press(view.contentDOM, "F10", true);
  await nextTick();
  expect((await openGroup("文字格式")).textContent).not.toContain("选择样式范围");
  press(document.activeElement as HTMLElement, "ArrowLeft");
  await nextTick();
  press(document.activeElement as HTMLElement, "Escape");
  await nextTick();

  mode.value = "source";
  await nextTick();
  view.dispatch({ selection: EditorSelection.single(label + 1) });
  view.focus();
  press(view.contentDOM, "F10", true);
  await nextTick();
  expect((await openGroup("文字格式")).textContent).not.toContain("选择样式范围");
  expect(model.value).toBe(source);
});

it("样式菜单打开后光标改变，旧命令不覆盖新选区", async () => {
  const source = "前 **样式文字** 后";
  const { view, model } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("样式文字") + 1) });
  press(view.contentDOM, "F10", true);
  await nextTick();
  await openGroup("文字格式");
  const command = item("选择样式范围");
  view.dispatch({ selection: EditorSelection.single(source.length) });
  command.click();
  expect(view.state.selection).toEqual(EditorSelection.single(source.length));
  expect(model.value).toBe(source);
});

it.each(["inline", "source"] as const)("%s 正文 Alt+Enter 使用已有引用链接处理", (mode) => {
  const source = "[官方帮助][docs] 其他\n\n[docs]: https://example.test/help";
  const { view, model, openLink } = open(source, false, true, mode);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("官方帮助") + 1) });
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(true);
  expect(openLink).toHaveBeenCalledExactlyOnceWith("https://example.test/help");
  expect(model.value).toBe(source);
});

it("正文 Alt+Enter 交给库外 Markdown 的现有确认流程并携带阅读位置", () => {
  const source = "[库外](../../Other/note.md#section)";
  const { view, openLink } = open(source, false, true, "inline", undefined, "test", true);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("外")) });
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(true);
  expect(openLink).toHaveBeenCalledExactlyOnceWith(
    "../../Other/note.md#section",
    expect.objectContaining({ selection: view.state.selection }),
  );
});

it.each([
  ["普通文字", "文字", false],
  ["[条目](https://example.test/) 普通文字", "条目", true],
  ["[条目](https://example.test/) [其他](https://other.test/)", "条目", true],
  ["`[条目](https://example.test/)`", "条目", false],
  ["[带有`代码`的标签](https://example.test/)", "代码", false],
  ["![图像](https://example.test/image.png)", "图像", false],
  ["[危险](javascript:alert(1))", "危险", false],
  ["[docs]: https://example.test/defined", "defined", false],
  ["$[条目]$\n\n[条目]: https://example.test/", "条目", false],
])("正文 Alt+Enter 跳过不满足条件的 %s", (source, word, crossed) => {
  const { view, model, openLink } = open(source, false, true);
  const offset = source.indexOf(word) + 1;
  view.dispatch({ selection: EditorSelection.single(offset, crossed ? source.length : offset) });
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(false);
  expect(openLink).not.toHaveBeenCalled();
  expect(model.value).toBe(source);
});

it("保留脚注与表格各自的 Alt+Enter 行为", async () => {
  const source =
    "普通脚注[^a]\n\n[^a]: 说明\n\n| 标题 |\n| --- |\n| [章节](#target) |\n\n## target\n";
  const { view, openLink } = open(source);
  view.dispatch({ selection: EditorSelection.single(source.indexOf("[^a]") + 2) });
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(true);
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("[^a]: 说明");
  expect(openLink).not.toHaveBeenCalled();

  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.setSelectionRange(1, 3, "backward");
  expect(press(cell, "Enter", false, false, true)).toBe(true);
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("## target");
});

it("正文 Alt+Enter 跳过组合输入、已处理快捷键和失去焦点的编辑器", () => {
  const source = "[链接](https://example.test/)";
  const { view, openLink } = open(source);
  view.dispatch({ selection: EditorSelection.single(2) });
  const key = { key: "Enter", altKey: true, bubbles: true, cancelable: true };
  const composing = new KeyboardEvent("keydown", { ...key, isComposing: true });
  view.contentDOM.dispatchEvent(composing);
  expect(composing.defaultPrevented).toBe(false);
  const prevented = new KeyboardEvent("keydown", key);
  prevented.preventDefault();
  view.contentDOM.dispatchEvent(prevented);
  const other = document.body.appendChild(document.createElement("button"));
  other.focus();
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(false);
  expect(openLink).not.toHaveBeenCalled();

  view.focus();
  expect(press(view.contentDOM, "Enter", false, false, true)).toBe(true);
  const repeated = new KeyboardEvent("keydown", { ...key, repeat: true });
  view.contentDOM.dispatchEvent(repeated);
  expect(repeated.defaultPrevented).toBe(true);
  expect(openLink).toHaveBeenCalledOnce();
});

it.each(["javascript:alert(1)", "../../Outside.pdf"])(
  "编辑中的表格链接 %s 不提供打开入口",
  async (href) => {
    const { view, model } = open(`| 说明 |\n| --- |\n| [打开](${href}) |\n`, false, true);
    const source = model.value;
    const cell = await vi.waitFor(() => {
      const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
      expect(input).not.toBeNull();
      return input!;
    });
    cell.focus();
    cell.setSelectionRange(1, 3, "backward");
    expect(press(cell, "Enter", false, false, true)).toBe(false);
    expect(context(cell)).toBe(true);
    await nextTick();
    expect(document.querySelector('[role="menuitem"][aria-label="打开链接"]')).toBeNull();
    expect(model.value).toBe(source);
  },
);

it("为编辑中的表格库外 Markdown 链接显示打开入口", async () => {
  const source = "| 说明 |\n| --- |\n| [打开](../../Outside.md#section) |\n";
  const { view, model } = open(source, false, true);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.setSelectionRange(1, 3, "backward");
  expect(context(cell)).toBe(true);
  await nextTick();
  await openGroup("链接操作");
  expect(item("打开链接").textContent).toContain("Alt+Enter");
  expect(model.value).toBe(source);
});

it.each(["#二", "#一"])("右键单元格第二个预览链接只编辑被点到的一处（%s）", async (second) => {
  const source = `# 章节\n\n| 说明 |\n| --- |\n| 前 [甲](#一) 中 [**乙**](${second}) 后 |\n`;
  const { view, model, linkPicker } = open(source, false, true);
  linkPicker.value = { notes: [] };
  const clicked = await vi.waitFor(() => {
    const result = view.dom.querySelector<HTMLElement>(".cm-table-cell-preview a strong");
    expect(result?.textContent).toBe("乙");
    return result!;
  });
  expect(context(clicked)).toBe(true);
  await nextTick();
  item("插入或编辑链接").click();
  const dialog = await vi.waitFor(() => {
    const result = document.querySelector<HTMLDialogElement>(".link-picker[open]");
    expect(result).not.toBeNull();
    return result!;
  });
  expect(dialog.getAttribute("aria-label")).toBe("编辑链接");
  const text = dialog.querySelector<HTMLInputElement>("label input")!;
  expect(text.value).toBe("乙");
  text.value = "丙";
  text.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(model.value).toBe(source.replace("**乙**", "丙")));
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(source);
});

it.each([
  {
    kind: "转义引用",
    cell: "[甲][ab\\!] [乙][cd\\!]",
    definitions: ["[ab\\!]: #原章", "[ab!]: #新章", "[cd\\!]: #新章", "[cd!]: #原章"],
    clicked: "乙",
    href: "#新章",
    next: "#附录",
    edited: "[甲][ab\\!] [乙](#附录)",
  },
  {
    kind: "粗体内裸网址",
    cell: "[甲](https://example.org/path) **https://example.org/path**",
    definitions: [],
    clicked: "https://example.org/path",
    href: "https://example.org/path",
    next: "#新章",
    edited: "[甲](https://example.org/path) **[https://example.org/path](#新章)**",
  },
])("按实际渲染链接编辑$kind，保留同格草稿且可单步撤销", async (sample) => {
  const source = [
    "# 标题",
    "",
    "| 内容 | 备注 |",
    "| --- | --- |",
    `| 前 ${sample.cell} 后 | 原备注 |`,
    "",
    "## 原章",
    "",
    "## 新章",
    "",
    "## 附录",
    "",
    ...sample.definitions,
    "",
    "尾行保留两个空格  ",
    "",
  ].join("\r\n");
  const { view, model, linkPicker } = open(source, false, true);
  linkPicker.value = { notes: [] };
  const input = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  input.focus();
  input.value += "加上草稿";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.blur();
  const draft = source.replace(" 后 |", " 后加上草稿 |");
  await vi.waitFor(() => expect(model.value).toBe(draft));
  const clicked = await vi.waitFor(() => {
    const link = [
      ...view.dom.querySelectorAll<HTMLElement>(".cm-table-cell-preview [data-href]"),
    ].find((link) => link.textContent === sample.clicked);
    expect(link).toBeDefined();
    expect(decodeURIComponent(link!.dataset.href!)).toBe(sample.href);
    return link!;
  });
  expect(context(clicked)).toBe(true);
  await nextTick();
  item("插入或编辑链接").click();
  const dialog = await vi.waitFor(() => {
    const dialog = document.querySelector<HTMLDialogElement>(".link-picker[open]");
    expect(dialog).not.toBeNull();
    return dialog!;
  });
  expect(dialog.getAttribute("aria-label")).toBe("编辑链接");
  expect(dialog.querySelector<HTMLInputElement>("label input")?.value).toBe(sample.clicked);
  const addressMode = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent.trim() === "输入链接",
  );
  addressMode!.click();
  await nextTick();
  const address = dialog.querySelector<HTMLInputElement>("input[aria-invalid]")!;
  expect(decodeURIComponent(address.value)).toBe(sample.href);
  address.value = sample.next;
  address.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(model.value).toBe(draft.replace(sample.cell, sample.edited)));
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(draft);
});

it("取消单元格右键链接选择后回到原草稿和反向选区", async () => {
  const { view, model, linkPicker } = open(
    "# 正文\n\n| 甲 | 乙 |\n| --- | --- |\n| 原文 | 值 |\n",
    false,
    true,
  );
  linkPicker.value = { notes: [], readMarkdown: vi.fn(async () => "") };
  await nextTick();
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.value = "中文草稿";
  cell.dispatchEvent(new Event("input", { bubbles: true }));
  cell.setSelectionRange(1, 3, "backward");
  expect(context(cell)).toBe(true);
  await vi.waitFor(() => expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull());
  item("插入或编辑链接").click();
  await vi.waitFor(() => expect(document.querySelector(".link-picker[open]")).not.toBeNull());
  document
    .querySelector(".link-picker[open]")!
    .dispatchEvent(new Event("cancel", { cancelable: true }));
  await vi.waitFor(() => {
    const current = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement).toBe(current);
    expect(current.value).toBe("中文草稿");
    expect([current.selectionStart, current.selectionEnd, current.selectionDirection]).toEqual([
      1,
      3,
      "backward",
    ]);
  });
  expect(model.value).toContain("| 中文草稿 | 值 |");
});

it("从表格链接选择器选附件，确认时才插入相对 Markdown 链接", async () => {
  const source = "正文\n\n| 项目 | 注释 |\n| --- | --- |\n| 资料说明 | 原注 |\n";
  const { view, model, linkPicker } = open(source, false, true);
  const href = "../%E8%B5%84%E6%96%99/%E6%8A%A5%E5%91%8A%20%231.pdf";
  const pickAttachment = vi.fn(async () => ({ href, label: "报告 #1.pdf" }));
  linkPicker.value = { notes: [], readMarkdown: vi.fn(async () => ""), pickAttachment };
  await nextTick();
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  cell.focus();
  cell.setSelectionRange(0, 2, "backward");
  expect(press(cell, "k", false, true)).toBe(true);
  await vi.waitFor(() => expect(document.querySelector(".link-picker[open]")).not.toBeNull());
  const dialog = document.querySelector<HTMLDialogElement>(".link-picker[open]")!;
  dialog.querySelector<HTMLButtonElement>('[data-action="choose-attachment"]')!.click();
  await vi.waitFor(() => expect(dialog.querySelector("input[aria-invalid]")).not.toBeNull());
  expect(pickAttachment).toHaveBeenCalledOnce();
  expect(model.value).toBe(source);
  expect(dialog.querySelector<HTMLInputElement>("input[aria-invalid]")?.value).toBe(href);
  expect(dialog.querySelector<HTMLInputElement>('input[autocomplete="off"]')?.value).toBe("资料");

  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect(model.value).toBe(source.replace("资料说明", `[资料](${href})说明`)),
  );
  await vi.waitFor(() => {
    const current = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
    expect(document.activeElement === current).toBe(true);
    expect(current.value.slice(current.selectionStart, current.selectionEnd)).toBe("资料");
    expect(current.selectionDirection).toBe("backward");
  });
});

it("右键纯文本粘贴保留选区，等待剪贴板时作者改动阻止旧位置写入", async () => {
  const { view, model } = open("待替换");
  const readText = vi.fn().mockResolvedValueOnce("https://example.test");
  let finishRead: (value: string) => void = () => {};
  readText.mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  view.dispatch({ selection: { anchor: 0, head: 3 } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴纯文本").click();
  await vi.waitFor(() => expect(view.contentDOM.textContent).toBe("https://example.test"));
  expect(view.contentDOM.querySelector(".cm-md-link")).toBeNull();
  const literal = model.value;
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴纯文本").click();
  expect(readText).toHaveBeenCalledTimes(2);
  view.dispatch({ changes: { from: 0, insert: "新内容 " } });
  finishRead("剪贴板里的内容");
  await nextTick();
  expect(model.value).toBe("新内容 " + literal);
});

it("右键粘贴脚注在目标文末分配定义，保留正文后缀并重算定义第二段中的相对链接", async () => {
  const original = "现有[^来源]\n\n前缀后缀\n\n[^来源]: 原定义";
  const workspaceId = "clipboard-footnote";
  const { view, model } = open(original, false, false, "inline", undefined, workspaceId);
  const markdown =
    "粘贴的段落[^来源]\n\n[^来源]: 新定义\n\n    第二段 [手册](./guide%20%23.md#检查)";
  const html = withClipboardOrigin(markdownToClipboardHtml(markdown), {
    workspaceId,
    notePath: "资料/手册.md",
  });
  const read = vi.fn(async () => [
    {
      types: ["text/html"],
      getType: async () => ({ text: async () => html }),
    },
  ]);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read } });
  view.dispatch({ selection: { anchor: original.indexOf("后缀") } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await vi.waitFor(() =>
    expect(document.activeElement?.closest(".editor-context-menu")).not.toBeNull(),
  );
  item("粘贴").click();
  const inserted = "现有[^来源]\n\n前缀粘贴的段落[^来源-copy]";
  await vi.waitFor(() =>
    expect(model.value.startsWith(inserted + "后缀\n\n[^来源]: 原定义")).toBe(true),
  );
  expect(view.state.selection.main.head).toBe(inserted.length);
  const index = scanFootnotes(model.value);
  expect(index.definitions.get("来源")?.body).toBe("原定义");
  expect(index.definitions.get("来源-copy")?.body).toMatch(
    /新定义\n+第二段 \[手册\]\(\.\.\/%E8%B5%84%E6%96%99\/guide%20%23\.md#/,
  );
  expect(read).toHaveBeenCalledOnce();
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(original);
});

it("正文菜单可把一行制表符数据显式粘贴为可编辑表格", async () => {
  const { view, model } = open("");
  const readText = vi.fn().mockResolvedValue("名称\t备注");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });

  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴为表格").click();
  await vi.waitFor(() => expect(model.value).toContain("| 名称 | 备注 |\n| --- | --- |\n|  |  |"));
  const firstDataCell = () => view.dom.querySelector('[data-row="1"][data-col="0"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(firstDataCell()));
  expect(readText).toHaveBeenCalledOnce();
});

it("普通正文菜单粘贴矩形数据，纯文本菜单保留字面符号", async () => {
  const { view, model } = open("");
  const data = "名称\t备注\n甲\t**字面文本**";
  const readText = vi.fn().mockResolvedValue(data);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });

  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴纯文本").click();
  await vi.waitFor(() =>
    expect(
      [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent),
    ).toEqual(data.split("\n")),
  );
  expect(view.contentDOM.querySelector("table, .cm-md-strong")).toBeNull();

  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  item("粘贴").click();
  await vi.waitFor(() =>
    expect(model.value).toContain("| 名称 | 备注 |\n| --- | --- |\n| 甲 | \\*\\*字面文本\\*\\* |"),
  );
});

it("源码模式菜单粘贴仍使用原始文本", async () => {
  const { view, model } = open("", false, false, "source");
  const data = "名称\t备注\n甲\t乙";
  const readText = vi.fn().mockResolvedValue(data);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });

  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  expect((await openGroup("剪贴板选项")).textContent).not.toContain("粘贴为表格");
  item("粘贴").click();
  await vi.waitFor(() => expect(model.value).toBe(data));
});

it.each([false, true])("菜单粘贴替换所选整行并保护草稿，输入未提交=%s", async (dirty) => {
  const source = "| 名称 | 备注 |\n| --- | --- |\n| 原行 | 内容 |\n| 相邻行 | 保留 |";
  const { view, model } = open(source);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  const payload = tableClipboardPayload([["替换", "新内容"]], false, {}, undefined, "row");
  const read = vi.fn(async () => [
    {
      types: ["text/plain", "text/html"],
      getType: async (type: string) => ({
        text: async () => (type === "text/html" ? payload.html : payload.text),
      }),
    },
  ]);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read } });
  cell.focus();
  if (dirty) {
    cell.value = "草稿";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
  }
  expect(press(cell, "l", false, true)).toBe(true);
  expect(press(cell, "ContextMenu")).toBe(true);
  await vi.waitFor(() => {
    expect(document.activeElement?.closest(".editor-context-menu")).not.toBeNull();
    expect(model.value).toBe(dirty ? source.replace("原行", "草稿") : source);
  });
  item("粘贴").click();
  await vi.waitFor(() => expect(model.value).toBe(source.replace("原行 | 内容", "替换 | 新内容")));
  expect(read).toHaveBeenCalledOnce();
  expect(undo(view)).toBe(true);
  expect(model.value).toBe(dirty ? source.replace("原行", "草稿") : source);
});

type ClipboardFormats = Record<string, Blob>;

function stubStructureClipboard(
  writeImpl: (items: ClipboardFormats[]) => Promise<void> = async () => undefined,
) {
  const write = vi.fn(writeImpl);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
  vi.stubGlobal("ClipboardItem", function (formats: ClipboardFormats) {
    return formats;
  });
  return write;
}

it.each(["row", "column"] as const)("菜单剪切整行或整列并写入结构化剪贴板：%s", async (axis) => {
  const source = "| 名称 | 备注 |\n| :--- | ---: |\n| 原行 | 内容 |\n| 相邻行 | 保留 |";
  const { view, model } = open(source);
  const selector = '.cm-table-cell[data-row="1"][data-col="0"]';
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(selector);
    expect(input).not.toBeNull();
    return input!;
  });
  const write = stubStructureClipboard();
  try {
    cell.focus();
    const editing = axis === "row" ? source.replace("原行", "草稿") : source;
    if (axis === "row") {
      cell.value = "草稿";
      cell.dispatchEvent(new Event("input", { bubbles: true }));
      expect(press(cell, "l", false, true)).toBe(true);
    } else {
      expect(press(cell, "ContextMenu")).toBe(true);
      await nextTick();
      await openGroup("列操作");
      item("选择当前列").click();
      await vi.waitFor(() =>
        expect(view.dom.querySelector(".cm-table-selection-status")?.textContent).toBe(
          "已选 3 行 × 1 列",
        ),
      );
    }

    const active = view.root.activeElement;
    expect(active).toBeInstanceOf(HTMLTextAreaElement);
    expect(press(active as HTMLTextAreaElement, "ContextMenu")).toBe(true);
    await vi.waitFor(() => {
      expect(document.activeElement?.closest(".editor-context-menu")).not.toBeNull();
      expect(model.value).toBe(editing);
      if (axis === "row") expect(cell.isConnected).toBe(false);
    });
    item("剪切").click();
    const remainder =
      axis === "row"
        ? "| 名称 | 备注 |\n| :--- | ---: |\n| 相邻行 | 保留 |"
        : "| 备注 |\n| ---: |\n| 内容 |\n| 保留 |";
    await vi.waitFor(() => expect(model.value).toBe(remainder));
    expect(write).toHaveBeenCalledOnce();
    const formats = write.mock.calls[0]![0][0]!;
    expect(await formats["text/plain"]!.text()).toBe(
      axis === "row" ? "草稿\t内容" : "名称\n原行\n相邻行",
    );
    const html = await formats["text/html"]!.text();
    expect(
      readTableStructureClipboard(
        { getData: (format) => (format === "text/html" ? html : "") },
        document,
      ),
    ).toEqual(
      axis === "row"
        ? { axis: "row", rows: [["草稿", "内容"]], alignments: ["left", "right"] }
        : { axis: "column", rows: [["名称"], ["原行"], ["相邻行"]], alignments: ["left"] },
    );
    expect(undo(view)).toBe(true);
    expect(model.value).toBe(editing);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("菜单剪切整行等待剪贴板时只写一次，正文变化后保留原行", async () => {
  const source = "| 名称 | 备注 |\n| --- | --- |\n| 原行 | 内容 |\n| 相邻行 | 保留 |";
  const { view, model } = open(source);
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(
      '.cm-table-cell[data-row="1"][data-col="0"]',
    );
    expect(input).not.toBeNull();
    return input!;
  });
  let finishWrite = () => {};
  const write = stubStructureClipboard(
    () => new Promise<void>((resolve) => (finishWrite = resolve)),
  );
  try {
    cell.focus();
    expect(press(cell, "l", false, true)).toBe(true);
    const cutFromMenu = async () => {
      expect(press(cell, "ContextMenu")).toBe(true);
      await nextTick();
      item("剪切").click();
    };
    await cutFromMenu();
    expect(model.value).toBe(source);
    expect(write).toHaveBeenCalledOnce();
    await cutFromMenu();
    expect(write).toHaveBeenCalledOnce();
    const status = view.dom.querySelector(".cm-table-paste-status")!;
    expect(status.textContent).toBe("正在写入剪贴板，请稍后再剪切");

    const suffix = "\n\n后续编辑";
    view.dispatch({ changes: { from: source.length, insert: suffix } });
    finishWrite();
    await vi.waitFor(() => expect(status.textContent).toBe("编辑位置已变化，请重新选择后剪切"));
    expect(model.value).toBe(source + suffix);
    expect(write).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("菜单剪切普通单元格文字仍交给原生剪切并保留精确选区", async () => {
  const { view } = open("| 列名 |\n| --- |\n| 甲乙丙 |");
  const cell = await vi.waitFor(() => {
    const input = view.dom.querySelector<HTMLTextAreaElement>('.cm-table-cell[data-row="1"]');
    expect(input).not.toBeNull();
    return input!;
  });
  const original = Object.getOwnPropertyDescriptor(document, "execCommand");
  const execCommand = vi.fn(() => {
    expect(view.root.activeElement).toBe(cell);
    expect([cell.selectionStart, cell.selectionEnd, cell.selectionDirection]).toEqual([
      1,
      2,
      "backward",
    ]);
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  try {
    cell.focus();
    cell.setSelectionRange(1, 2, "backward");
    expect(press(cell, "ContextMenu")).toBe(true);
    await nextTick();
    item("剪切").click();
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("cut");
  } finally {
    if (original) Object.defineProperty(document, "execCommand", original);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

it("表格菜单粘贴提示无效位置，并拒绝异步读取期间的过期选区", async () => {
  const { view, model, toast } = open("原文\n\n");
  let finishRead: (data: string) => void = () => {};
  const readText = vi
    .fn()
    .mockResolvedValueOnce("名称\t备注")
    .mockImplementationOnce(() => new Promise<string>((resolve) => (finishRead = resolve)));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });

  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴为表格").click();
  await vi.waitFor(() => expect(toast.items.at(-1)?.message).toContain("正文空行"));
  expect(model.value).toBe("原文\n\n");

  view.dispatch({ selection: { anchor: view.state.doc.length } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  await openGroup("剪贴板选项");
  item("粘贴为表格").click();
  expect(readText).toHaveBeenCalledTimes(2);
  view.dispatch({ selection: { anchor: 0 } });
  finishRead("名称\t备注");
  await vi.waitFor(() => expect(toast.items.at(-1)?.message).toContain("编辑位置已变化"));
  expect(model.value).toBe("原文\n\n");
});

it("表格与图片同时出现在剪贴板时优先建表，纯图片仍按原方式粘贴", async () => {
  const pasteImage = vi.fn().mockResolvedValue("![图片](assets/image.png)");
  const { view, model } = open("", false, false, "inline", pasteImage);
  const read = vi
    .fn()
    .mockResolvedValueOnce([
      {
        types: ["image/png", "text/html", "text/plain"],
        async getType(type: string) {
          if (type === "text/plain") throw new Error("Unavailable format");
          return {
            async text() {
              return "<table><tr><th>栏目</th><th>数量</th></tr><tr><td>甲</td><td>2</td></tr></table>";
            },
          };
        },
      },
    ])
    .mockResolvedValueOnce([{ types: ["image/png"] }]);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read } });

  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  item("粘贴").click();
  await vi.waitFor(() =>
    expect(model.value).toContain("| 栏目 | 数量 |\n| --- | --- |\n| 甲 | 2 |"),
  );
  expect(pasteImage).not.toHaveBeenCalled();

  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
  view.focus();
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  item("粘贴").click();
  await vi.waitFor(() => expect(model.value).toBe("![图片](assets/image.png)"));
  expect(pasteImage).toHaveBeenCalledOnce();
});

it("剪贴板读取将要结束时切到源码，普通菜单也拒绝旧粘贴", async () => {
  const { view, model, mode, toast } = open("");
  let finishRead: (data: string) => void = () => {};
  const readText = vi.fn(() => new Promise<string>((resolve) => (finishRead = resolve)));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  expect(press(view.contentDOM, "ContextMenu")).toBe(true);
  await nextTick();
  item("粘贴").click();
  expect(readText).toHaveBeenCalledOnce();
  mode.value = "source";
  await nextTick();
  finishRead("名称\t备注\n甲\t乙");
  await vi.waitFor(() => expect(toast.items).toHaveLength(1));
  expect(model.value).toBe("");
});

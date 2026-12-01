// @vitest-environment jsdom

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import LinkPickerDialog from "@/features/editor/LinkPickerDialog.vue";
import type { LinkPickerHeading } from "@/features/editor/link-picker-target";
import type { NoteSummary } from "@/types/api";

const sourcePath = "Inbox/原稿.md";
const alpha = "资料甲/清单 #.md";
const beta = "资料乙/清单 #.md";
const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
let app: App | undefined;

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

function note(relativePath: string, title: string): NoteSummary {
  return { relativePath, title, size: 0, modifiedAt: null, pinned: false, lastOpenedAt: null };
}

function open(
  options: {
    sourcePath?: string;
    text?: string;
    href?: string;
    notes?: NoteSummary[];
    loadHeadings?: (path: string) => Promise<LinkPickerHeading[]>;
    pickAttachment?: () => Promise<{ href: string; label: string } | null>;
  } = {},
) {
  const apply = vi.fn<(display: string, href: string) => void>();
  const close = vi.fn();
  const load = vi.fn(options.loadHeadings ?? (async () => []));
  app = createApp({
    render: () =>
      h(LinkPickerDialog, {
        sourcePath: options.sourcePath ?? sourcePath,
        text: options.text ?? "",
        href: options.href ?? "",
        notes: options.notes ?? [note(alpha, "验收标题"), note(beta, "验收标题")],
        loadHeadings: load,
        pickAttachment: options.pickAttachment,
        onApply: apply,
        onClose: close,
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  return { apply, close, dialog, load };
}

function field(dialog: HTMLDialogElement, label: string) {
  const row = Array.from(dialog.querySelectorAll("label")).find(
    (labelElement) => labelElement.querySelector("span")?.textContent === label,
  );
  return row?.querySelector<HTMLInputElement>("input") ?? failMissing(label);
}

function failMissing(message: string): never {
  throw new Error(`Missing picker control ${message}`);
}

function button(dialog: HTMLDialogElement, caption: string) {
  return (
    Array.from(dialog.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === caption,
    ) ?? failMissing(caption)
  );
}

function choose(dialog: HTMLDialogElement, path: string) {
  const option = Array.from(dialog.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (element) => element.title === path,
  );
  (option ?? failMissing(path)).click();
}

async function setValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  element.value = value;
  element.dispatchEvent(
    new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
  );
  await nextTick();
}

function press(element: HTMLElement, key: string, isComposing = false) {
  element.dispatchEvent(
    new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }),
  );
}

it("chooses a same-title note by its path and inserts a duplicate section by keyboard", async () => {
  const { apply, dialog, load } = open({
    loadHeadings: async (path) =>
      path === beta
        ? [
            { label: "步骤", fragment: "#%E6%AD%A5%E9%AA%A4", level: 2, context: "第一部分" },
            { label: "步骤", fragment: "#%E6%AD%A5%E9%AA%A4-2", level: 2, context: "第二部分" },
          ]
        : [],
  });
  const search = dialog.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(document.activeElement).toBe(search);
  await setValue(search, "验收标题");
  expect(
    Array.from(dialog.querySelectorAll<HTMLElement>('[role="option"]')).map(
      (option) => option.title,
    ),
  ).toEqual([alpha, beta]);

  press(search, "ArrowDown");
  press(search, "Enter");
  await nextTick();
  expect(load).toHaveBeenCalledWith(beta);
  const sections = dialog.querySelector("select")!;
  await vi.waitFor(() => expect(document.activeElement).toBe(sections));
  await vi.waitFor(() => expect(sections.options[2]?.textContent).toContain("第二部分"));
  await setValue(sections, "#%E6%AD%A5%E9%AA%A4-2");
  expect(field(dialog, "显示文字").placeholder).toBe("步骤");
  button(dialog, "插入链接").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    "步骤",
    `../${encodeURIComponent("资料乙")}/${encodeURIComponent("清单 #.md")}#%E6%AD%A5%E9%AA%A4-2`,
  );
});

it("ignores superseded outline reads and keeps the whole-note choice after a failed read", async () => {
  let resolveAlpha!: (value: LinkPickerHeading[]) => void;
  const waiting = new Promise<LinkPickerHeading[]>((resolve) => {
    resolveAlpha = resolve;
  });
  const { apply, dialog } = open({
    loadHeadings: (path) =>
      path === alpha
        ? waiting
        : path === beta
          ? Promise.reject(new Error("offline"))
          : Promise.resolve([]),
  });
  choose(dialog, alpha);
  await nextTick();
  choose(dialog, beta);
  await vi.waitFor(() => expect(dialog.textContent).toContain("无法读取章节"));
  resolveAlpha([{ label: "过期章节", fragment: "#stale", level: 1 }]);
  await nextTick();
  expect(dialog.querySelector("select")?.textContent).toContain("整篇笔记");
  expect(dialog.querySelector("select")?.textContent).not.toContain("过期章节");
  await setValue(field(dialog, "显示文字"), "我的链接");
  button(dialog, "插入链接").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    "我的链接",
    `../${encodeURIComponent("资料乙")}/${encodeURIComponent("清单 #.md")}`,
  );
});

it("edits the current document top link and only accepts allowed manual destinations", async () => {
  const { apply, dialog } = open({ text: "返回开头", href: "#" });
  expect(dialog.querySelector("select")?.value).toBe("");
  expect(dialog.querySelector("select")?.textContent).toContain("文档开头");
  button(dialog, "保存链接").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("返回开头", "#");

  button(dialog, "输入链接").click();
  await nextTick();
  const address = field(dialog, "链接地址");
  await setValue(address, "javascript:alert(1)");
  expect(button(dialog, "保存链接").disabled).toBe(true);
  await setValue(address, "../%2e%2e/另一个工作区.md");
  expect(button(dialog, "保存链接").disabled).toBe(true);
  await setValue(address, "../../另一个工作区.md");
  button(dialog, "保存链接").click();
  expect(apply).toHaveBeenLastCalledWith("返回开头", "../../另一个工作区.md");
  await setValue(address, "https://example.invalid/guide");
  button(dialog, "保存链接").click();
  expect(apply).toHaveBeenLastCalledWith("返回开头", "https://example.invalid/guide");
});

it("uses only the current external document headings and focuses their selector", async () => {
  const sourcePath = String.raw`D:\手册\原稿.md`;
  const fragment = "#" + encodeURIComponent("验收");
  const pickAttachment = vi.fn(async () => null);
  const { apply, dialog, load } = open({
    sourcePath,
    loadHeadings: async () => [{ label: "验收", fragment, level: 2 }],
    pickAttachment,
  });
  const select = dialog.querySelector("select")!;
  expect(document.activeElement).toBe(select);
  expect(button(dialog, "本文章节").getAttribute("aria-pressed")).toBe("true");
  expect(dialog.querySelector('[role="combobox"],[role="listbox"]')).toBeNull();
  expect(button(dialog, "选择附件…").disabled).toBe(false);
  expect(select.textContent).toContain("文档开头");
  await vi.waitFor(() => expect(select.textContent).toContain("验收"));
  await setValue(select, fragment);
  button(dialog, "插入链接").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("验收", fragment);
  expect(load).toHaveBeenCalledExactlyOnceWith(sourcePath);
  expect(pickAttachment).not.toHaveBeenCalled();
});

const externalAttachment = {
  href: "assets/" + encodeURIComponent("复核 #100% (2).PDF"),
  label: "复核 #100% (2).PDF",
};

it.each(["保留所选说明", ""])(
  "external attachment selection only fills the URL and missing label (%s)",
  async (text) => {
    const pickAttachment = vi.fn(async () => externalAttachment);
    const { apply, dialog, load } = open({
      sourcePath: "D:/隔离/外部.markdown",
      text,
      pickAttachment,
    });
    expect(dialog.querySelector('[role="combobox"],[role="listbox"]')).toBeNull();
    const chooseAttachment = button(dialog, "选择附件…");
    chooseAttachment.focus();
    chooseAttachment.click();

    const address = await vi.waitFor(() => field(dialog, "链接地址"));
    expect(document.activeElement).toBe(address);
    expect(address.value).toBe(externalAttachment.href);
    expect(field(dialog, "显示文字").value).toBe(text || externalAttachment.label);
    expect(load).toHaveBeenCalledExactlyOnceWith("D:/隔离/外部.markdown");
    expect(pickAttachment).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();

    button(dialog, "插入链接").click();
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      text || externalAttachment.label,
      externalAttachment.href,
    );
  },
);

it.each(["cancelled", "superseded"])(
  "ignores an external attachment selection that was %s without changing existing text",
  async (result) => {
    let finish!: (value: typeof externalAttachment | null) => void;
    const waiting = new Promise<typeof externalAttachment | null>((resolve) => {
      finish = resolve;
    });
    const href = "./assets/existing.pdf";
    const { apply, dialog } = open({
      sourcePath: "D:/隔离/外部.md",
      text: "已有说明",
      href,
      pickAttachment: () => waiting,
    });
    const chooseAttachment = button(dialog, "选择附件…");
    chooseAttachment.focus();
    chooseAttachment.click();
    const address = field(dialog, "链接地址");
    const expected = result === "superseded" ? "./assets/updated.pdf" : href;
    if (result === "superseded") {
      await setValue(address, expected);
      address.focus();
    }
    finish(result === "cancelled" ? null : externalAttachment);
    await vi.waitFor(() => expect(chooseAttachment.disabled).toBe(false));
    expect(address.value).toBe(expected);
    expect(field(dialog, "显示文字").value).toBe("已有说明");
    expect(document.activeElement).toBe(result === "superseded" ? address : chooseAttachment);
    expect(apply).not.toHaveBeenCalled();
  },
);

it("refuses an out-of-scope path returned by the external attachment picker", async () => {
  const { dialog, apply } = open({
    sourcePath: "D:/隔离/外部.md",
    href: "./reference.pdf",
    text: "原说明",
    pickAttachment: async () => ({ href: "../outside.pdf", label: "越界" }),
  });
  button(dialog, "选择附件…").click();
  await vi.waitFor(() => expect(dialog.querySelector("[data-attachment-error]")).not.toBeNull());
  expect(field(dialog, "链接地址").value).toBe("./reference.pdf");
  expect(field(dialog, "显示文字").value).toBe("原说明");
  expect(apply).not.toHaveBeenCalled();
});

it("opens relative external addresses directly and validates their paths without loading headings", async () => {
  const href = "../资料/步骤%20%23.markdown#安装";
  const { apply, dialog, load } = open({
    sourcePath: "D:/测试/原稿.md",
    href,
    text: "看安装步骤",
  });
  expect(button(dialog, "输入链接").getAttribute("aria-pressed")).toBe("true");
  const address = field(dialog, "链接地址");
  expect(document.activeElement).toBe(address);
  expect(address.value).toBe(href);
  expect(load).not.toHaveBeenCalled();
  const save = button(dialog, "保存链接");
  for (const invalid of ["../cache/笔记.md", "C:/private.md", "../目标.md#%7f"]) {
    await setValue(address, invalid);
    expect(save.disabled).toBe(true);
    expect(address.getAttribute("aria-invalid")).toBe("true");
  }
  await setValue(address, href);
  save.click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("看安装步骤", href);
  expect(load).not.toHaveBeenCalled();
});

it("keeps named anchors as manual addresses and leaves IME confirmation to the input", async () => {
  const { apply, close, dialog } = open({ text: "命名区域", href: "#named-anchor" });
  const address = await vi.waitFor(() => field(dialog, "链接地址"));
  expect(address.value).toBe("#named-anchor");
  address.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  press(address, "Enter", true);
  dialog
    .querySelector("form")
    ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(apply).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  address.dispatchEvent(new Event("compositionend", { bubbles: true }));
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(close).toHaveBeenCalledTimes(1);
});

it("keeps the original address spelling when saving the same visual target", async () => {
  const href = "../资料甲/清单%20%23.md#%e6%ad%a5%e9%aa%a4";
  const { apply, dialog } = open({
    text: "验收步骤",
    href,
    loadHeadings: async () => [{ label: "步骤", fragment: "#%E6%AD%A5%E9%AA%A4", level: 1 }],
  });
  const save = button(dialog, "保存链接");
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  save.click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("验收步骤", href);
});

const attachment = {
  href: `../${encodeURIComponent("资料甲")}/${encodeURIComponent("图样 #.pdf")}`,
  label: "图样 #.pdf",
};

it.each(["已选文字", ""])(
  "fills a chosen attachment and only inserts on confirmation with display text %s",
  async (text) => {
    const pickAttachment = vi.fn(async () => attachment);
    const { apply, dialog } = open({ text, pickAttachment });
    button(dialog, "选择附件…").click();
    const address = await vi.waitFor(() => field(dialog, "链接地址"));
    expect(address.value).toBe(attachment.href);
    expect(document.activeElement).toBe(address);
    expect(field(dialog, "显示文字").value).toBe(text || attachment.label);
    expect(pickAttachment).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();

    button(dialog, "插入链接").click();
    expect(apply).toHaveBeenCalledExactlyOnceWith(text || attachment.label, attachment.href);
  },
);

it("blocks repeated selection and confirmation while pending and leaves both fields on cancellation", async () => {
  let finish!: (value: null) => void;
  const waiting = new Promise<null>((resolve) => {
    finish = resolve;
  });
  const pickAttachment = vi.fn(() => waiting);
  const original = "https://example.invalid/guide";
  const { apply, dialog } = open({ text: "已有标题", href: original, pickAttachment });
  const chooseAttachment = button(dialog, "选择附件…");
  chooseAttachment.focus();
  chooseAttachment.click();
  chooseAttachment.click();
  dialog
    .querySelector("form")
    ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await nextTick();
  expect(chooseAttachment.disabled).toBe(true);
  expect(button(dialog, "保存链接").disabled).toBe(true);
  expect(pickAttachment).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();

  finish(null);
  await vi.waitFor(() => expect(chooseAttachment.disabled).toBe(false));
  expect(document.activeElement).toBe(chooseAttachment);
  expect(field(dialog, "链接地址").value).toBe(original);
  expect(field(dialog, "显示文字").value).toBe("已有标题");
  expect(apply).not.toHaveBeenCalled();
});

it("keeps the current target with an inline selection error and allows retry", async () => {
  const pickAttachment = vi
    .fn(async () => attachment)
    .mockRejectedValueOnce({ message: "附件不在当前工作区" });
  const { apply, dialog } = open({ pickAttachment });
  const chooseAttachment = button(dialog, "选择附件…");
  chooseAttachment.click();
  await vi.waitFor(() =>
    expect(dialog.querySelector('[data-attachment-error][role="alert"]')?.textContent).toContain(
      "附件不在当前工作区",
    ),
  );
  expect(button(dialog, "笔记与章节").getAttribute("aria-pressed")).toBe("true");
  expect(apply).not.toHaveBeenCalled();

  chooseAttachment.click();
  const address = await vi.waitFor(() => field(dialog, "链接地址"));
  expect(address.value).toBe(attachment.href);
  expect(dialog.querySelector("[data-attachment-error]")).toBeNull();
  expect(pickAttachment).toHaveBeenCalledTimes(2);
  expect(apply).not.toHaveBeenCalled();
});

it("discards a delayed attachment if the target is edited meanwhile", async () => {
  let finish!: (value: typeof attachment) => void;
  const waiting = new Promise<typeof attachment>((resolve) => {
    finish = resolve;
  });
  const original = "https://example.invalid/guide";
  const { apply, dialog } = open({ href: original, pickAttachment: () => waiting });
  const chooseAttachment = button(dialog, "选择附件…");
  chooseAttachment.click();
  const address = field(dialog, "链接地址");
  await setValue(address, original + "/latest");
  address.focus();
  finish(attachment);

  await vi.waitFor(() => expect(chooseAttachment.disabled).toBe(false));
  expect(address.value).toBe(original + "/latest");
  expect(document.activeElement).toBe(address);
  expect(apply).not.toHaveBeenCalled();
});

it("does not reopen, apply or take focus after dismissal during a selection", async () => {
  let finish!: (value: typeof attachment) => void;
  const waiting = new Promise<typeof attachment>((resolve) => {
    finish = resolve;
  });
  const { apply, close, dialog } = open({ pickAttachment: () => waiting });
  button(dialog, "选择附件…").click();
  button(dialog, "取消").click();
  expect(close).toHaveBeenCalledOnce();
  app?.unmount();
  app = undefined;
  const editor = document.body.appendChild(document.createElement("textarea"));
  editor.focus();
  finish(attachment);
  await waiting;
  await nextTick();
  expect(document.querySelector("dialog[open]")).toBeNull();
  expect(document.activeElement).toBe(editor);
  expect(apply).not.toHaveBeenCalled();
});

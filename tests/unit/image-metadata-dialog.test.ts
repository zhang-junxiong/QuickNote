// @vitest-environment jsdom

import { createApp, h, nextTick, type App } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ImageMetadataDialog from "@/features/editor/ImageMetadataDialog.vue";
import type { ImageMetadataRequest } from "@/features/editor/editor-adapter";

const fields = { alt: "原替代文字", title: "原标题", path: "../assets/截图 #%.png" };
let app: App | undefined;
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  if (showModal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", showModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

function open(apply: ImageMetadataRequest["apply"]) {
  const host = document.body.appendChild(document.createElement("div"));
  const onClose = vi.fn();
  const request = { fields, apply, restoreFocus: () => true };
  app = createApp({ render: () => h(ImageMetadataDialog, { request, onClose }) });
  app.mount(host);
  const dialog = document.querySelector<HTMLDialogElement>(".image-metadata-dialog[open]")!;
  const form = dialog.querySelector("form")!;
  const [alt, title, path] = Array.from(form.querySelectorAll("input"));
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  const cancel = () => form.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
  return { dialog, form, alt: alt!, title: title!, path: path!, submit, cancel, onClose };
}

function update(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("路径被拒绝时保留已填写信息，修正后才应用并关闭", async () => {
  const apply = vi.fn<ImageMetadataRequest["apply"]>();
  apply.mockResolvedValueOnce("invalid-path").mockResolvedValueOnce("ok");
  const modal = open(apply);
  expect(modal.path.value).toBe(fields.path);
  update(modal.alt, "检查结果");
  update(modal.title, "第 2 张");
  update(modal.path, "../../越界.png");
  modal.submit();
  await vi.waitFor(() => expect(modal.dialog.querySelector('[role="alert"]')).not.toBeNull());
  expect(modal.onClose).not.toHaveBeenCalled();
  expect(modal.alt.value).toBe("检查结果");
  update(modal.path, "../assets/新截图 #%.png");
  modal.submit();
  await vi.waitFor(() => expect(modal.onClose).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls.at(-1)?.[0]).toEqual({
    alt: "检查结果",
    title: "第 2 张",
    path: "../assets/新截图 #%.png",
  });
});

it("输入法组字不提交，图片验证期间仅提交一次，取消会中断未完成请求", async () => {
  let complete!: (status: "ok") => void;
  const apply = vi.fn<ImageMetadataRequest["apply"]>(
    () => new Promise((resolve) => (complete = resolve)),
  );
  const modal = open(apply);
  modal.alt.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  modal.submit();
  expect(apply).not.toHaveBeenCalled();
  modal.alt.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  modal.submit();
  modal.submit();
  await nextTick();
  expect(modal.path.readOnly).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
  const signal = apply.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  modal.cancel();
  expect(signal?.aborted).toBe(true);
  expect(modal.onClose).toHaveBeenCalledTimes(1);
  complete("ok");
  await nextTick();
  expect(modal.onClose).toHaveBeenCalledTimes(1);
});

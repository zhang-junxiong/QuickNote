// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import CreateLinkedNoteDialog from "@/features/editor/CreateLinkedNoteDialog.vue";

let app: App | undefined;
const relativePath = "资料 #1/<img src=x>.markdown";

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function open() {
  const busy = ref(false);
  const error = ref("");
  const close = vi.fn();
  const confirm = vi.fn();
  app = createApp({
    render: () =>
      h(CreateLinkedNoteDialog, {
        busy: busy.value,
        error: error.value,
        relativePath,
        onClose: close,
        onConfirm: confirm,
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="创建链接目标"]')!;
  const button = (label: string) =>
    Array.from(dialog.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    )!;
  return { busy, button, close, confirm, dialog, error };
}

it("显示精确的相对路径文字，默认聚焦取消，显式确认后才发出创建请求", async () => {
  const { button, close, confirm, dialog } = open();
  await vi.waitFor(() => expect(document.activeElement).toBe(button("取消")));
  expect(dialog.querySelector(".linked-note-path")?.textContent).toBe(relativePath);
  expect(dialog.querySelector("img")).toBeNull();
  expect(confirm).not.toHaveBeenCalled();

  button("取消").click();
  expect(close).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  button("创建并打开").click();
  expect(confirm).toHaveBeenCalledOnce();
});

it("创建期间拦截 Escape、遮罩和关闭入口，失败后显示错误并允许重试或取消", async () => {
  const { busy, button, close, confirm, dialog, error } = open();
  busy.value = true;
  await nextTick();
  expect(button("取消").disabled).toBe(true);
  expect(button("正在创建…").disabled).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  dialog.parentElement?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  dialog.querySelector<HTMLButtonElement>('[aria-label="关闭"]')?.click();
  button("正在创建…").click();
  expect(close).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();

  busy.value = false;
  error.value = "目标文件已存在";
  await nextTick();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(error.value);
  expect(button("创建并打开").disabled).toBe(false);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(close).toHaveBeenCalledOnce();
});

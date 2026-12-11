// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import LazyDialog from "@/features/export/LazyDocumentExportDialog.vue";
const load = vi.hoisted(() => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release, mounts: 0 };
});
vi.mock("@/features/export/DocumentExportDialog.vue", async () => {
  await load.pending;
  return {
    default: () => {
      load.mounts++;
      return h("div", { class: "loaded-export" }, "ready");
    },
  };
});
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});
it("can close a pending export without mounting or auto-printing after loading finishes", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const close = vi.fn(() => {
    app?.unmount();
    app = undefined;
  });
  app = createApp({
    render: () =>
      h(LazyDialog, {
        note: {
          title: "合成",
          markdown: "正文",
          notePath: "a.md",
          workspaceId: "test",
          workspaceRoot: "D:/synthetic",
        },
        locked: false,
        print: true,
        onClose: close,
      }),
  });
  app.mount(host);
  await nextTick();
  expect(document.querySelector('[role="status"]')?.textContent).toContain("正在准备");
  document.querySelector<HTMLButtonElement>('[aria-label="关闭"]')!.click();
  expect(close).toHaveBeenCalledOnce();
  load.release();
  await import("@/features/export/DocumentExportDialog.vue");
  await nextTick();
  expect(load.mounts).toBe(0);
  expect(document.querySelector(".loaded-export")).toBeNull();
});

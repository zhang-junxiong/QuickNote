// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, type App } from "vue";
import LazyDialog from "@/features/export/LazyDocumentExportDialog.vue";
vi.mock("@/features/export/DocumentExportDialog.vue", () => {
  throw new Error("Synthetic chunk unavailable");
});
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});
it("shows a closable failure instead of opening an empty export or running a print", async () => {
  const close = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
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
        repeat: true,
        onClose: close,
      }),
  });
  app.mount(host);
  await vi.waitFor(() =>
    expect(document.querySelector('[role="status"]')?.textContent).toContain("无法加载导出组件"),
  );
  expect(
    [...document.querySelectorAll("button")].some(
      (button) => button.textContent?.trim() === "重试",
    ),
  ).toBe(true);
  document.querySelector<HTMLButtonElement>('[aria-label="关闭"]')!.click();
  expect(close).toHaveBeenCalledOnce();
});

// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, type App } from "vue";
import ReferenceSplit from "@/features/editor/ReferenceSplit.vue";

vi.mock("@/features/export/document-export", () => {
  throw new Error("Synthetic chunk unavailable");
});
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});
it("shows a reference loading error when the deferred document renderer fails", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  app = createApp({
    render: () =>
      h(ReferenceSplit, {
        open: true,
        document: { key: "a", title: "合成", markdown: "正文", notePath: "a.md" },
      }),
  });
  app.mount(host);
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy(),
  );
  expect(document.querySelector(".reference-error")).not.toBeNull();
});

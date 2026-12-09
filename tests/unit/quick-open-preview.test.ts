// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import QuickOpenDialog from "@/features/notes/QuickOpenDialog.vue";
import { quickOpenExcerpt } from "@/features/notes/quick-open";
import { noteService } from "@/services/note.service";
import type { NoteSummary } from "@/types/api";

const notes: NoteSummary[] = ["A", "B", "C"].map((folder) => ({
  relativePath: folder + "/周报.md",
  title: "周报",
  size: 99,
  pinned: false,
  modifiedAt: "2026-11-20T10:11:00+08:00",
  lastOpenedAt: null,
}));
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("方向键略过的文件不读取，切换工作区时丢弃迟到的正文", async () => {
  vi.useFakeTimers();
  let answer!: (value: string) => void;
  const read = vi
    .spyOn(noteService, "previewPrefix")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    )
    .mockResolvedValueOnce("另一个工作区的周报");
  const target = ref({ workspaceId: "a", root: "D:/a" });
  const shown = ref(true);
  app = createApp({
    render: () =>
      h(QuickOpenDialog, {
        open: shown.value,
        busy: false,
        notes,
        previewTarget: target.value,
      }),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const view = () => document.querySelector("#quick-open-preview")?.textContent;
  const key = () =>
    document
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await nextTick();
  key();
  await nextTick();
  key();
  await nextTick();
  await vi.advanceTimersByTimeAsync(180);
  expect(read).toHaveBeenCalledExactlyOnceWith("C/周报.md", "a", "D:/a");
  target.value = { workspaceId: "b", root: "D:/b" };
  await nextTick();
  await vi.advanceTimersByTimeAsync(180);
  expect(view()).toContain("另一个工作区的周报");
  expect(view()).toContain("修改于");
  expect(read).toHaveBeenLastCalledWith("C/周报.md", "b", "D:/b");
  answer("旧工作区正文");
  await nextTick();
  expect(view()).not.toContain("旧工作区");
  key();
  await nextTick();
  shown.value = false;
  await nextTick();
  await vi.advanceTimersByTimeAsync(180);
  expect(read).toHaveBeenCalledTimes(2);
});

it("摘要避开重复标题和 YAML，保留中文及完整 Unicode 字符", () => {
  expect(quickOpenExcerpt("---\ntags: 周报\n---\n# 周报\n\n本周测试\n全部通过\n下一阶段")).toBe(
    "本周测试 全部通过",
  );
  expect(quickOpenExcerpt("😀".repeat(152))).toBe("😀".repeat(150) + "…");
  expect(quickOpenExcerpt("")).toBe("");
});

// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { exportNote } from "@/features/export/export-note";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/services/ipc", () => ({ invokeCommand: invoke }));
vi.mock("@/features/editor/markdown/math-runtime", () => {
  throw new Error("Synthetic chunk unavailable");
});
it.each(["正文 $x^2$", "正文[^f]\n\n[^f]: $x^2$"])(
  "keeps failed formula loading from exporting %s",
  async (markdown) => {
    const note = {
      title: "合成",
      markdown,
      notePath: "a.md",
      workspaceId: "test",
      workspaceRoot: "D:/synthetic",
    };
    await expect(exportNote(note, "html")).rejects.toThrow("无法加载离线公式组件");
    expect(invoke).not.toHaveBeenCalled();
    expect(note.markdown).toBe(markdown);
    const { renderMathAsync } = await import("@/features/editor/markdown/math-render");
    expect(await renderMathAsync("x^2", false)).toBeNull();
  },
);

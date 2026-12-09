import { afterEach, expect, it, vi } from "vitest";
import {
  completeTask,
  incompleteTasks,
  matchesTask,
  readSavedTaskFilters,
  saveTaskFilters,
} from "@/features/notes/workspace-tasks";
import { dailyPreferences, dailyTarget, saveDailyPreferences } from "@/features/notes/daily-note";
import { useDailyCapture } from "@/features/quick-capture/daily-capture";
import { invokeCommand } from "@/services/ipc";
vi.mock("@/services/ipc", () => ({ invokeCommand: vi.fn() }));
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function storage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
}

it("reports real nested/ordered GFM tasks and exact CRLF line numbers, excluding examples, metadata, and completed boxes", () => {
  const s = [
    "---",
    "description: |",
    "  - [ ] metadata",
    "---",
    "1. [ ] 确认",
    "   - [ ] 嵌套",
    "- [x] done",
    "",
    "```md",
    "- [ ] example",
    "```",
    "",
    "$$",
    "- [ ] formula",
    "$$",
  ].join("\r\n");
  const tasks = incompleteTasks("日报/测试/笔记.md", s);
  expect(tasks.map((t) => [t.line, t.label])).toEqual([
    [5, "确认"],
    [6, "嵌套"],
  ]);
  expect(completeTask(tasks[1]!, s)).toBe(s.replace("[ ] 嵌套", "[x] 嵌套"));
  expect(() => completeTask(tasks[0]!, s + "!")).toThrow("刷新");
  expect(matchesTask(tasks[0]!, { folder: "日报", query: "笔记" })).toBe(true);
  expect(matchesTask(tasks[0]!, { folder: "日", query: "" })).toBe(false);
});
it("isolates saved views and daily folder preferences by workspace UUID", () => {
  storage();
  saveTaskFilters("A", [{ folder: "项目", query: "确认" }]);
  saveDailyPreferences("A", { folder: "日报", capture: true });
  expect(readSavedTaskFilters("A")).toHaveLength(1);
  expect(readSavedTaskFilters("B")).toEqual([]);
  expect(dailyPreferences("B")).toEqual({ folder: "", capture: false });
  expect(dailyTarget(new Date(2026, 11, 9, 0, 1)).markdown).toContain("日期：2026-12-09");
});
it("recovers the original day's capture across midnight and retries with the same identity, root and folder", async () => {
  storage();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 9, 23, 59));
  saveDailyPreferences("A", { folder: "日报", capture: true });
  const capture = useDailyCapture();
  expect(capture.enable("A", "C:/A")).toBe(true);
  capture.update("今天的工作");
  vi.setSystemTime(new Date(2026, 11, 10, 0, 2));
  saveDailyPreferences("A", { folder: "别处", capture: false });
  const other = useDailyCapture();
  expect(other.enable("A", "C:/relocated")).toBe(false);
  const restored = useDailyCapture();
  expect(restored.enable("A", "C:/A")).toBe(true);
  expect(restored.text.value).toBe("今天的工作");
  vi.mocked(invokeCommand).mockRejectedValueOnce(new Error("冲突")).mockResolvedValueOnce({});
  await expect(restored.save()).rejects.toThrow("冲突");
  expect(restored.text.value).toBe("今天的工作");
  await restored.save();
  expect(invokeCommand).toHaveBeenCalledTimes(2);
  expect(vi.mocked(invokeCommand).mock.calls[0]).toEqual(vi.mocked(invokeCommand).mock.calls[1]);
  expect(invokeCommand).toHaveBeenCalledWith("note_daily", {
    input: expect.objectContaining({
      workspaceId: "A",
      expectedWorkspaceRoot: "C:/A",
      folder: "日报",
      date: "2026-12-09",
      capture: expect.objectContaining({ text: "今天的工作", time: "23:59" }),
    }),
  });
  expect(restored.text.value).toBe("");
});

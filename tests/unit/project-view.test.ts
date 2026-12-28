import { afterEach, it, expect } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { readProjectViews, writeProjectViews } from "@/features/notes/project-views";
import { rowIndices } from "@/features/notes/row-window";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";

const sample = {
  name: "复测",
  paths: ["记录/结果.md"],
  active: "记录/结果.md",
  folder: "记录",
  query: "复测",
  options: { caseSensitive: false, regexp: false, wholeWord: false },
};
afterEach(() => localStorage.clear());
it("项目视图只保存当前工作区的相对路径和所选查询", () => {
  const full = { ...sample, content: "私有笔记正文", root: "C:/临时" };
  writeProjectViews("a", [full]);
  expect(readProjectViews("a")).toEqual([sample]);
  expect(readProjectViews("b")).toEqual([]);
  expect(JSON.stringify(localStorage)).not.toContain(full.content);
  for (const bad of ["../笔记.md", "C:/笔记.md", ".private/笔记.md", "~/.secret/结果.md"])
    expect(() => writeProjectViews("a", [{ ...sample, paths: [bad], active: bad }])).toThrow();
  expect(() => writeProjectViews("a", [{ ...sample, query: "token=example" }])).toThrow();
  expect(readProjectViews("a")).toEqual([sample]);
});
it("追加标签保留原有脏标签并忽略重复、缺失和其他工作区", () => {
  setActivePinia(createPinia());
  const session = useNoteSessionStore(),
    workspace = useWorkspaceStore();
  workspace.status = { configured: true, id: "a", exists: true, root: "C:/测试" };
  workspace.notes = [
    {
      title: "结果",
      relativePath: sample.active,
      size: 0,
      modifiedAt: null,
      pinned: false,
      lastOpenedAt: null,
    },
  ];
  session.openSessions = [
    {
      workspaceId: "a",
      key: "a::正文.md",
      title: "正文",
      path: "正文.md",
      active: true,
      dirty: true,
    },
  ];
  session.addViewTabs("b", sample.paths);
  expect(session.openSessions).toHaveLength(1);
  session.addViewTabs("a", [...sample.paths, ...sample.paths, "缺失.md"]);
  expect(session.openSessions.map((t) => t.path)).toEqual(["正文.md", sample.active]);
  expect(session.openSessions[0]?.dirty).toBe(true);
  expect(session.openSessions[1]?.deferred?.path).toBe(sample.active);
});
it("可见行窗口包含活动焦点、拖动源及首尾，不渲染全部 5000 行", () => {
  const first = rowIndices(5000, 0, 400, 34);
  expect(first[0]).toBe(0);
  expect(first.length).toBeLessThan(35);
  const last = rowIndices(5000, 5000 * 34 - 400, 400, 34, [4, 4, 11, -1, 5000]);
  expect(last.at(-1)).toBe(4999);
  expect(last.slice(0, 2)).toEqual([4, 11]);
  expect(new Set(last).size).toBe(last.length);
  expect(rowIndices(0, 0, 400, 34)).toEqual([]);
});

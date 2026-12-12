import { afterEach, it, expect } from "vitest";
import {
  chooseResumeMode,
  readResumeMode,
  saveSessionTabs,
  readSessionTabs,
  tabViewFromDisk,
  type ResumeTab,
} from "@/features/notes/workspace-resume";

afterEach(() => localStorage.clear());

function tab(path: string, active = false) {
  return {
    path,
    head: 77,
    top: 11,
    active,
    pinned: false,
    mode: "reading" as const,
    content: "私有正文",
    history: "不应恢复的撤销记录",
  };
}
it("默认关闭，按本机工作区身份隔离，主动关闭后立即清除", () => {
  const first = tab("项目/进展.md", true);
  const notes = new Set([first.path]);
  expect(readResumeMode("one")).toBe("off");
  saveSessionTabs("one", [first]);
  expect(localStorage.length).toBe(0);
  chooseResumeMode("one", "tabs");
  saveSessionTabs("one", [first]);
  const stored = readSessionTabs("one", notes);
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(localStorage)).not.toMatch(/私有正文|撤销记录/);
  chooseResumeMode("two", "tabs");
  expect(readSessionTabs("two", notes)).toEqual([]);
  expect(readSessionTabs("one", new Set())).toEqual([]);
  chooseResumeMode("one", "off");
  expect(JSON.stringify(localStorage)).not.toContain("进展");
});
it("拒绝相对越界、私有目录、外部路径、损坏或超长状态，限量时保留当前标签", () => {
  const id = "three";
  chooseResumeMode(id, "tabs");
  const list = [
    "../泄露.md",
    "C:/外部.md",
    ".quicknote/x.md",
    "/tmp/a.md",
    "x.txt",
    "a/.git/pass.md",
    "a\\b.md",
    "a.md\0.md",
    "1.markdown",
    "1.markdown",
  ];
  saveSessionTabs(
    id,
    list.map((p) => tab(p)),
  );
  expect(readSessionTabs(id, new Set(list)).map((t) => t.path)).toEqual(["1.markdown"]);
  const many = Array.from({ length: 69 }, (_, i) => tab(i + ".md", i === 66));
  saveSessionTabs(id, many);
  const known = new Set(many.map((t) => t.path));
  const data = readSessionTabs(id, known);
  expect(data).toHaveLength(48);
  expect(data.find((t) => t.active)?.path).toBe("66.md");
  chooseResumeMode(id, "last");
  saveSessionTabs(id, many);
  expect(readSessionTabs(id, known).map((t) => t.path)).toEqual(["66.md"]);
  localStorage.setItem("quicknote.session.v1." + id, "{");
  expect(readSessionTabs(id, known)).toEqual([]);
});
it("文档在关闭后被缩短，安全裁剪位置，不带回正文或撤销", () => {
  const t: ResumeTab = tab("A.md", true);
  const view = tabViewFromDisk(t, "标题\r\n");
  expect(view.reading).toBe(true);
  expect(view.position?.selection.main.head).toBe(3);
  expect(view.position?.history).toBeUndefined();
});

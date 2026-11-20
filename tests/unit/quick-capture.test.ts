import { describe, expect, it } from "vitest";
import {
  buildQuickNoteTitle,
  isValidQuickNoteTitle,
} from "@/features/quick-capture/quick-capture-model";

describe("快速记录文件名", () => {
  it("使用时间戳生成可读文件名", () => {
    const title = buildQuickNoteTitle(new Date(2026, 10, 20, 9, 5, 7));
    expect(title).toBe("快速记录 2026-11-20 09-05-07");
    expect(isValidQuickNoteTitle(title)).toBe(true);
  });

  it("不包含 Windows 非法文件名字符", () => {
    const title = buildQuickNoteTitle(new Date(2026, 0, 1, 23, 59, 59));
    expect(title).not.toMatch(/[<>:"/\\|?*]/);
  });

  it("不同秒生成不同文件名", () => {
    const first = buildQuickNoteTitle(new Date(2026, 10, 20, 9, 5, 7));
    const second = buildQuickNoteTitle(new Date(2026, 10, 20, 9, 5, 8));
    expect(first).not.toBe(second);
  });

  it("拒绝空标题与非法字符", () => {
    expect(isValidQuickNoteTitle("   ")).toBe(false);
    expect(isValidQuickNoteTitle("快速记录/2026")).toBe(false);
    expect(isValidQuickNoteTitle("快速记录:2026")).toBe(false);
  });
});

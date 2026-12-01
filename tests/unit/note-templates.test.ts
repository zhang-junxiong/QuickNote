import { expect, it } from "vitest";
import { builtinNoteTemplates, renderNoteTemplate } from "@/features/notes/note-templates";

const now = new Date(2026, 11, 1, 8, 3);

it("展开本地日期和时间，按 Markdown 的 UTF-16 偏移放置首个光标", () => {
  const template =
    "\uFEFF# {{title}}\r\n\r\n{{date}} {{time}}\r\n\r\n{{cursor}}请输入{{cursor}}\r\n";
  const heading = "# 雪山📝\n\n2026-12-01 08:03\n\n";
  expect(renderNoteTemplate(template, { title: "雪山📝", now })).toEqual({
    markdown: `${heading}请输入\n`,
    cursor: heading.length,
  });
});

it("未知变量和转义变量保留原文，标题里出现的变量不重复展开", () => {
  const template = "\\{{date}} {{clipboard}} {{date:YYYY}} {{broken {{title}}";
  expect(renderNoteTemplate(template, { title: "标题{{time}}", now })).toEqual({
    markdown: "{{date}} {{clipboard}} {{date:YYYY}} {{broken 标题{{time}}",
    cursor: null,
  });
});

it("与新建空白笔记共用标题默认值，保留仅写入光标标记的意图", () => {
  expect(renderNoteTemplate("{{cursor}}", { title: "默认", now })).toEqual({
    markdown: "# 默认\n\n",
    cursor: 6,
  });
});

it("限制展开后的 UTF-8 字节数", () => {
  const template = "{{title}}".repeat(45_000);
  expect(() => renderNoteTemplate(template, { title: "文".repeat(64), now })).toThrow("超过 8 MB");
});

it("内置模板有稳定 ID、实际 Markdown 和可继续填写的光标位置", () => {
  expect(builtinNoteTemplates.map(({ title }) => title)).toEqual([
    "每日工作计划",
    "会议纪要",
    "项目记录",
  ]);
  expect(new Set(builtinNoteTemplates.map(({ id }) => id)).size).toBe(builtinNoteTemplates.length);
  for (const template of builtinNoteTemplates) {
    const result = renderNoteTemplate(template.markdown, { title: template.title, now });
    expect(result.markdown).toMatch(/^# /);
    expect(result.markdown).not.toContain("{{");
    expect(result.cursor).toBeGreaterThan(0);
  }
});

import { invokeCommand } from "@/services/ipc";

interface NoteTemplate {
  id: string;
  title: string;
  markdown: string;
}

const maxNoteBytes = 8 * 1024 * 1024;

export interface CreatedFromTemplate {
  path: string;
  workspaceId: string;
  root: string;
  markdown: string;
  cursor: number;
}

export const builtinNoteTemplates: readonly NoteTemplate[] = [
  {
    id: "builtin:daily-plan",
    title: "每日工作计划",
    markdown: `# {{title}}

日期：{{date}}

## 今日任务

- [ ] {{cursor}}

## 已完成

-

## 待跟进

-
`,
  },
  {
    id: "builtin:meeting-minutes",
    title: "会议纪要",
    markdown: `# {{title}}

时间：{{date}} {{time}}
参会人：

## 议题

- {{cursor}}

## 决议

-

## 行动项

| 事项 | 负责人 | 截止日期 |
| --- | --- | --- |
|  |  |  |
`,
  },
  {
    id: "builtin:project-notes",
    title: "项目记录",
    markdown: `# {{title}}

日期：{{date}}

## 目标

{{cursor}}

## 进度

| 任务 | 状态 | 备注 |
| --- | --- | --- |
|  |  |  |

## 下一步

- [ ]
`,
  },
];

export const noteTemplateService = {
  list: () => invokeCommand<Array<{ path: string; title: string }>>("note_templates_list"),
  read: (path: string) => invokeCommand<string>("note_template_read", { path }),
  openFolder: () => invokeCommand<void>("note_templates_open_folder"),
};

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** Expand only the documented variables, preserving all other Markdown literally. */
export function renderNoteTemplate(text: string, { title, now }: { title: string; now: Date }) {
  const source = text.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
  const values = {
    title,
    date: `${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}`,
    time: `${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`,
  };
  let markdown = "";
  const append = (value: string) => {
    if (markdown.length + value.length > maxNoteBytes) {
      throw new Error("展开后的模板超过 8 MB，无法创建笔记");
    }
    markdown += value;
  };
  let cursor: number | null = null;
  let offset = 0;
  for (const match of source.matchAll(/(\\*)\{\{(title|date|time|cursor)\}\}/gu)) {
    const token = match[0];
    const escape = match[1]!;
    const name = match[2] as keyof typeof values | "cursor";
    const position = match.index!;
    append(source.slice(offset, position));
    if (escape.length % 2 === 1) {
      append(token.slice(1));
    } else {
      append(escape);
      if (name === "cursor") cursor ??= markdown.length;
      else append(values[name]);
    }
    offset = position + token.length;
  }
  append(source.slice(offset));
  if (!markdown.length) {
    append(`# ${title}\n\n`);
    if (cursor !== null) cursor = markdown.length;
  }
  if (new TextEncoder().encode(markdown).byteLength > maxNoteBytes) {
    throw new Error("展开后的模板超过 8 MB，无法创建笔记");
  }
  return { markdown, cursor };
}

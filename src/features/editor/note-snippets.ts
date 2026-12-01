import { invokeCommand } from "@/services/ipc";

export interface PreparedSnippet {
  markdown: string;
  fields: readonly SnippetField[];
  cursor: number;
  cursorAfterFields: number;
}

export interface SnippetField {
  number: number;
  from: number;
  to: number;
}

interface NoteSnippet {
  id: string;
  title: string;
  markdown: string;
  keywords: readonly string[];
}

export const builtinNoteSnippets: readonly NoteSnippet[] = [
  {
    id: "builtin:todo",
    title: "待办",
    markdown: "- [ ] {{1:待办事项}}{{cursor}}",
    keywords: ["todo", "checklist"],
  },
  {
    id: "builtin:action",
    title: "行动项",
    markdown: "- [ ] {{1:行动事项}}｜负责人：{{2:姓名}}｜截止：{{3:日期}}{{cursor}}",
    keywords: ["action", "follow-up"],
  },
  {
    id: "builtin:issue",
    title: "问题记录",
    markdown:
      "### {{1:问题标题}}\n\n- 现象：{{2:问题现象}}\n- 复现步骤：{{3:操作步骤}}\n- 处理结果：{{4:结果}}{{cursor}}",
    keywords: ["issue", "bug"],
  },
];

export const noteSnippetService = {
  list: () => invokeCommand<Array<{ path: string; title: string }>>("note_snippets_list"),
  read: (path: string) => invokeCommand<string>("note_snippet_read", { path }),
  openFolder: () => invokeCommand<void>("note_snippets_open_folder"),
};

const maxSnippetLength = 256 * 1024;
const maxFieldOccurrences = 128;
const tokenPattern = /(\\*)\{\{(title|date|time|selection|cursor|([1-9]\d?):([^{}\r\n]*))\}\}/gu;
const digits = (value: number) => String(value).padStart(2, "0");

export function snippetNoteTitle(path: string): string {
  return (
    path
      .split(/[/\\]/u)
      .at(-1)
      ?.replace(/\.(?:md|markdown)$/iu, "") || "未命名笔记"
  );
}

/** Keep expanded values literal, even when they contain snippet delimiters. */
export function renderNoteSnippet(
  text: string,
  { title, now, selection }: { title: string; now: Date; selection: string },
): PreparedSnippet {
  if (text.length > maxSnippetLength) throw new Error("片段太长，无法插入");
  const source = text.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
  const values: Record<string, string> = {
    title,
    selection,
    date: `${now.getFullYear()}-${digits(now.getMonth() + 1)}-${digits(now.getDate())}`,
    time: `${digits(now.getHours())}:${digits(now.getMinutes())}`,
  };
  let markdown = "";
  let offset = 0;
  const fields: SnippetField[] = [];
  let cursor: number | undefined;
  let cursorAfterFields: number | undefined;
  const append = (value: string) => {
    if (markdown.length + value.length > maxSnippetLength) {
      throw new Error("展开后的片段太长，无法插入");
    }
    markdown += value;
  };
  for (const match of source.matchAll(tokenPattern)) {
    const [token, escapes = "", name = "", number, initial = ""] = match;
    const position = match.index!;
    append(source.slice(offset, position));
    offset = position + token.length;
    if (escapes.length % 2) {
      append(token.slice(1));
      continue;
    }
    append(escapes);
    if (number) {
      if (fields.length === maxFieldOccurrences) throw new Error("片段中的跳转位置过多，无法插入");
      const fieldNumber = Number(number);
      // Adjacent mirrors would collapse to the same caret when emptied.
      if (fields.some((field) => field.number === fieldNumber && field.to === markdown.length)) {
        throw new Error(`编号 ${number} 的重复占位项之间需要分隔文字`);
      }
      fields.push({
        number: fieldNumber,
        from: markdown.length,
        to: markdown.length + initial.length,
      });
      append(initial);
    } else if (name === "cursor") {
      cursor ??= markdown.length;
      cursorAfterFields ??= fields.length;
    } else {
      append(values[name]!);
    }
  }
  append(source.slice(offset));
  if (!markdown.trim()) throw new Error("片段内容为空");
  return {
    markdown,
    fields,
    cursor: cursor ?? markdown.length,
    cursorAfterFields: cursorAfterFields ?? fields.length,
  };
}

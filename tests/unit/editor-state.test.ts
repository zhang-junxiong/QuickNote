import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { DEFAULT_HISTORY_DEPTH, createEditorState } from "@/features/editor/editor-adapter";

const SAMPLE = `# 标题

这是 **粗体**、*斜体* 与 \`行内代码\`。

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |

\`\`\`ts
const answer = 42;
\`\`\`
`;

describe("CodeMirror 6 正式适配器", () => {
  it("Markdown 源码往返零改写", () => {
    const state = createEditorState(SAMPLE);
    expect(state.doc.toString()).toBe(SAMPLE);
  });

  it("Markdown 语法树可解析", () => {
    const state = createEditorState(SAMPLE);
    expect(syntaxTree(state).length).toBeGreaterThan(0);
  });

  it("只读模式启用 readOnly facet", () => {
    const state = createEditorState(SAMPLE, { readOnly: true });
    expect(state.facet(EditorState.readOnly)).toBe(true);
  });

  it("撤销历史默认深度为 100", () => {
    expect(DEFAULT_HISTORY_DEPTH).toBe(100);
  });
});

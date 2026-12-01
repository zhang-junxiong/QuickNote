import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import { planFootnotePaste } from "@/features/editor/markdown/clipboard-footnotes";
import { scanFootnotes } from "@/features/editor/markdown/footnote-syntax";

function editor(doc: string, from = 0, to = from) {
  return EditorState.create({
    doc,
    selection: { anchor: to, head: from },
    extensions: [history()],
  });
}

function apply(state: EditorState, markdown: string, transform?: (markdown: string) => string) {
  const plan = planFootnotePaste(state, markdown, transform);
  expect(typeof plan).toBe("object");
  expect(plan).not.toBeNull();
  if (!plan || plan === "blocked") throw new Error("未生成脚注粘贴计划");
  return state.update(plan).state;
}

describe("paste rich footnote dependencies", () => {
  it("renames colliding and reserved names, appends definitions and keeps the caret at the pasted body", () => {
    const original = [
      "旧引用[^NOTE]，未解析[^note-copy]。",
      "前缀 替换内容 后缀",
      "    后续文档行",
      "",
      "[^NOTE]: 原始释义",
    ].join("\n");
    const body = "插入[^note-copy-3]，保留 `[^note]`、\\[^note] 和未定义[^note-copy-2]。";
    const from = original.indexOf("替换内容");
    let state = apply(
      editor(original, from, from + "替换内容".length),
      "插入[^note]，保留 `[^note]`、\\[^note] 和未定义[^note-copy-2]。\n\n[^note]: 新释义",
    );
    expect(state.doc.toString()).toBe(
      original.replace("替换内容", body) + "\n\n[^note-copy-3]: 新释义",
    );
    expect(state.selection.main.anchor).toBe(from + body.length);
    expect(scanFootnotes(state.doc.toString()).definitions.get("note")?.body).toBe("原始释义");
    expect(undo({ state, dispatch: (operation) => (state = operation.state) })).toBe(true);
    expect(state.doc.toString()).toBe(original);
  });

  it("keeps exact indentation while rewriting nested references, with deterministic duplicate labels", () => {
    const original = "旧引用[^a] 和悬空[^b]。\n\n[^a]: 原脚注";
    const incoming = [
      "导入[^A]。",
      "",
      "  [^A]:  首段 [^B]",
      "\t次段 [^B] `[^B]` \\[^B]",
      " \t",
      "    > 引用 [^B]",
      "",
      "[^B]: 次脚注",
      "[^b]: 重复定义还可引用 [^B]",
    ].join("\r\n");
    const next = apply(editor(original), incoming);
    expect(next.doc.toString()).toBe(
      [
        "导入[^A-copy]。" + original,
        "",
        "  [^A-copy]:  首段 [^B-copy]",
        "\t次段 [^B-copy] `[^B]` \\[^B]",
        " \t",
        "    > 引用 [^B-copy]",
        "",
        "[^B-copy]: 次脚注",
        "",
        "[^b-copy-2]: 重复定义还可引用 [^B-copy]",
      ].join("\n"),
    );
    const result = scanFootnotes(next.doc.toString());
    expect([...result.definitions.keys()]).toEqual(["a", "a-copy", "b-copy", "b-copy-2"]);
    expect(result.definitions.has("b")).toBe(false);
  });

  it("transforms the cleaned fragment and each deindented body before restoring raw prefixes", () => {
    const source = [
      "内容[^x] [正文](old/body.md)",
      "",
      "[^x]: 首行 [说明](old/chapter.md)",
      "    \t续行 ![图](old/plot.png)",
    ].join("\n");
    const transform = vi.fn((md: string) => md.replaceAll("old/", "new/"));
    const next = apply(editor(""), source, transform);
    expect(transform.mock.calls).toEqual([
      ["内容[^x] [正文](old/body.md)"],
      ["首行 [说明](old/chapter.md)\n\t续行 ![图](old/plot.png)"],
    ]);
    expect(next.doc.toString()).toBe(source.replaceAll("old/", "new/"));
    expect(next.selection.main.head).toBe("内容[^x] [正文](new/body.md)".length);
  });

  it("blocks unsafe targets and leaves snippets without bound footnotes to ordinary paste", () => {
    const clip = "导入[^x]。\n\n[^x]: 说明";
    const targets = [
      editor("正文\n\n```md\n末尾代码"),
      editor("正文\n\n$$\n未闭合公式"),
      editor("---\nname: test\n---\n正文", 7),
      editor("---\nname: test\n---", 18),
      editor("---\nname: test"),
      editor("`代码内`", 2),
      editor("[链接](path.md)", 8),
      EditorState.create({
        doc: "甲乙丙丁",
        selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]),
        extensions: [EditorState.allowMultipleSelections.of(true)],
      }),
      EditorState.create({ doc: "只读", extensions: [EditorState.readOnly.of(true)] }),
    ];
    for (const target of targets) expect(planFootnotePaste(target, clip)).toBe("blocked");
    expect(planFootnotePaste(editor("目标"), "悬空[^x]")).toBeNull();
    expect(planFootnotePaste(editor("目标"), "`[^x]`\n\n[^x]: 仅有未引用定义")).toBeNull();
  });
});

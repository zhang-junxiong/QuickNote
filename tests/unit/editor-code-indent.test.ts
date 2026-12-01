// @vitest-environment jsdom

import { undo } from "@codemirror/commands";
import { forceParsing, LanguageDescription, syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { prepareFencedCodeIndent } from "@/features/editor/markdown/code-fence-indent";

let view: EditorView;

afterEach(() => {
  view?.destroy();
  vi.restoreAllMocks();
});

function open(doc: string, anchor: number, head = anchor, readOnly = false) {
  view = new EditorView({
    state: createEditorState(doc, { readOnly }).update({
      selection: EditorSelection.single(anchor, head),
    }).state,
    parent: document.body,
  });
  // These commands depend on the outer Markdown tree being parsed.
  forceParsing(view, view.state.doc.length, 1000);
  expect(syntaxTree(view.state).length).toBe(view.state.doc.length);
  return view;
}

const js =
  '```js title="示例代码" linenos\nfunction greet() {\nconst text = "中文";\nreturn text;\n}\n```';

it("indents selected JS code using unselected context, preserves reverse selection and undoes once", async () => {
  const from = js.indexOf("const text");
  const to = js.indexOf("\nreturn");
  const editor = open(js, to, from);
  expect(await prepareFencedCodeIndent(editor, "selection")?.()).toBe(true);
  const next = editor.state.doc.toString();
  expect(next).toBe(js.replace("\nconst text", "\n  const text"));
  const { anchor, head } = editor.state.selection.main;
  expect(anchor).toBeGreaterThan(head);
  expect(next.slice(head, anchor)).toBe(js.slice(from, to));
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(js);
  expect(editor.state.selection.main.anchor).toBe(to);
  expect(editor.state.selection.main.head).toBe(from);
  expect(undo(editor)).toBe(false);
});

it.each([
  [
    "ts",
    "function show(item: string) {\nif (item) {\nreturn item;\n}\n}",
    "function show(item: string) {\n  if (item) {\n    return item;\n  }\n}",
  ],
  ["json", '{\n"rows": [\n1,\n2\n]\n}', '{\n  "rows": [\n    1,\n    2\n  ]\n}'],
  [
    "CSS",
    "@media screen {\na {\ncolor: red;\n}\n}",
    "@media screen {\n  a {\n    color: red;\n  }\n}",
  ],
])(
  "uses the %s grammar and keeps fence delimiters, info, and surrounding Markdown",
  async (info, before, after) => {
    const prefix = "# 前文\n\n~~~" + info + ' title="示例"\n';
    const suffix = "\n~~~~\n\n后文";
    const editor = open(prefix + before + suffix, prefix.indexOf("~~~"));
    expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
    expect(editor.state.doc.toString()).toBe(prefix + after + suffix);
    expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe(prefix + before + suffix);
    expect(undo(editor)).toBe(false);
  },
);

it("preserves nested list and quote prefixes and the Markdown fence's own indent", async () => {
  const doc =
    "\uFEFF---\n标题: 笔记\n---\n\n> 1. 父项\n>\n>      ```js\n>      if (ready) {\n>      go();\n>      }\n>      ```\n>\n> 2. 后项";
  const editor = open(doc, doc.indexOf("go();"));
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc.replace("\n>      go();", "\n>        go();"));
});

it("keeps three space Markdown padding and whitespace in a multiline template literal", async () => {
  const doc =
    "   ```js\n   function greet() {\n   const text = `你好\n    必须保留\n   `;\n   return text;\n   }\n   ```";
  const editor = open(doc, doc.indexOf("return"));
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
  expect(editor.state.doc.toString()).toBe(
    doc
      .replace("\n   const text", "\n     const text")
      .replace("\n   return text", "\n     return text"),
  );
});

it("compensates for missing Markdown padding without confusing it with source indentation", async () => {
  const doc = "  ```js\nif (ready) {\n run();\n}\n  ```";
  const editor = open(doc, doc.indexOf("run();"));
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc.replace("\n run();", "\n    run();"));
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(true);
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(doc);
  expect(undo(editor)).toBe(false);
});

it("declines a tab straddling the Markdown fence indentation boundary", async () => {
  const doc = "  ```js\n  function run() {\n\tgo();\n  }\n  ```";
  const editor = open(doc, doc.indexOf("go();"));
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(false);
  expect(editor.state.doc.toString()).toBe(doc);
});

it("declines noneditable views and transaction filters that alter the checked operation", async () => {
  const editor = open(js, js.indexOf("const text"));
  const alter = EditorState.transactionFilter.of((transaction) =>
    transaction.isUserEvent("input.codeIndent")
      ? [transaction, { changes: { from: js.length, insert: "\n后文" } }]
      : transaction,
  );
  editor.dispatch({ effects: StateEffect.appendConfig.of(alter) });
  expect(await prepareFencedCodeIndent(editor, "block")?.()).toBe(false);
  expect(editor.state.doc.toString()).toBe(js);
  expect(undo(editor)).toBe(false);
  editor.dispatch({ effects: StateEffect.appendConfig.of(EditorView.editable.of(false)) });
  expect(prepareFencedCodeIndent(editor, "block")).toBeNull();
});

it("does not edit the first unselected line when selection ends at its start", async () => {
  const from = js.indexOf("const text");
  const end = js.indexOf("return");
  const editor = open(js, from, end);
  expect(await prepareFencedCodeIndent(editor, "selection")?.()).toBe(true);
  expect(editor.state.doc.toString()).toBe(js.replace("\nconst text", "\n  const text"));
});

it.each(["", "plain", "python", "yaml", "mermaid", "made-up-json"])(
  "declines language without a supported unambiguous indent grammar (%j)",
  (tag) => {
    const doc = `\`\`\`${tag}\nif (ready) {\ngo();\n}\n\`\`\``;
    const editor = open(doc, doc.indexOf("go"));
    expect(prepareFencedCodeIndent(editor, "block")).toBeNull();
    expect(editor.state.doc.toString()).toBe(doc);
  },
);

it("declines Markdown prose, marker lines for selection, cross-block selections, readonly and IME", () => {
  const doc = `# 说明\n\n${js}\n\n后文`;
  const editor = open(doc, 1);
  expect(prepareFencedCodeIndent(editor, "block")).toBeNull();
  editor.dispatch({ selection: { anchor: doc.indexOf("```js") } });
  expect(prepareFencedCodeIndent(editor, "selection")).toBeNull();
  editor.dispatch({ selection: { anchor: doc.indexOf("const text"), head: doc.length } });
  expect(prepareFencedCodeIndent(editor, "block")).toBeNull();
  editor.dispatch({ selection: { anchor: doc.indexOf("const text") } });
  vi.spyOn(editor, "compositionStarted", "get").mockReturnValue(true);
  expect(prepareFencedCodeIndent(editor, "block")).toBeNull();
  editor.destroy();
  expect(
    prepareFencedCodeIndent(open(doc, doc.indexOf("const text"), undefined, true), "block"),
  ).toBeNull();
});

it("rechecks selection and host permission after the grammar loads", async () => {
  const info = "jsx";
  const doc = js.replace("```js", `\`\`\`${info}`);
  const editor = open(doc, doc.indexOf("const text"));
  const grammar = LanguageDescription.matchLanguageName(languages, info, false)!;
  const actualSupport = await grammar.load();
  const savedSupport = grammar.support;
  grammar.support = undefined;
  let resolve!: (input: typeof actualSupport) => void;
  vi.spyOn(grammar, "load").mockReturnValue(
    new Promise((ready) => {
      resolve = ready;
    }),
  );
  try {
    const apply = prepareFencedCodeIndent(editor, "block")!;
    const pending = apply();
    editor.dispatch({ selection: { anchor: 0 } });
    resolve(actualSupport);
    expect(await pending).toBe(false);
    expect(editor.state.doc.toString()).toBe(doc);
    expect(undo(editor)).toBe(false);
    expect(await prepareFencedCodeIndent(editor, "block")?.(() => false)).toBe(false);
  } finally {
    grammar.support = savedSupport;
  }
});

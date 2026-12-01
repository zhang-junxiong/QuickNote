import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import {
  tableLinkAtSelection,
  tableLinkReferenceKeyAtSelection,
} from "@/features/editor/markdown/link-picker-edit";
import { findLinkAt, referenceKey } from "@/features/editor/markdown/link-utils";
import {
  referenceDefinitionByTableKey,
  referenceDefinitionForLink,
} from "@/features/editor/markdown/reference-link-target";

function open(doc: string) {
  return EditorState.create({ doc, extensions: [markdown()] });
}

function bodyTarget(state: EditorState, text: string) {
  const link = findLinkAt(state, state.doc.toString().indexOf(text) + 1);
  return link && referenceDefinitionForLink(state, link);
}

it("resolves full, collapsed and shortcut references to the first URL source range", () => {
  const source = [
    "[说明][Index Review]、[index review][]、[INDEX REVIEW]",
    "",
    '[index   review]: <../%E7%AC%94%E8%AE%B0.md#%E4%B8%AD> "保留标题"',
    "[INDEX REVIEW]: https://example.test/duplicate",
  ].join("\n");
  const state = open(source);
  const href = "../%E7%AC%94%E8%AE%B0.md#%E4%B8%AD";
  const expected = { from: source.indexOf(href), to: source.indexOf(href) + href.length };
  for (const text of ["[说明]", "[index review][]", "[INDEX REVIEW]"])
    expect(bodyTarget(state, text)).toEqual(expected);
});

it("ignores YAML, code, math and footnotes while mapping the actual definition URL", () => {
  const source = [
    "---",
    "title: 例",
    "[known]: yaml-hidden.md",
    "---",
    "",
    "```md",
    "[known]: fence-hidden.md",
    "```",
    "",
    "    [known]: code-hidden.md",
    "",
    "$$",
    "[known]: math-hidden.md",
    "$$",
    "",
    "[^known]: note-only.md",
    "",
    "> [known]:",
    ">   actual.md#章节",
  ].join("\n");
  const state = open(source);
  const href = "actual.md#章节";
  expect(
    referenceDefinitionByTableKey(state, "KNOWN", "actual.md#" + encodeURIComponent("章节")),
  ).toEqual({
    from: source.indexOf(href),
    to: source.indexOf(href) + href.length,
  });
  expect(referenceDefinitionByTableKey(state, "^KNOWN", "note-only.md")).toBeNull();
});

it("rejects direct, undefined and stale link occurrences", () => {
  const source = "[direct](#where) and [reference][match] and [missing]\n\n[match]: #where";
  const state = open(source);
  expect(bodyTarget(state, "[direct]")).toBeNull();
  expect(bodyTarget(state, "[missing]")).toBeNull();
  const link = findLinkAt(state, source.indexOf("reference"))!;
  expect(referenceDefinitionForLink(state, { ...link, url: "#stale" })).toBeNull();
  expect(referenceDefinitionForLink(state, { ...link, from: link.from - 1 })).toBeNull();
  const changed = open(source.replace("[reference]", "[older----]"));
  expect(referenceDefinitionForLink(changed, link)).toBeNull();
});

it("selects exact raw table labels even where body key escapes converge, and binds to the current href", () => {
  const source = [
    "[查看][A©B]",
    "",
    "[A&copy;B]: one.md",
    "[A©B]: two.md",
    "[a&copy;b]: duplicate.md",
  ].join("\n");
  const state = open(source);
  const key = "A&COPY;B";
  const expected = { from: source.indexOf("one.md"), to: source.indexOf("one.md") + 6 };
  expect(referenceDefinitionByTableKey(state, key, "one.md")).toEqual(expected);
  expect(referenceDefinitionByTableKey(state, key, "duplicate.md")).toBeNull();
  expect(referenceDefinitionByTableKey(state, "A©B", "two.md")).toMatchObject({
    from: source.indexOf("two.md"),
  });
  expect(bodyTarget(state, "[查看]")).toEqual(expected);
});

it("reads a table-draft reference key only for a selected complete link, not a matching direct href", () => {
  const value = "第一行\n[直接](same.md) [查看][a&copy;b] [缺失] 后文";
  const references = new Map([[referenceKey("A©B"), "same.md"]]);
  const inside = value.indexOf("查看");
  const exact = { start: inside, end: inside + 2, direction: "backward" } as const;
  expect(tableLinkReferenceKeyAtSelection(value, exact, references)).toBe("A&COPY;B");
  expect(tableLinkAtSelection(value, exact, references)).toBe("same.md");
  const direct = {
    start: value.indexOf("直接"),
    end: value.indexOf("直接"),
    direction: "none",
  } as const;
  expect(tableLinkReferenceKeyAtSelection(value, direct, references)).toBeNull();
  expect(
    tableLinkReferenceKeyAtSelection(value, { ...exact, end: value.length }, references),
  ).toBeNull();
  expect(
    tableLinkReferenceKeyAtSelection(
      "`[查看][a&copy;b]`",
      { start: 2, end: 2, direction: "none" },
      references,
    ),
  ).toBeNull();
});

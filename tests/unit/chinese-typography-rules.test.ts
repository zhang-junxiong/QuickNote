import { expect, it } from "vitest";
import {
  chineseTypographyEdits,
  type ChineseTypographyAction,
} from "@/features/editor/markdown/chinese-typography-rules";

function transform(source: string, action: ChineseTypographyAction): string {
  return chineseTypographyEdits(source, [{ from: 0, to: source.length }], action)
    .reverse()
    .reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), source);
}

it("inserts only Han/Latin or Han/ASCII-digit spacing and does not normalize existing whitespace", () => {
  const source = "中文ABC123汉字 A\t中\r\nB文４日8天，吉🙂O月；词\u00a0GPT";
  const expected = "中文 ABC123 汉字 A\t中\r\nB 文４日 8 天，吉🙂O 月；词\u00a0GPT";
  expect(transform(source, "spacing")).toBe(expected);
  expect(chineseTypographyEdits(expected, [{ from: 0, to: expected.length }], "spacing")).toEqual(
    [],
  );
});

it("keeps exact UTF-16 coordinates for rare Han and attached accents and variation selectors", () => {
  const rare = "𰻞\u{E0100}";
  const decomposed = "Cafe\u0301";
  const source = `A${rare}${decomposed}中文1️⃣巴`;
  const second = 1 + rare.length;
  const endOfAccent = second + decomposed.length;
  expect(chineseTypographyEdits(source, [{ from: 0, to: source.length }], "spacing")).toEqual([
    { from: 1, to: 1, insert: " " },
    { from: second, to: second, insert: " " },
    { from: endOfAccent, to: endOfAccent, insert: " " },
  ]);
  expect(transform(source, "spacing")).toBe(`A ${rare} ${decomposed} 中文1️⃣巴`);
});

it("does not insert at scope edges or around a partially selected Unicode cluster", () => {
  const source = "中Cafe\u0301汉𰻞A";
  const hanAt = source.indexOf("汉");
  const rareAt = source.indexOf("𰻞");
  expect(chineseTypographyEdits(source, [{ from: 0, to: hanAt - 1 }], "spacing")).toEqual([
    { from: 1, to: 1, insert: " " },
  ]);
  const cut = "中e\u0301";
  expect(chineseTypographyEdits(cut, [{ from: 0, to: 2 }], "spacing")).toEqual([]);
  expect(
    chineseTypographyEdits(
      source,
      [
        { from: 0, to: 1 },
        { from: 1, to: hanAt },
        { from: hanAt, to: rareAt + 1 },
        { from: rareAt + 1, to: source.length },
      ],
      "spacing",
    ),
  ).toEqual([]);
  expect(chineseTypographyEdits(source, [{ from: 1, to: hanAt + 1 }], "spacing")).toEqual([
    { from: hanAt, to: hanAt, insert: " " },
  ]);
});

it("converts truly nested pairs at exact positions and preserves existing corner quotes", () => {
  const source = "😄他说“中文‘内部’结束”，还有「旧格式『保持』」和‘第二项’。";
  const actual = "😄他说「中文『内部』结束」，还有「旧格式『保持』」和『第二项』。";
  expect(transform(source, "quotes")).toBe(actual);
  expect(transform(actual, "quotes")).toBe(actual);
  expect(
    chineseTypographyEdits(source, [{ from: 0, to: source.length }], "quotes").map(
      ({ from }) => from,
    ),
  ).toEqual([
    source.indexOf("“"),
    source.indexOf("‘"),
    source.indexOf("’"),
    source.indexOf("”"),
    source.lastIndexOf("‘"),
    source.lastIndexOf("’"),
  ]);
});

it("preserves unmatched and crossing pairs while allowing independent balanced groups", () => {
  const source = "‘孤立。 “坏 ‘交叉” 文本’。 「旧 ‘可以’ 引用」，“完好”。结尾“未配对";
  expect(transform(source, "quotes")).toBe(
    "‘孤立。 “坏 ‘交叉” 文本’。 「旧 『可以』 引用」，「完好」。结尾“未配对",
  );
  expect(transform("‘新『旧’待』", "quotes")).toBe("‘新『旧’待』");
});

it("never pairs quotes across prose spans or edits across a selection edge", () => {
  const source = "前“选中‘里’节点”后";
  const open = source.indexOf("“");
  const innerOpen = source.indexOf("‘");
  const innerClose = source.indexOf("’");
  const end = source.indexOf("”") + 1;
  expect(chineseTypographyEdits(source, [{ from: open + 1, to: end - 1 }], "quotes")).toEqual([
    { from: innerOpen, to: innerOpen + 1, insert: "『" },
    { from: innerClose, to: innerClose + 1, insert: "』" },
  ]);
  expect(
    chineseTypographyEdits(
      source,
      [
        { from: open, to: innerClose },
        { from: innerClose, to: end },
      ],
      "quotes",
    ),
  ).toEqual([]);
});

it("keeps contractions, marks in decomposed names, leading abbreviations and stray apostrophes", () => {
  const source =
    "I can’t tell “I’m with ‘O’Brien’s É\u0301lan’s ’90s drafts’ today”; teachers’ lounge.";
  const expected =
    "I can’t tell 「I’m with 『O’Brien’s É\u0301lan’s ’90s drafts』 today」; teachers’ lounge.";
  expect(transform(source, "quotes")).toBe(expected);
  const partial = "中文‘O’Brien’结束";
  expect(
    chineseTypographyEdits(partial, [{ from: 2, to: partial.indexOf("’") + 1 }], "quotes"),
  ).toEqual([]);
});

it("preserves ambiguous English possessives without suppressing ordinary single-quote pairs", () => {
  const source =
    "“Check ‘students’ notes’ first.” Then ‘tests’ pass. ‘James’ reported the dogs’ barking.";
  expect(transform(source, "quotes")).toBe(
    "「Check ‘students’ notes’ first.」 Then 『tests』 pass. ‘James’ reported the dogs’ barking.",
  );
  const nearby = "‘students’ notes’";
  expect(
    chineseTypographyEdits(nearby, [{ from: 0, to: nearby.indexOf("’") + 1 }], "quotes"),
  ).toEqual([]);
  expect(transform("‘tests’ are useful", "quotes")).toBe("『tests』 are useful");
});

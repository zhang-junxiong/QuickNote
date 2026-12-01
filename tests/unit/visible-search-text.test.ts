import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import {
  visibleSearchDocument,
  type VisibleSearchDocument,
} from "@/features/editor/markdown/visible-search-text";

function open(source: string) {
  return visibleSearchDocument(EditorState.create({ doc: source }));
}

function locate(document: VisibleSearchDocument, query: string) {
  const from = document.text.toString().indexOf(query);
  return from < 0 ? null : document.mapMatch(from, from + query.length);
}

it("maps prose across hidden Markdown styles without suggesting a destructive replace", () => {
  const source = "跨**格*式*测**文本";
  const visible = open(source);
  const match = locate(visible, "跨格式测文本");
  expect(visible.text.toString()).toBe("跨格式测文本");
  expect(match).toMatchObject({ from: 0, to: source.length, replaceable: false, context: "body" });
  expect(match?.parts.map(({ from, to }) => source.slice(from, to))).toEqual([
    "跨",
    "格",
    "式",
    "测",
    "文本",
  ]);
  expect(visible.selectionText(0, source.length)).toBe("跨格式测文本");
  expect(locate(visible, "式")?.replaceable).toBe(true);
});

it("searches rendered link labels and bare URLs, keeps unresolved link text literal, and hides destinations", () => {
  const source = [
    "前[显示**名**称](https://private.example/direct)后 [另一个][参考] [未定义]",
    "",
    "[参考]: https://private.example/reference",
    "",
    "<https://public.example/visible>",
  ].join("\n");
  const visible = open(source);
  expect(visible.text.toString()).toBe(
    "前显示名称后 另一个 [未定义]\nhttps://public.example/visible",
  );
  const match = locate(visible, "显示名称");
  expect(match?.parts.map(({ from, to }) => source.slice(from, to))).toEqual(["显示", "名", "称"]);
  expect(match?.replaceable).toBe(false);
  expect(locate(visible, "private.example")).toBeNull();
  expect(locate(visible, "[未定义]")?.replaceable).toBe(true);
});

it("maps encoded Unicode entities as whole atoms, and rebuilds projected prefill from only one block", () => {
  const source = "甲 &amp; \\* &#128062; &NotEqualTilde; 乙\n\n次段";
  const visible = open(source);
  expect(visible.text.toString()).toBe("甲 & * 🐾 ≂̸ 乙\n次段");
  const ampersand = locate(visible, "&");
  expect(ampersand?.replaceable).toBe(true);
  expect(source.slice(ampersand?.from, ampersand?.to)).toBe("&amp;");
  expect(locate(visible, "*")?.replaceable).toBe(false);
  const emoji = locate(visible, "🐾")!;
  expect(source.slice(emoji.from, emoji.to)).toBe("&#128062;");
  expect(visible.mapMatch(emoji.visibleFrom, emoji.visibleTo - 1)).toBeNull();
  expect(visible.selectionText(emoji.from + 1, emoji.to)).toBeNull();
  expect(locate(visible, "≂")).toBeNull();
  expect(visible.selectionText(0, source.indexOf("\n"))).toBe("甲 & * 🐾 ≂̸ 乙");
  expect(visible.selectionText(0, source.length)).toBeNull();
  expect(locate(visible, "乙\n次段")).toBeNull();
});

it("keeps top-level table cells independent and maps structural pipes, style and line breaks", () => {
  const source = [
    "| 左 | 右 |",
    "| --- | --- |",
    "| 跨**格式**表格 \\| 续<br />行 | 另格 |",
    "| `一\\|二` | $公式内容$ 实际文字 |",
  ].join("\n");
  const visible = open(source);
  const text = visible.text.toString();
  expect(text).toContain("跨格式表格 | 续\n行");
  expect(text).toContain("一|二");
  expect(text).toContain("实际文字");
  expect(text).not.toContain("公式内容");
  const match = locate(visible, "跨格式表格");
  expect(match).toMatchObject({ context: "table", replaceable: false });
  expect(match?.parts.map(({ from, to }) => source.slice(from, to))).toEqual([
    "跨",
    "格式",
    "表格",
  ]);
  const pipe = locate(visible, "|")!;
  expect(pipe.replaceable).toBe(false);
  expect(source.slice(pipe.from, pipe.to)).toBe("\\|");
  const br = locate(visible, "续\n行")!;
  expect(br.replaceable).toBe(false);
  expect(source.slice(br.from, br.to)).toBe("续<br />行");
  expect(locate(visible, "行\n另格")).toBeNull();
});

it("finds literal code body and body prose while skipping structural shells and non-text previews", () => {
  const source = [
    "---",
    "title: 不搜文档头",
    "---",
    "",
    "# 可见标题 ##",
    "",
    "> 引用第一句",
    "> 延续句",
    "",
    "- [x] 可见任务",
    "",
    "```shell",
    "**代码字面**",
    "```",
    "",
    "<!-- 隐藏 -->",
    "",
    "左 $公式字面$ 右",
  ].join("\n");
  const visible = open(source);
  expect(visible.text.toString()).toContain("可见标题\n引用第一句\n延续句\n可见任务\n**代码字面**");
  expect(locate(visible, "代码字面")?.context).toBe("literal");
  for (const hidden of ["不搜文档头", "shell", "隐藏", "公式字面", "[x]", "左 \n 右"])
    expect(locate(visible, hidden)).toBeNull();
});

it("keeps one offset structure for an unchanged document and caps selection prefill", () => {
  const state = EditorState.create({ doc: "字".repeat(110) });
  const search = visibleSearchDocument(state);
  expect(visibleSearchDocument(state.update({ selection: { anchor: 1 } }).state)).toBe(search);
  expect(search.selectionText(0, 100)).toBe("字".repeat(100));
  expect(search.selectionText(0, 101)).toBeNull();
});

it("resolves a raw table reference after structural pipe decoding, and masks its href", () => {
  const source = [
    "| 左 | 右 |",
    "| --- | --- |",
    "| [标签][带\\|线] | 文本 |",
    "",
    "[带|线]: https://hidden.example/target",
  ].join("\n");
  const visible = open(source);
  expect(visible.text.toString()).toBe("左\n右\n标签\n文本");
  const match = locate(visible, "标签")!;
  expect(source.slice(match.from, match.to)).toBe("标签");
  expect(match.replaceable).toBe(true);
  expect(locate(visible, "带|线")).toBeNull();
  expect(locate(visible, "hidden.example")).toBeNull();
});

it("keeps literal inline/code URLs find-only without disabling ordinary neighboring prose", () => {
  const visible = open("前缀 `a*字` 单独甲。 https://example.test/link 单独乙");
  expect(locate(visible, "a*字")?.replaceable).toBe(false);
  expect(locate(visible, "example.test")?.replaceable).toBe(false);
  expect(locate(visible, "单独甲")?.replaceable).toBe(true);
  expect(locate(visible, "单独乙")?.replaceable).toBe(true);
});

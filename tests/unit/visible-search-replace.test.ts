import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { createEditorState } from "@/features/editor/editor-adapter";
import { prepareVisibleSearchReplacements } from "@/features/editor/markdown/visible-search-replace";
import { visibleSearchDocument } from "@/features/editor/markdown/visible-search-text";

function hits(state: EditorState, text: string) {
  const document = visibleSearchDocument(state);
  const source = document.text.toString();
  const found = [];
  for (let pos = source.indexOf(text); pos >= 0; pos = source.indexOf(text, pos + text.length)) {
    const match = document.mapMatch(pos, pos + text.length);
    if (match) found.push(match);
  }
  return found;
}

describe("可见文字替换规划", () => {
  it("在正文、嵌套样式和链接文字中替换，保留结构、目标和标题", () => {
    const source = '正文旧名和***旧名***，以及[链接旧名](../旧名.md "旧名")。';
    const state = createEditorState(source);
    const matches = hits(state, "旧名");
    expect(matches).toHaveLength(3);
    const plan = prepareVisibleSearchReplacements(state, matches, "新*名");
    expect(plan?.count).toBe(3);
    expect(plan?.nextState.doc.toString()).toBe(
      '正文新\\*名和***新\\*名***，以及[链接新\\*名](../旧名.md "旧名")。',
    );
    expect(plan?.changes.apply(state.doc).eq(plan.nextState.doc)).toBe(true);
    expect(state.doc.toString()).toBe(source);
    expect(plan?.wrapBefore).toBe(matches[0]?.visibleFrom);
    expect(plan?.resume).toBe(
      visibleSearchDocument(plan!.nextState).text.toString().lastIndexOf("新*名") + 3,
    );
  });

  it("替换完整实体，且替换成相同的可见字符不改写实体", () => {
    const state = createEditorState("甲 &amp; 乙");
    const matches = hits(state, "&");
    expect(matches).toHaveLength(1);
    expect(prepareVisibleSearchReplacements(state, matches, "&")?.changes.empty).toBe(true);
    const plan = prepareVisibleSearchReplacements(state, matches, "和");
    expect(plan?.nextState.doc.toString()).toBe("甲 和 乙");
  });

  it("可见表格文字中的管道和 Markdown 符号安全往返", () => {
    const source = "| 名称 | 状态 |\n| --- | :--- |\n| 待替换 | 保持 |";
    const state = createEditorState(source);
    const matches = hits(state, "待替换");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.context).toBe("table");
    const plan = prepareVisibleSearchReplacements(state, matches, "左|右*");
    expect(plan?.nextState.doc.toString()).toBe(source.replace("待替换", "左\\|右\\*"));
    expect(hits(plan!.nextState, "左|右*")).toHaveLength(1);
  });

  it("一批含跨格式、不可写代码或可能改变语法的匹配时不提交任何结果", () => {
    const source = "普通旧名、例**旧**名和 `旧名`。";
    const state = createEditorState(source);
    const matches = hits(state, "旧名");
    expect(matches).toHaveLength(3);
    expect(prepareVisibleSearchReplacements(state, matches, "新名")).toBeNull();
    expect(prepareVisibleSearchReplacements(state, matches.slice(1, 2), "新名")).toBeNull();
    expect(prepareVisibleSearchReplacements(state, matches.slice(2), "新名")).toBeNull();
    expect(state.doc.toString()).toBe(source);

    const style = createEditorState("**强调**");
    expect(prepareVisibleSearchReplacements(style, hits(style, "强调"), "")).toBeNull();
    const ordinary = createEditorState("普通旧名。");
    expect(
      prepareVisibleSearchReplacements(
        ordinary,
        hits(ordinary, "旧名"),
        "",
      )?.nextState.doc.toString(),
    ).toBe("普通。");
  });

  it("拒绝异常位置、只读文档、成批过量以及多行插入", () => {
    const state = createEditorState("文本😀中的旧名");
    const matches = hits(state, "旧名");
    expect(prepareVisibleSearchReplacements(state, [], "新名")).toBeNull();
    expect(prepareVisibleSearchReplacements(state, matches, "新\n名")).toBeNull();
    expect(
      prepareVisibleSearchReplacements(state, matches, "x".repeat(1024 * 1024 + 1)),
    ).toBeNull();
    expect(
      prepareVisibleSearchReplacements(
        state,
        Array.from({ length: 10_001 }, () => matches[0]!),
        "新名",
      ),
    ).toBeNull();
    expect(
      prepareVisibleSearchReplacements(state, [{ ...matches[0]!, from: 0 }], "新名"),
    ).toBeNull();
    expect(prepareVisibleSearchReplacements(state, hits(state, "\ud83d"), "x")).toBeNull();
    const readOnly = EditorState.create({ doc: "旧名", extensions: EditorState.readOnly.of(true) });
    expect(prepareVisibleSearchReplacements(readOnly, hits(readOnly, "旧名"), "新名")).toBeNull();
  });
});

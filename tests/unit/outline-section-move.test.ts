import { describe, expect, it } from "vitest";
import { documentAnchorPosition, documentHeadings } from "@/features/notes/document-outline";
import {
  outlineSectionSiblings,
  planOutlineSectionMove,
  type OutlineSectionMove,
} from "@/features/notes/outline-section-move";

function apply(markdown: string, request: OutlineSectionMove) {
  const plan = planOutlineSectionMove(markdown, request);
  expect(plan.status).toBe("ok");
  if (plan.status !== "ok") throw new Error(plan.status);
  const source = markdown.replace(/\r\n?/g, "\n");
  return { ...plan, markdown: source.slice(0, plan.from) + plan.insert + source.slice(plan.to) };
}

describe("移动大纲章节", () => {
  it("非相邻章节上移保留文档头、Setext、完整子章节与原有空白分隔", () => {
    const preamble = "\uFEFF---\ntitle: 测试\n---\n\n前言\n\n";
    const first = '# 第一\n\n## 子章节\n\n<a id="稳定"></a>\n\n第一末尾  ';
    const second = "第二\n====\n\n[查看子章节](#子章节)\n\n| 名称 |\n| --- |\n| 值 |";
    const third = "  # 第三\n\n```md\n# 示例\n```";
    const firstGap = "\n \t\n\n";
    const secondGap = "\n\n";
    const tail = "\n\n ";
    const original = preamble + first + firstGap + second + secondGap + third + tail;
    const headings = documentHeadings(original);
    const firstPosition = headings.find(({ text }) => text === "第一")!.position;
    const thirdPosition = headings.find(({ text }) => text === "第三")!.position;
    const plan = apply(original.replaceAll("\n", "\r\n"), {
      source: thirdPosition,
      target: firstPosition,
      placement: "before",
    });
    expect(plan.markdown).toBe(preamble + third + firstGap + first + secondGap + second + tail);
    expect(plan.movedPosition).toBe(documentHeadings(plan.markdown)[0]?.position);
    expect(plan.mapPosition(original.indexOf("第一末尾"))).toBe(plan.markdown.indexOf("第一末尾"));
    expect(plan.mapPosition(original.indexOf("前言"))).toBe(original.indexOf("前言"));
    for (const name of ["第一", "子章节", "稳定", "第三"]) {
      expect(documentAnchorPosition(plan.markdown, name)).toBe(
        plan.mapPosition(documentAnchorPosition(original, name)!),
      );
    }
  });

  it("只列同一父标题下的同级兄弟，嵌套引用标题和公式不作为边界", () => {
    const original = [
      "# 父章节",
      "",
      "## 首节",
      "",
      "> ## 引用标题",
      "",
      "$$",
      "## 公式行",
      "$$",
      "",
      "##",
      "",
      "空标题的正文",
      "",
      "## 尾节",
      "",
      "# 另一父章节",
      "",
      "## 不同父级",
    ].join("\n");
    const start = original.indexOf("## 首节");
    const end = original.indexOf("## 尾节");
    const blank = original.indexOf("\n##\n") + 1;
    const other = original.indexOf("## 不同父级");
    const list = outlineSectionSiblings(original);
    expect(list.get(start)).toEqual([start, end]);
    expect(list.get(end)).toEqual([start, end]);
    expect(list.get(other)).toEqual([other]);
    expect(list.has(blank)).toBe(false);
    expect(list.has(original.indexOf("## 引用标题"))).toBe(false);
    expect(list.has(original.indexOf("## 公式行"))).toBe(false);
    expect(
      planOutlineSectionMove(original, { source: start, target: other, placement: "after" }),
    ).toEqual({
      status: "invalid",
    });
    expect(
      planOutlineSectionMove(original, { source: blank, target: end, placement: "after" }),
    ).toEqual({
      status: "invalid",
    });

    const plan = apply(original, { source: start, target: end, placement: "after" });
    expect(plan.markdown).toContain("##\n\n空标题的正文\n\n## 尾节\n\n## 首节");
    expect(plan.markdown).toContain("> ## 引用标题\n\n$$\n## 公式行\n$$\n\n# 另一父章节");
  });

  it.each([
    ["同名子标题", "### 小节\n\n甲", "### 小节\n\n乙"],
    ["重复具名锚点", '<a id="重复"></a>\n\n甲', '<a id="重复"></a>\n\n乙'],
    ["同名引用定义", '[浏览]: 甲.md "甲"', '[浏览]: 乙.md "乙"'],
    ["同名脚注定义", "[^来源]: 原始说明", "[^来源]: 不同说明"],
  ])("交换章节会改变%s所指内容时拒绝移动", (_reason, first, second) => {
    const original = `# 第一\n\n${first}\n\n# 第二\n\n${second}\n`;
    expect(
      planOutlineSectionMove(original, {
        source: 0,
        target: original.indexOf("# 第二"),
        placement: "after",
      }),
    ).toEqual({ status: "links-changed" });
  });

  it("不移动已在目标位置的章节，也不让末尾未闭合围栏吞掉其他章节", () => {
    const original = "# 第一\n\n正文\n\n# 第二\n\n```md\n示例";
    const second = original.indexOf("# 第二");
    expect(
      planOutlineSectionMove(original, { source: 0, target: second, placement: "before" }),
    ).toEqual({
      status: "invalid",
    });
    expect(
      planOutlineSectionMove(original, { source: second, target: 0, placement: "before" }),
    ).toEqual({
      status: "would-change-markdown",
    });
  });
});

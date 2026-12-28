import { expect, it } from "vitest";
import { evidenceRange, questionBytes, questionByteLimit } from "@/features/ai/evidence-visit";
import { assembleBrief } from "@/features/ai/brief";
import type { BriefPlan } from "@/services/ai.service";

it("使用编辑器的换行和 UTF-16 位置定位当前证据，旧行号无效时拒绝", () => {
  const s = "标题\r\n😀例子\r\n只看此行\r\n尾段";
  const r = evidenceRange(s, 2, 3, "此行")!;
  expect(s.replaceAll("\r\n", "\n").slice(r.from, r.to)).toBe("此行");
  expect(evidenceRange(s, 2, 3, "不存在")?.text).toBe("😀例子");
  expect(evidenceRange(s, 0, 1, "标题")).toBeNull();
  expect(evidenceRange(s, 3, 99, "此行")).toBeNull();
});
it("查询字节上限和 Rust 一致", () => {
  expect(questionBytes("甲".repeat(682) + "ab")).toBe(questionByteLimit);
  expect(questionBytes("甲".repeat(683))).toBeGreaterThan(questionByteLimit);
});
const plan: BriefPlan = {
  revision: "1",
  sources: [
    { path: "资料/测试 1.md", revision: "2", lastLine: 2, excerpt: "结论\n未验证", partial: true },
    { path: "资料/其他.md", revision: "3", lastLine: 1, excerpt: "第二份", partial: false },
  ],
};
it("汇总引用只能来自本机清单，模型生成的 Markdown 不作为可执行链接", () => {
  const local = assembleBrief("复测", plan, []);
  expect(local).toContain("未验证");
  expect(local).toContain("部分摘录");
  const finding = { category: "记录事实" as const, text: "[外链](abc)", sources: [1] };
  const answer = assembleBrief("结果", plan, [finding]);
  expect(answer).toContain(
    "[来源 1](" + encodeURIComponent("资料") + "/" + encodeURIComponent("测试 1.md") + ")",
  );
  expect(answer).not.toContain("[外链](abc)");
  expect(() => assembleBrief("结果", plan, [{ ...finding, sources: [3] }])).toThrow();
});

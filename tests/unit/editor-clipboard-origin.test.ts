// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  clipboardLocalImage,
  clipboardReferencesUsed,
  readClipboardOrigin,
  rebaseClipboardMarkdown,
  withClipboardOrigin,
} from "@/features/editor/markdown/clipboard-origin";

const source = { workspaceId: "workspace-1", notePath: "资料/来源 & 附件.md" };
const target = { workspaceId: "workspace-1", notePath: "项目/深层/目标.md" };
const parent = "../../%E8%B5%84%E6%96%99";

describe("workspace-relative rich clipboard origin", () => {
  it("adds only the same workspace's relative origin while preserving the visible HTML", () => {
    const markup = '<p><a href="手册.md">资料</a></p>';
    const wrapped = withClipboardOrigin(markup, source);
    expect(wrapped).toContain(markup);
    expect(
      readClipboardOrigin(`<meta charset=utf-8><!--StartFragment-->${wrapped}`, document),
    ).toEqual(source);
    expect(withClipboardOrigin(markup, { ...source, notePath: "D:/私人/来源.md" })).toBe(markup);
    expect(readClipboardOrigin(wrapped + "<p>其它应用内容</p>", document)).toBeNull();
    expect(readClipboardOrigin(wrapped + wrapped, document)).toBeNull();
    expect(
      readClipboardOrigin(wrapped.replace("workspace-1", "with/control"), document),
    ).toBeNull();
  });

  it("rebases actual note and image paths with encoded names and preserves literal and external destinations", () => {
    const original = [
      "[文档](手册%20%23A.markdown#定位)",
      "![本地图](./图%20%23A%25.png)",
      "[站点](https://example.com/路径#定位) [本篇](#章节)",
      "`[代码](同名.md)`",
    ].join("\n");
    expect(rebaseClipboardMarkdown(original, source, target)).toBe(
      [
        `[文档](${parent}/%E6%89%8B%E5%86%8C%20%23A.markdown#定位)`,
        `![本地图](${parent}/%E5%9B%BE%20%23A%25.png)`,
        "[站点](https://example.com/路径#定位) [本篇](#章节)",
        "`[代码](同名.md)`",
      ].join("\n"),
    );
    expect(rebaseClipboardMarkdown(original, source, { ...target, workspaceId: "other" })).toBe(
      original,
    );
    expect(rebaseClipboardMarkdown(original, null, target)).toBe(original);
    expect(rebaseClipboardMarkdown(original, source, source)).toBe(original);
  });

  it("copies only used references and binds their destinations when pasted into another note", () => {
    const markdown = "**[路线][去向]** ![图][] [路线] `[其它]`";
    const references = {
      去向: { href: "guide%20%23.md#章节", title: '路线 "一"' },
      图: { href: "photo%20%23.png", title: "" },
      路线: { href: "https://example.com/check", title: "" },
      其它: { href: "draft.md", title: "" },
    };
    const used = clipboardReferencesUsed(markdown, references);
    expect(Object.keys(used)).toEqual(["去向", "图", "路线"]);
    expect(rebaseClipboardMarkdown(markdown, source, target, used)).toBe(
      `**[路线](<${parent}/guide%20%23.md#章节> "路线 &quot;一&quot;")** ![图](<${parent}/photo%20%23.png>) [路线](<https://example.com/check>) \`[其它]\``,
    );
    expect(rebaseClipboardMarkdown(markdown, source, source, used)).toBe(markdown);
  });

  it("keeps a pipe inside a chapter fragment within its table cell", () => {
    const markdown =
      "围绕表格\n\n| 链接 | 说明 |\n| --- | --- |\n| [章节](guide.md#A\\|B) | 保留 |";
    expect(rebaseClipboardMarkdown(markdown, source, target)).toBe(
      markdown.replace("guide.md#A\\|B", `${parent}/guide.md#A%7CB`),
    );
  });

  it("does not hydrate a reference with invalid control characters in the title", () => {
    const markdown = "[说明][REF]";
    const reference = { href: "guide.md", title: "带\u0007响铃\u0000的标题" };
    expect(rebaseClipboardMarkdown(markdown, source, target, { REF: reference })).toBe(markdown);
    expect(
      rebaseClipboardMarkdown(markdown, source, target, {
        REF: { ...reference, title: "真的\n换行" },
      }),
    ).toBe(`[说明](<${parent}/guide.md> "真的&#10;换行")`);
  });

  it("allows only local asset reference destinations in the validated source workspace", () => {
    expect(clipboardLocalImage("../公共/图%20%23.png", source)).toBe(true);
    expect(clipboardLocalImage("图.png?mode=1#part", source)).toBe(true);
    for (const path of [
      "https://example.com/image.png",
      "file:///D:/image.png",
      "../../image.png",
      "../.quicknote/image.png",
      "%2Froot/image.png",
      "something\\image.png",
      "\u0000.png",
    ]) {
      expect(clipboardLocalImage(path, source)).toBe(false);
    }
  });
});

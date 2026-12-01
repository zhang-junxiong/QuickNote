import { describe, expect, it } from "vitest";
import {
  formatLinkPickerAttachment,
  formatLinkPickerTarget,
  isLinkPickerHref,
  linkPickerHeadings,
  linkPickerLocalTarget,
} from "@/features/editor/link-picker-target";
import { decodeDocumentFragment, documentAnchorPosition } from "@/features/notes/document-outline";
import { resolveWorkspaceAttachmentLink } from "@/features/editor/markdown/link-utils";

describe("workspace link picker targets", () => {
  it("round trips Chinese, spaces, literal percent, hash and parentheses in a relative filename", () => {
    const from = "Inbox/测试.md";
    const target = "项目/安装 #100% (2).markdown";
    const fragment = "#" + encodeURIComponent("同名-2");
    const href = formatLinkPickerTarget(from, target, fragment);
    expect(href).toBe(
      "../%E9%A1%B9%E7%9B%AE/%E5%AE%89%E8%A3%85%20%23100%25%20%282%29.markdown" + fragment,
    );
    expect(linkPickerLocalTarget(from, href!)).toEqual({ path: target, fragment });
    expect(formatLinkPickerTarget(from, from, null)).toBe("#");
    expect(formatLinkPickerTarget(from, from, fragment)).toBe(fragment);
  });

  it("accepts ordinary outbound Markdown addresses and rejects unsupported path syntax", () => {
    const from = "Inbox/a.md";
    for (const href of [
      "../%2e%2e/outside.md",
      "../../outside.pdf",
      "../../.git/outside.md",
      "../%2eGit/private.md",
      "../.quicknote-wiki/page.md",
      "D:/note.md",
      "/note.md",
      "file:///safe.md",
      "#%zz",
      "#%00",
      "javascript:alert(1)",
      "note.md\n#section",
      "../%2fother.md",
      "../笔记#%zz",
    ]) {
      expect(isLinkPickerHref(from, href), href).toBe(false);
    }
    for (const href of [
      "#",
      "#标题",
      "../笔记.md#章节",
      "../笔记#章节",
      "../../outside.md",
      "../../outside#章节",
      "https://example.invalid/a%20b",
      "mailto:test@example.invalid",
    ]) {
      expect(isLinkPickerHref(from, href), href).toBe(true);
    }
    expect(formatLinkPickerTarget(from, "../outside.md", null)).toBeNull();
    expect(linkPickerLocalTarget(from, "../../outside.md#section")).toBeNull();
  });

  it("allows a manually entered relative attachment link without treating it as a note", () => {
    const from = "Inbox/a.md";
    const href = "../资料/A%23B%20清单.PDF";
    expect(isLinkPickerHref(from, href)).toBe(true);
    expect(linkPickerLocalTarget(from, href)).toBeNull();
    expect(isLinkPickerHref("D:/Inbox/a.md", href)).toBe(false);
    expect(isLinkPickerHref(from, href + "#page=2")).toBe(false);
    expect(isLinkPickerHref(from, "../资料/run.exe")).toBe(false);
  });

  it("formats a picked file as a relative hyperlink with its original filename as label", () => {
    const source = "Inbox/项目/说明.md";
    const target = "附件/报告 #100% (2).PDF";
    const result = formatLinkPickerAttachment(source, target);
    expect(result).toEqual({
      href: "../../%E9%99%84%E4%BB%B6/%E6%8A%A5%E5%91%8A%20%23100%25%20%282%29.PDF",
      label: "报告 #100% (2).PDF",
    });
    expect(resolveWorkspaceAttachmentLink(source, result!.href)).toEqual({ relativePath: target });
    expect(formatLinkPickerAttachment(source, "Inbox/项目/图.png")?.href).toBe("%E5%9B%BE.png");
    for (const invalid of ["../out.pdf", "D:/out.pdf", ".quicknote/内部.pdf", "附件/脚本.exe"]) {
      expect(formatLinkPickerAttachment(source, invalid), invalid).toBeNull();
    }
  });

  it("labels repeated headings with context and targets the same exact offsets as link navigation", () => {
    const source = "# 甲\n\n## **检查**\n\n```md\n# 检查\n```\n\n# 乙\n\n## 检查\n";
    const matches = linkPickerHeadings(source).filter((heading) => heading.label === "检查");
    expect(matches).toEqual([
      {
        label: "检查",
        fragment: "#" + encodeURIComponent("检查-1"),
        level: 2,
        context: "甲 › 第 1 处",
      },
      {
        label: "检查",
        fragment: "#" + encodeURIComponent("检查-2"),
        level: 2,
        context: "乙 › 第 2 处",
      },
    ]);
    const second = decodeDocumentFragment(matches[1]!.fragment.slice(1))!;
    expect(documentAnchorPosition(source, second)).toBe(source.lastIndexOf("## 检查"));
  });
});

describe("external link picker targets", () => {
  it.each([
    "D:/Docs/Examples/原稿.markdown",
    String.raw`\\server\share\Docs\原稿.md`,
    "/docs/原稿.md",
  ])("formats only the current external document %s as a local selection", (source) => {
    const href = "#" + encodeURIComponent("验收-2");
    expect(linkPickerLocalTarget(source, "#验收-2")).toEqual({ path: source, fragment: href });
    expect(linkPickerLocalTarget(source, "#")).toEqual({ path: source, fragment: "#" });
    expect(formatLinkPickerTarget(source, source, "#验收-2")).toBe(href);
    expect(formatLinkPickerTarget(source, source, null)).toBe("#");
    expect(formatLinkPickerTarget(source, "D:/Docs/其他.md", null)).toBeNull();
    expect(formatLinkPickerTarget(source, source, "#%7f")).toBeNull();
    expect(linkPickerLocalTarget(source, "../目标%20%23.markdown#段落")).toBeNull();
  });

  it("accepts safe web URLs, external note links and document-relative attachments", () => {
    const source = String.raw`D:\Docs\Examples\原稿.md`;
    for (const href of [
      "#",
      "#验收",
      "../目标%20%23.markdown#%E6%AE%B5%E8%90%BD",
      "../文档/目标#",
      "./cache#段落",
      "./%E9%99%84%E4%BB%B6/%E5%A4%8D%E6%A0%B8%20%23100%25.PDF",
      "音频/测试.wav",
      "https://example.invalid/path?q=1",
      "mailto:test@example.invalid",
    ]) {
      expect(isLinkPickerHref(source, href), href).toBe(true);
    }
    for (const href of [
      "D:/Docs/目标.md",
      "/目标.md",
      "//server/share/目标.md",
      String.raw`\\server\share\目标.md`,
      "file:///D:/Docs/目标.md",
      "data:text/html,hello",
      "javascript:alert(1)",
      "../.git/目标.md",
      "../%2EQuickNote/目标.md",
      "../cAcHe/目标.md",
      "../target/目标.md",
      "../%2E%2E/目标.md",
      "../笔记%2F目标.md",
      "../CON.md",
      "../目标.md:alias",
      "../目标.md #段落",
      "../目标.md#%ff",
      "../目标.md#%7f",
      "../目标.md#%zz",
      "#%00",
      "#%C2%85",
      "../附件.pdf",
      "附件/../回退.pdf",
      "附件/%2e%2e/回退.pdf",
      "附件%2f内部.pdf",
      "报告%ZZ.pdf",
      "报告.pdf#页码",
      "报告.pdf?页码=1",
    ]) {
      expect(isLinkPickerHref(source, href), href).toBe(false);
    }
  });
});

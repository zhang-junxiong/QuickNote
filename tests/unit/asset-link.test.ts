import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import {
  buildAssetUrl,
  isRelativeAssetReference,
  noteDirectory,
  relativeAssetFromWorkspace,
} from "@/features/editor/markdown/asset-url";
import { findLinkAt, isSafeExternalUrl } from "@/features/editor/markdown/link-utils";

describe("图片资源路径", () => {
  it("允许工作区内父级相对路径", () => {
    expect(isRelativeAssetReference("../assets/images/demo.png")).toBe(true);
    expect(isRelativeAssetReference("assets/images/demo.png")).toBe(true);
    expect(isRelativeAssetReference("../../a.png")).toBe(true);
  });

  it("拒绝绝对路径、协议 URL、反斜杠和空路径", () => {
    for (const value of [
      "",
      "C:/Windows/a.png",
      "/etc/a.png",
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "assets\\images\\a.png",
      "a//b.png",
      "./a.png",
    ]) {
      expect(isRelativeAssetReference(value)).toBe(false);
    }
  });

  it("生成带笔记上下文的协议 URL", () => {
    const url = buildAssetUrl("Inbox/note.md", "../assets/images/图 片.png");
    expect(url).toContain("note=Inbox%2Fnote.md");
    expect(url).toContain("src=..%2Fassets%2Fimages%2F");
  });

  it("从工作区路径计算笔记相对路径", () => {
    expect(relativeAssetFromWorkspace("Inbox/note.md", "assets/images/a.png")).toBe(
      "../assets/images/a.png",
    );
    expect(relativeAssetFromWorkspace("note.md", "assets/images/a.png")).toBe(
      "assets/images/a.png",
    );
    expect(relativeAssetFromWorkspace("工作/子/note.md", "assets/images/a.png")).toBe(
      "../../assets/images/a.png",
    );
    expect(noteDirectory("工作/子/note.md")).toBe("工作/子");
  });
});

describe("链接安全与提取", () => {
  it("只允许 http/https/mailto", () => {
    expect(isSafeExternalUrl("https://example.com/a")).toBe(true);
    expect(isSafeExternalUrl("http://example.com")).toBe(true);
    expect(isSafeExternalUrl("mailto:test@example.com")).toBe(true);
    for (const value of [
      "javascript:alert(1)",
      "file:///C:/Windows/win.ini",
      "data:text/html,x",
      "vbscript:msgbox(1)",
      "/relative/path",
      "not a url",
    ]) {
      expect(isSafeExternalUrl(value)).toBe(false);
    }
  });

  it("从语法树提取内联链接", () => {
    const text = '前文 [QuickNote](https://example.com/a "标题") 后文\n';
    const state = EditorState.create({
      doc: text,
      selection: { anchor: text.indexOf("QuickNote") },
      extensions: [markdown({ extensions: [GFM] })],
    });
    const link = findLinkAt(state, text.indexOf("QuickNote"));
    expect(link).not.toBeNull();
    expect(link?.url).toBe("https://example.com/a");
    expect(state.sliceDoc(link!.from, link!.to)).toContain("[QuickNote]");
  });

  it("图片语法不会被当作链接", () => {
    const text = "![图](https://example.com/a.png)\n";
    const state = EditorState.create({
      doc: text,
      extensions: [markdown({ extensions: [GFM] })],
    });
    expect(findLinkAt(state, 2)).toBeNull();
  });
});

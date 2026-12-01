import { describe, expect, it } from "vitest";
import { resolveWikiLink, wikiDocumentPath } from "@/features/wiki/wiki-links";

describe("Wiki Markdown links", () => {
  const page = wikiDocumentPath("资料", "topics/主要内容.md");

  it("opens percent-encoded sources and child Wiki summaries relative to the workspace", () => {
    expect(resolveWikiLink(page, "../../笔记%20%23.md#正文")).toEqual({
      kind: "note",
      relativePath: "资料/笔记 #.md",
    });
    expect(resolveWikiLink(page, "../../子目录/.quicknote-wiki/OVERVIEW.md")).toEqual({
      kind: "wiki",
      sourceRoot: "资料/子目录",
      document: "OVERVIEW.md",
    });
  });

  it("rejects protocols, path escapes, and private Wiki files", () => {
    const invalid = [
      "https://example.test/note.md",
      "//server/path.md",
      "C%3A/outside.md",
      "../../../../outside.md",
      "../../../%2e%2e/outside.md",
      "../../nested%2Foutside.md",
      "../../nested%5Coutside.md",
      "../../private%00.md",
      "../../../.quicknote/credentials.md",
      "../Metadata/versions/overview.md",
    ];
    for (const href of invalid) expect(resolveWikiLink(page, href)).toBeUndefined();
  });
});

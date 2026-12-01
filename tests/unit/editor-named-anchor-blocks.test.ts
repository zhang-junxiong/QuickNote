// @vitest-environment jsdom

import { expect, it } from "vitest";
import { renderExportDocument } from "@/features/export/document-export";
import {
  decodeDocumentFragment,
  documentAnchorPosition,
  documentHeadingAnchors,
} from "@/features/notes/document-outline";

it("finds multiline anchors at the opening tag with Unicode and CRLF offsets", () => {
  const source = [
    "# 前文",
    "",
    '  <A title="引号里的 > name=假位置" id="真实 &amp; 位置" name="别名">',
    "  </A>",
    "",
    "## 别名",
  ].join("\n");
  const crlf = source.replace(/\n/g, "\r\n");
  const name = decodeDocumentFragment(encodeURIComponent("真实 & 位置"))!;
  expect(documentAnchorPosition(crlf, name)).toBe(source.indexOf("<A"));
  expect(documentAnchorPosition(crlf, "别名")).toBe(source.indexOf("<A"));
  expect(documentAnchorPosition(crlf, "假位置")).toBeNull();
  expect(decodeURIComponent(documentHeadingAnchors(crlf).get(source.indexOf("##"))!)).toBe(
    "#别名-1",
  );
});

it("indexes only the opening tag at an HTML block boundary", () => {
  const source = [
    "<!--",
    '<a id="comment"></a>',
    "-->",
    "",
    "<script>",
    '<a id="script"></a>',
    "</script>",
    "",
    "<div>",
    '<a id="nested"></a>',
    "</div>",
    "",
    "```html",
    '<a id="fenced">',
    "</a>",
    "```",
    "",
    '<a id="opening">',
    '<a id="later"></a>',
    "</a>",
  ].join("\n");
  expect(documentAnchorPosition(source, "opening")).toBe(source.indexOf('<a id="opening">'));
  for (const hidden of ["comment", "script", "nested", "fenced", "later"]) {
    expect(documentAnchorPosition(source, hidden)).toBeNull();
  }
});

it.each(["html", "pdf"] as const)(
  "exports a multiline empty anchor as an inert ID (%s)",
  async (format) => {
    const markdown = [
      "[跳到位置](#%E4%BD%8D%E7%BD%AE%26%E8%AF%B4%E6%98%8E)",
      "",
      '<a title="大于 >" id="位置&amp;说明" onclick="notRun()">',
      "</a>",
      "",
      "这里是目标段落。",
    ].join("\n");
    const html = await renderExportDocument({
      markdown,
      format,
      title: "具名锚点",
      notePath: "手册.md",
    });
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.getElementById("位置&说明")?.nodeName).toBe("SPAN");
    expect(decodeURIComponent(document.querySelector("main p a")!.getAttribute("href")!)).toBe(
      "#位置&说明",
    );
    expect(document.querySelector("[onclick]")).toBeNull();
    expect(document.querySelector("main")?.textContent).toContain("这里是目标段落。");
  },
);

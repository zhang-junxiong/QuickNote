// @vitest-environment jsdom
import { strFromU8, unzipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import { renderExportDocument } from "@/features/export/document-export";
import { createWordDocument } from "@/features/export/docx-export";

afterEach(() => vi.unstubAllGlobals());

it("writes editable Word headings, cells, independent lists, formatting and an embedded image", async () => {
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncV8AAAAASUVORK5CYII=";
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
  const { base64, skippedImages } = await createWordDocument(
    '<main class="qn-export-document"><h2>排查记录</h2><table><thead><tr><th>机型</th></tr></thead><tbody><tr><td>样机</td></tr></tbody></table><ol start="3"><li>父项<ul><li>子项</li></ul></li></ol><p><strong>结果</strong><img alt="截图" src="data:image/png;base64,' +
      pixel +
      '"></p></main>',
    "测试文档",
  );
  expect(skippedImages).toBe(false);
  const zip = unzipSync(Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)));
  const body = strFromU8(zip["word/document.xml"]!);
  expect(body).toContain('w:pStyle w:val="Heading2"');
  expect(body).toContain("<w:tbl>");
  expect(body).toContain("<w:tc>");
  expect(body).toContain("样机");
  expect(body).toContain("<w:b/>");
  expect(body.match(/<w:numPr>/g)).toHaveLength(2);
  expect(body).toContain("父项");
  expect(body).toContain("子项");
  expect(body).toContain("r:embed=");
  const image = Object.keys(zip).find(
    (part) => part.startsWith("word/media/") && part.endsWith(".png"),
  );
  expect(zip[image!]).toEqual(Uint8Array.from(atob(pixel), (ch) => ch.charCodeAt(0)));
  expect(strFromU8(zip["word/numbering.xml"]!)).toContain('w:start w:val="3"');
});

it("retains editable Mermaid source when exporting Markdown to Word", async () => {
  const html = await renderExportDocument({
    markdown: "\x60\x60\x60mermaid\ngraph TD\n  A[采集] --> B[结果]\n\x60\x60\x60",
    title: "流程",
    notePath: "流程.md",
    format: "docx",
  });
  const { base64 } = await createWordDocument(html, "流程");
  const zip = unzipSync(Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)));
  const body = strFromU8(zip["word/document.xml"]!);
  expect(body).toContain("graph TD");
  expect(body).toContain("A[采集] --&gt; B[结果]");
});

it("keeps the image label and reports a conversion failure", async () => {
  const result = await createWordDocument(
    '<main class="qn-export-document"><p><img src="local.png" alt="波形"></p></main>',
    "截图",
  );
  expect(result.skippedImages).toBe(true);
  const zip = unzipSync(Uint8Array.from(atob(result.base64), (ch) => ch.charCodeAt(0)));
  expect(strFromU8(zip["word/document.xml"]!)).toContain("波形");
});

// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import { renderMermaidDiagram } from "@/features/editor/markdown/diagram-render";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";
import { renderReferenceDocument } from "@/features/editor/reference-document";
import { isPrintPageBreak, PRINT_PAGE_BREAK } from "@/features/editor/markdown/page-break-syntax";
import {
  renderExportDocument,
  type DocumentExportOptions,
} from "@/features/export/document-export";
import { PDF_RUNNING_TEXT_MAX_LENGTH } from "@/features/export/pdf-running-text";

vi.mock("@/features/editor/markdown/diagram-render", () => ({
  renderMermaidDiagram: vi.fn(),
}));

// Vitest skips CSS modules in the test environment. Use the packaged stylesheet in the fixture.
vi.mock("@/features/export/document-export.css?inline", async () => {
  const { readFileSync } = await import("node:fs");
  return {
    default: readFileSync("src/features/export/document-export.css", "utf8"),
  };
});

const notePath = "Inbox/来源.md";
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=";

async function exported(
  markdown: string,
  options: Partial<Omit<DocumentExportOptions, "markdown">> = {},
) {
  const html = await renderExportDocument({ markdown, title: "中文导出", notePath, ...options });
  return new DOMParser().parseFromString(html, "text/html");
}

it.each(["html", "pdf"] as const)(
  "exports typography with safe semantic tags in %s",
  async (format) => {
    const markdown = [
      String.raw`# <u>实验</u> ==结果== X~宽\ 标~`,
      "",
      "[TOC]",
      "",
      "H~2~O、x^2^、~~废弃~~、`==代码==`。",
      "",
      "| 指标 | 样例 |",
      "| --- | --- |",
      String.raw`| H~2~O | X^宽\ 标^ 和 <u>单位</u> |`,
      "",
      '<u onclick="mustNotRun()">危险属性</u>',
    ].join("\n");
    const document = await exported(markdown, { format });
    expect(document.querySelector("h1 mark")?.textContent).toBe("结果");
    expect(document.querySelector("h1 u")?.textContent).toBe("实验");
    expect(document.querySelector("nav a")?.textContent).toBe("实验 结果 X宽 标");
    expect(document.querySelector("p sub")?.textContent).toBe("2");
    expect(document.querySelector("p sup")?.textContent).toBe("2");
    expect(document.querySelector("p s")?.textContent).toBe("废弃");
    expect(document.querySelector("p code")?.textContent).toBe("==代码==");
    expect(document.querySelector("td sup")?.textContent).toBe("宽 标");
    expect(document.querySelectorAll("u")).toHaveLength(2);
    expect(document.querySelector("[onclick]")).toBeNull();
  },
);

it("renders UTF-8 headings, nested lists, tasks, GFM tables and printable code", async () => {
  const document = await exported(
    [
      "# 中文手册",
      "",
      "1. 条目",
      "   1. 子项",
      "",
      "- [x] 通过",
      "",
      "| 一 | 二 |",
      "| -- | -- |",
      "| 长文本 | 结果 |",
      "",
      "```ts",
      "const x = 1",
      "```",
    ].join("\r\n"),
  );
  expect(document.title).toBe("中文导出");
  expect(document.querySelector("h1")?.textContent).toBe("中文手册");
  expect(document.querySelectorAll("ol ol li")).toHaveLength(1);
  expect(document.querySelector("ul li")?.textContent).toContain("☑ 通过");
  expect(document.querySelector("thead th")?.textContent).toBe("一");
  expect(document.querySelector("pre code")?.textContent).toContain("const x = 1");
  const style = document.querySelector("style")?.textContent ?? "";
  expect(style).toContain("@media print");
  expect(style).toContain("table-header-group");
  expect(style).toContain("overflow-wrap: anywhere");
});

it.each(["reference", "html", "pdf"] as const)(
  "recognizes source task markers before inline links and escapes in %s",
  async (format) => {
    const source = [
      String.raw`- \[x] 字面标记`,
      "- &#91;x] 实体标记",
      "- [X] **已做** [手册][x]",
      "  1. [ ] 子任务",
      "     续行 [x]",
      "",
      "     [x] 第二段",
      "",
      "- `[x]` 行内代码",
      "",
      "[x]: https://example.test/guide",
    ].join("\r\n");
    const markers: string[] = [];
    const editorText = source.replace(/\r\n/g, "\n");
    quicknoteMarkdownParser.parse(editorText).iterate({
      enter({ name, from, to }) {
        if (name === "TaskMarker") markers.push(editorText.slice(from, to));
      },
    });
    expect(markers).toEqual(["[X]", "[ ]"]);
    const render = () =>
      format === "reference"
        ? renderReferenceDocument({ key: "test", title: "任务", notePath, markdown: source })
        : renderExportDocument({ title: "任务", notePath, markdown: source, format });
    const html = await render();
    expect(await render()).toBe(html);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const rows = [...doc.querySelectorAll("ul > li")];
    expect(rows[0]?.textContent?.trim()).toBe("[x] 字面标记");
    expect(rows[1]?.textContent?.trim()).toBe("[x] 实体标记");
    const checkboxes = [...doc.querySelectorAll('[role="checkbox"]')];
    expect(checkboxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    for (const box of checkboxes) {
      expect(box.getAttribute("aria-readonly")).toBe("true");
      expect(box.getAttribute("aria-label")).toBe("任务状态");
    }
    expect(rows[2]?.textContent?.trim()).toMatch(/^☑ 已做 手册/);
    expect(rows[2]?.querySelector("strong")?.textContent).toBe("已做");
    const child = doc.querySelector("ol > li");
    expect(child?.textContent?.trim()).toMatch(/^☐ 子任务/);
    expect(child?.querySelector("p:last-child")?.textContent).toBe("x 第二段");
    expect([...doc.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "手册",
      "x",
      "x",
    ]);
    expect(doc.querySelector("code")?.textContent).toBe("[x]");
  },
);

it.each(["reference", "html", "pdf"] as const)(
  "保留刚建的空任务和普通引用的区别（%s）",
  async (format) => {
    const source = [
      "> 1. [X]  ",
      "",
      "- [ ]\t",
      "- [x]",
      "- [ ]",
      "",
      "[x]: #目的",
      "",
      "# 目的",
      "",
      "说明[^例]",
      "",
      "[^例]: 空任务",
      "",
      "    - [x]  ",
    ].join("\r\n");
    const html =
      format === "reference"
        ? await renderReferenceDocument({
            key: "empty-tasks",
            title: "任务",
            notePath,
            markdown: source,
          })
        : await renderExportDocument({ title: "任务", notePath, markdown: source, format });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const states = (root: ParentNode) =>
      [...root.querySelectorAll('[role="checkbox"]')].map((box) =>
        box.getAttribute("aria-checked"),
      );
    expect(states(doc)).toEqual(["true", "false", "true"]);
    expect(doc.querySelector('li a[href="#%E7%9B%AE%E7%9A%84"]')?.textContent).toBe("x");
    expect(doc.body.textContent).toContain("[ ]");
  },
);

it.each(["html", "pdf"] as const)("keeps safe table line breaks in %s output", async (format) => {
  const document = await exported(
    [
      "正文 <br> 照旧保留原文",
      "",
      "| 标题 | 样例 |",
      "| --- | --- |",
      String.raw`| 甲<br>乙<BR />丙 | \<br>、&lt;br&gt;、` +
        '`<br>`、<br onclick="mustNotRun()"> |',
    ].join("\n"),
    { format },
  );
  expect(document.querySelector("main p")?.textContent).toBe("正文 <br> 照旧保留原文");
  expect(document.querySelector("main p br")).toBeNull();
  expect(document.querySelectorAll("tbody td:first-child br")).toHaveLength(2);
  expect(document.querySelector("tbody td:nth-child(2) br")).toBeNull();
  expect(document.querySelector("tbody code")?.textContent).toBe("<br>");
  expect(document.querySelector("tbody td:nth-child(2)")?.textContent).toContain(
    '<br onclick="mustNotRun()">',
  );
  expect(document.querySelector("[onclick]")).toBeNull();
});

it("识别脚注中的真实列表标记，保留普通脚注开头的方括号", async () => {
  const doc = await exported(
    [
      "注释[^清单] 和说明[^正文]",
      "",
      "[^清单]: - [X] [手册][x]",
      String.raw`    - \[x] 字面标记`,
      "",
      "[^正文]: [ ] 说明文字",
      "",
      "[x]: https://example.test/guide",
    ].join("\r\n"),
  );
  const list = doc.querySelector('[data-quicknote-footnote="清单"] ul');
  expect([...list!.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
    "☑ 手册",
    "[x] 字面标记",
  ]);
  expect(list?.querySelector("a")?.getAttribute("href")).toBe("https://example.test/guide");
  expect(doc.querySelector('[data-quicknote-footnote="正文"] p')?.textContent).toBe("[ ] 说明文字");
});

it("keeps a task in the first visible list paragraph after a reference definition", async () => {
  const markdown = ["- [手册]: https://example.test/guide", "", "  [x] 已读 [手册]"].join("\n");
  expect(quicknoteMarkdownParser.parse(markdown).toString()).toContain("Task(TaskMarker");
  const doc = await exported(markdown);
  expect(doc.querySelector("li")?.textContent?.trim()).toBe("☑ 已读 手册");
  expect(doc.querySelector("li a")?.getAttribute("href")).toBe("https://example.test/guide");
});

it.each(["html", "pdf"] as const)("exports a standalone print separator in %s", async (format) => {
  const document = await exported(
    ["首段", PRINT_PAGE_BREAK, "第二段", "  <DIV STYLE = 'break-after: PAGE'> </DIV>", "末段"].join(
      "\r\n",
    ),
    { format },
  );
  expect([...document.querySelectorAll("main > *")].map(({ tagName }) => tagName)).toEqual([
    "P",
    "DIV",
    "P",
    "DIV",
    "P",
  ]);
  for (const marker of document.querySelectorAll("main > div")) {
    expect(marker.outerHTML).toBe('<div class="qn-export-page-break" aria-hidden="true"></div>');
  }
  expect(document.querySelector("main")?.textContent).not.toContain("page-break-after");
  const style = document.querySelector("style")?.textContent ?? "";
  expect(style).toMatch(/\.qn-export-page-break\s*\{\s*display: none/);
  expect(style).toMatch(/@media print[\s\S]+\.qn-export-page-break\s*\{[^}]*break-after: page/);
});

it("starts print pages at later root H1s only when requested for PDF", async () => {
  const markdown = [
    "序言",
    "",
    "# 第一章",
    "",
    "## 小节",
    "",
    "> # 引用标题",
    "",
    "- # 列表标题",
    "",
    "第二章",
    "======",
    "",
    "# 第三章",
    "",
    "结束",
  ].join("\n");
  const pdf = await exported(markdown, { format: "pdf", pageBreakBeforeHeadings: true });
  const forced = [...pdf.querySelectorAll("main .qn-export-heading-page-start")];
  expect(forced.map((heading) => heading.textContent)).toEqual(["第二章", "第三章"]);
  expect(forced.every((heading) => heading.matches("main > h1[id]"))).toBe(true);
  expect(pdf.querySelector("style")?.textContent).toMatch(
    /@media print[\s\S]+\.qn-export-heading-page-start\s*\{[^}]*break-before: page/,
  );
  for (const doc of [
    await exported(markdown, { format: "pdf" }),
    await exported(markdown, { format: "html", pageBreakBeforeHeadings: true }),
  ]) {
    expect(doc.querySelector("main .qn-export-heading-page-start")).toBeNull();
  }
});

it("collapses empty and duplicate page boundaries around headings, anchors, and definitions", async () => {
  const markdown = [
    PRINT_PAGE_BREAK,
    '<a id="开头"></a>',
    PRINT_PAGE_BREAK,
    "# 首章",
    "内容[^一]",
    PRINT_PAGE_BREAK,
    '<a id="第二部分"></a>',
    "[引用]: https://example.test",
    PRINT_PAGE_BREAK,
    "## 小节",
    "",
    PRINT_PAGE_BREAK,
    "# 次章",
    "末尾",
    PRINT_PAGE_BREAK,
    '<a id="结尾"></a>',
    "[^一]: 脚注内容",
  ].join("\n\n");
  const doc = await exported(markdown, { format: "pdf", pageBreakBeforeHeadings: true });
  expect(
    [...doc.querySelectorAll(".qn-export-page-break")].map(
      (element) => element.nextElementSibling?.textContent,
    ),
  ).toEqual(["", "次章"]);
  expect(
    doc.querySelector(".qn-export-anchor-only > #第二部分")?.parentElement?.nextElementSibling
      ?.textContent,
  ).toBe("小节");
  expect(doc.querySelector(".qn-export-heading-page-start")).toBeNull();
  expect(doc.querySelector("#开头")?.parentElement?.previousElementSibling).toBeNull();
  expect(doc.querySelector("#结尾")?.parentElement?.previousElementSibling?.textContent).toBe(
    "末尾",
  );
  expect(doc.querySelector('[role="doc-endnotes"]')?.textContent).toContain("脚注内容");
});

it("keeps lookalikes inert in code, math, metadata, nested Markdown, and raw HTML", async () => {
  const dangerous = '<div style="break-after:page; color:red" onclick="unexpected()"></div>';
  const markup = [
    "---",
    "fields: |",
    "  " + PRINT_PAGE_BREAK,
    "  # YAML 标题",
    "---",
    "",
    "# 真正的首章",
    "",
    "```md",
    PRINT_PAGE_BREAK,
    "# 围栏标题",
    "```",
    "",
    "    " + PRINT_PAGE_BREAK,
    "",
    "$$",
    PRINT_PAGE_BREAK,
    "# 数学标题",
    "$$",
    "",
    "> " + PRINT_PAGE_BREAK,
    "> # 引用块标题",
    "",
    "- " + PRINT_PAGE_BREAK,
    "  # 列表内标题",
    "",
    "脚注引用[^foot]和段中 " + PRINT_PAGE_BREAK + " 文字。",
    "",
    "[^foot]:",
    "    " + PRINT_PAGE_BREAK,
    "    # 脚注标题",
    "",
    dangerous,
    "",
    "<script>unexpected()</script>",
    "",
    "# 真正的次章",
  ].join("\n");
  const doc = await exported(markup, { format: "pdf", pageBreakBeforeHeadings: true });
  expect(doc.querySelectorAll("main .qn-export-page-break")).toHaveLength(0);
  expect(doc.querySelectorAll("main .qn-export-heading-page-start")).toHaveLength(1);
  expect(doc.querySelector("h1.qn-export-heading-page-start")?.textContent).toBe("真正的次章");
  expect(doc.querySelector("main")?.textContent).not.toContain("YAML 标题");
  expect(doc.querySelector("pre code")?.textContent).toContain(PRINT_PAGE_BREAK);
  expect(doc.querySelector("blockquote")?.textContent).toContain(PRINT_PAGE_BREAK);
  expect(doc.querySelector('[role="doc-endnotes"]')?.textContent).toContain(PRINT_PAGE_BREAK);
  expect(doc.querySelector("main")?.textContent).toContain(dangerous);
  expect(doc.querySelector("main div[style], [onclick], script")).toBeNull();
});

it("adds PDF-only margin text with the snapshot title and page counters", async () => {
  const pdfRunningText = {
    header: "项目 · ${title} · ${unknown}",
    footer: "第 ${pageNo} 页 / 共 ${pageCount} 页（${totalPages}）",
  };
  const pdf = await exported("正文", { title: "中文项目 🧷", format: "pdf", pdfRunningText });
  const css = pdf.querySelector("style")?.textContent ?? "";
  expect(css).toMatch(/@media print\s*\{\s*@page\s*\{\s*@top-center\s*\{/);
  expect(css).toContain('content: "项目 · 中文项目 🧷 · ${unknown}";');
  expect(css).toContain(
    'content: "第 " counter(page) " 页 / 共 " counter(pages) " 页（" counter(pages) "）";',
  );
  expect(css).not.toMatch(/\b(?:size|margin(?:-\w+)?):\s*[^;}]+mm/);
  expect(pdf.querySelector("main")?.textContent).toBe("正文\n");
  const html = await exported("正文", { format: "html", pdfRunningText });
  const htmlCss = html.querySelector("style")?.textContent ?? "";
  expect(htmlCss).not.toMatch(/@top-center|@bottom-center/);
  expect(htmlCss).toContain("@page { size: A4; margin: 16mm 18mm; }");
});

it("preserves PDF running text as inert CSS strings and replaces control characters", async () => {
  const title = '甲"\\</StYlE><img src=x onerror="oops()">\u0000页${pageNo}';
  const doc = await exported("正文", {
    title,
    format: "pdf",
    pdfRunningText: { footer: '${title}\u2028尾\ufeff注";}@page{size:landscape}' },
  });
  const css = doc.querySelector("style")?.textContent ?? "";
  expect(doc.querySelectorAll("style")).toHaveLength(1);
  expect(doc.querySelector("script,img,[onerror]")).toBeNull();
  expect(css).toContain(
    'content: "甲\\22 \\5c \\3c /StYlE\\3e \\3c img src=x onerror=\\22 oops()\\22 \\3e  页${pageNo} 尾\ufeff注\\22 ;}@page{size:landscape}";',
  );
  expect(css).not.toContain("counter(page)");
  expect(css).not.toMatch(/<\/style|\u2028/i);
  expect(css).not.toContain("\u0000");
});

it("limits PDF running text without cutting surrogate pairs or dropping counters and authored suffixes", async () => {
  const doc = await exported("中文", {
    title: "🧪".repeat(300),
    format: "pdf",
    pdfRunningText: {
      header: "甲".repeat(PDF_RUNNING_TEXT_MAX_LENGTH - 1) + "🧷",
      footer: "首 ${title} 次 ${title} 页码 ${pageNo} 收尾",
    },
  });
  const css = doc.querySelector("style")?.textContent ?? "";
  expect(css).toContain('content: "' + "甲".repeat(PDF_RUNNING_TEXT_MAX_LENGTH - 1) + '";');
  expect(css).not.toMatch(/🧷|\uFFFD/u);
  const [match, literal] =
    css.match(/@bottom-center\s*\{\s*content: "([^"]+)" counter\(page\) " 收尾";/) ?? [];
  expect(match).toBeTruthy();
  expect(literal!.length + " 收尾".length).toBeLessThanOrEqual(PDF_RUNNING_TEXT_MAX_LENGTH);
  expect(literal).toMatch(/^首 (🧪)+… 次 (🧪)+… 页码 $/u);
  const blank = await exported("中文", {
    title: "",
    format: "pdf",
    pdfRunningText: { header: " \t\u0000 ", footer: " ${title} ${title} " },
  });
  expect(blank.querySelector("style")?.textContent).not.toMatch(/@top-center|@bottom-center/);
});

it("fits long PDF literals to a narrow page while keeping whole graphemes, counters, and short suffixes", async () => {
  const grapheme = "🧑🏽‍💻";
  const pdfRunningText = {
    header: grapheme.repeat(40),
    footer: "前 ${title} ${pageNo} / ${pageCount} 共计",
    printableWidthPx: 350,
  };
  const doc = await exported("正文", {
    format: "pdf",
    title: "长中文标题".repeat(20),
    pdfRunningText,
  });
  const css = doc.querySelector("style")?.textContent ?? "";
  const [header, footer] = [
    ...css.matchAll(/@(?:top|bottom)-center\s*\{\s*content: ([^;]+);/g),
  ].map((match) => match[1]);
  expect(header).toMatch(/^"(🧑🏽‍💻)+…"$/u);
  expect(header?.length).toBeLessThan(pdfRunningText.header.length);
  expect(footer).toMatch(/^"前 [长中文标题]+…" counter\(page\) " \/ " counter\(pages\) " 共计"$/u);
  const short = await exported("正文", {
    format: "pdf",
    title: "中文项目",
    pdfRunningText: { footer: "${title} ${pageNo} 页", printableWidthPx: 350 },
  });
  expect(short.querySelector("style")?.textContent).toContain(
    'content: "中文项目 " counter(page) " 页";',
  );
});

it("reports a narrow PDF margin box that cannot fit its page counters", async () => {
  await expect(
    exported("正文", {
      format: "pdf",
      pdfRunningText: { footer: "${pageNo} ".repeat(10), printableWidthPx: 110 },
    }),
  ).rejects.toThrow("页脚的页码占位符超出可打印宽度。请减少占位符或减小左右边距。");
});

it("uses the print font for browser width measurements and reserves a small inset", async () => {
  const canvasContext = {
    font: "",
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return canvasContext;
      }
    },
  );
  try {
    const doc = await exported("正文", {
      format: "pdf",
      pdfRunningText: { header: "01234567890123456", printableWidthPx: 96 },
    });
    expect(canvasContext.font).toBe('9pt "Microsoft YaHei", "Segoe UI", sans-serif');
    expect(doc.querySelector("style")?.textContent).toContain(
      'content: "01234567…"; font: ' + canvasContext.font,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
it("accepts only a standalone literal empty divider with the portable break properties", () => {
  expect(isPrintPageBreak(PRINT_PAGE_BREAK)).toBe(true);
  expect(isPrintPageBreak("   <div style=' PAGE-break-after : always ' ></div>\t")).toBe(true);
  expect(isPrintPageBreak('<div style="break-after:page"></div>')).toBe(true);
  for (const marker of [
    "    " + PRINT_PAGE_BREAK,
    PRINT_PAGE_BREAK + "\n",
    PRINT_PAGE_BREAK + "text",
    '<div style="break-after:page"></div attr>',
    '<div aria-hidden="true" style="break-after:page"></div>',
    '<div style="break-after:page">nonempty</div>',
    '<div style="break-after:\u00a0page"></div>',
    '<div style="break-after:page; break-after:page"></div>',
    '<div style="break-after:page; background:url(public.png)"></div>',
    '<div style="page-break-after:never"></div>',
  ]) {
    expect(isPrintPageBreak(marker)).toBe(false);
  }
});

it("reuses editor aliases for duplicate headings, named anchors and generated TOC targets", async () => {
  const document = await exported(
    [
      "# 中文标题",
      "",
      "[TOC]",
      "",
      "[章节](#重复) [下一章](#重复-2) [锚点](#%E8%87%AA%E5%AE%9A%E4%B9%89%20%E4%BD%8D%E7%BD%AE)",
      "",
      "## 重复",
      "",
      "## 重复",
      "",
      "<a id='自定义 位置' onclick='not-run()'></a>",
      "",
      "`[TOC]`",
    ].join("\n"),
  );
  expect(Array.from(document.querySelectorAll("h2"), ({ id }) => id)).toEqual(["重复-1", "重复-2"]);
  const toc = Array.from(document.querySelectorAll("nav a"), (link) =>
    decodeURIComponent(link.getAttribute("href")!),
  );
  expect(toc).toEqual(["#中文标题", "#重复-1", "#重复-2"]);
  expect(document.getElementById("自定义 位置")?.nodeName).toBe("SPAN");
  expect(document.querySelector("span[onclick]")).toBeNull();
  expect(document.querySelector("code")?.textContent).toBe("[TOC]");
  const authored = Array.from(document.querySelectorAll("main > p a"), (link) =>
    decodeURIComponent(link.getAttribute("href")!),
  );
  expect(authored).toEqual(["#重复-1", "#重复-2", "#自定义 位置"]);
});

it.each(["html", "pdf"] as const)(
  "opts into matching outline numbers in %s headings and TOC without changing destinations",
  async (format) => {
    const source = [
      "---\ntitle: 未编号的元数据\n---",
      "[TOC]",
      "## 前置",
      "#### 重复",
      "### !!!",
      "### 重复",
      "<a id='附录' onclick='not-run()'></a>",
      "# 附录",
      "### **子块**",
      "~~~md\n# 围栏中的文字\n~~~",
      "$$\n# 公式中的文字\n$$",
      "后页\n======",
      "[首次](#重复) [再次](#重复-2) [原始位置](#附录)",
    ].join("\r\n\r\n");
    const standard = await exported(source, { format, pageBreakBeforeHeadings: true });
    const numbered = await exported(source, {
      format,
      pageBreakBeforeHeadings: true,
      includeHeadingNumbers: true,
    });
    const list = ["1", "1.1", "1.2", "1.3", "2", "2.1", "3"];
    const labels = (document: Document, selector: string) =>
      [...document.querySelectorAll(selector)].map((span) => [
        span.textContent,
        span.getAttribute("data-heading-number"),
      ]);
    expect(labels(standard, ".qn-export-heading-number, .qn-export-contents-number")).toEqual([]);
    expect(labels(numbered, ".qn-export-heading-number")).toEqual(list.map((n) => [n, n]));
    expect(labels(numbered, ".qn-export-contents-number")).toEqual(list.map((n) => [n, n]));
    expect(numbered.querySelector("h2")?.textContent).toBe("1 前置");
    expect(numbered.querySelector("h3 strong")?.textContent).toBe("子块");
    const allIds = (document: Document) =>
      [...document.querySelectorAll("main [id]")].map(({ id }) => id);
    expect(allIds(numbered)).toEqual(allIds(standard));
    const allLinks = (document: Document) =>
      [...document.querySelectorAll("main a[href]")].map((link) =>
        decodeURIComponent(link.getAttribute("href")!),
      );
    expect(allLinks(numbered)).toEqual(allLinks(standard));
    expect(allLinks(numbered)).toContain("#重复-1");
    expect(allLinks(numbered)).toContain("#重复-2");
    expect(allLinks(numbered)).toContain("#附录-1");
    expect(allLinks(numbered)).toContain("#附录");
    const slugless = [...numbered.querySelectorAll("main h3")].find(
      (tag) => tag.textContent === "1.2 !!!",
    );
    expect(slugless?.hasAttribute("id")).toBe(false);
    const entry = numbered.querySelectorAll(".qn-export-toc li")[2]!;
    expect(entry.textContent).toBe("1.2 !!!");
    expect(entry.querySelector("a")).toBeNull();
    expect(standard.querySelector(".qn-export-toc")?.textContent).not.toContain("!!!");
    expect(numbered.querySelector(".qn-export-heading-page-start")?.textContent ?? null).toBe(
      format === "pdf" ? "3 后页" : null,
    );
    expect(numbered.querySelector("[onclick]")).toBeNull();
    expect(numbered.querySelector("main pre code")?.textContent).toContain("# 围栏中的文字");
    expect(numbered.querySelector("meta[http-equiv=Content-Security-Policy]")?.outerHTML).toBe(
      standard.querySelector("meta[http-equiv=Content-Security-Policy]")?.outerHTML,
    );
  },
);

it("leaves empty markup headings unnumbered and gives a punctuation-only title no fake anchor", async () => {
  const source = "[TOC]\n\n##\n\n### ???";
  const numbered = await exported(source, { includeHeadingNumbers: true });
  expect(numbered.querySelector("h2")?.textContent).toBe("");
  expect(numbered.querySelector("h3")?.textContent).toBe("1 ???");
  expect(numbered.querySelector("h3")?.hasAttribute("id")).toBe(false);
  expect(numbered.querySelector(".qn-export-toc li")?.textContent).toBe("1 ???");
  expect(numbered.querySelector(".qn-export-toc a")).toBeNull();
  const standard = await exported(source);
  expect(standard.querySelector(".qn-export-toc")?.textContent).toContain("文档没有可链接的标题");
});

it("retains genuine TOC references and validates paths differently for HTML and PDF", async () => {
  const markdown = [
    "[TOC]",
    "",
    "[TOC]: https://example.test/defined",
    "",
    "[相对笔记](../资料/A%23B%20C.markdown#标题) [越界](../../private.md)",
    "",
    "## 标题",
    "",
    "[本页](#标题) [危险](javascript:alert)",
  ].join("\n");
  const doc = await exported(markdown);
  const links = Array.from(doc.querySelectorAll("a[href]"), (link) => link.getAttribute("href"));
  expect(links).toEqual([
    "https://example.test/defined",
    "../%E8%B5%84%E6%96%99/A%23B%20C.markdown#%E6%A0%87%E9%A2%98",
    "#%E6%A0%87%E9%A2%98",
  ]);
  expect(doc.querySelector("nav")).toBeNull();
  const pdf = await exported(markdown, { title: "PDF", format: "pdf" });
  expect(Array.from(pdf.querySelectorAll("a[href]"), (link) => link.getAttribute("href"))).toEqual([
    "https://example.test/defined",
    "#%E6%A0%87%E9%A2%98",
  ]);
  expect(pdf.body.textContent).toContain("相对笔记");
  expect(pdf.body.textContent).toContain("越界");
});

it("does not emit active raw HTML or request remote, outside, or SVG sources", async () => {
  const readImage = vi.fn(async (href: string) => {
    if (href.includes("missing")) throw new Error("read failed");
    if (href.includes("bad")) return "data:text/html;base64,PHNjcmlwdD4=";
    return png;
  });
  const markdown = [
    "![](<../assets/A%23B C.png>)",
    "",
    "![复制图片](../assets/A%23B%20C.png)",
    "",
    "![远程图片](https://example.test/track.png)",
    "",
    "![越界图片](../../sensitive.bmp)",
    "",
    "![SVG](../assets/image.svg) ![缺失图片](missing.png) ![不可信 MIME](bad.png)",
    "",
    "<script>evil()</script>",
    "",
    '<img src="https://example.test/raw.png" onload="evil()">',
  ].join("\n");
  const document = await exported(markdown, {
    title: "</title><script>evil()</script>",
    readImage,
  });
  expect(readImage.mock.calls.map(([href]) => href)).toEqual([
    "../assets/A%23B%20C.png",
    "missing.png",
    "bad.png",
  ]);
  expect(document.querySelectorAll("img")).toHaveLength(2);
  expect(document.querySelector("img")?.getAttribute("src")).toBe(png);
  expect(document.querySelector("script,iframe,svg,[onload],[onclick]")).toBeNull();
  expect(
    document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
  ).toContain("img-src data:");
  expect(document.querySelectorAll(".qn-image-missing")).toHaveLength(5);
  expect(document.querySelector("main")?.textContent).toContain("<script>evil()</script>");
});

it.each(["html", "pdf"] as const)(
  "embeds sized local images without consuming following Markdown in %s",
  async (format) => {
    const readImage = vi.fn(async (_href: string) => png);
    const markdown = [
      '<img width="180" src="../assets/A%23B C.png" alt="&lt;示意图&gt;" title="说明 &quot;图一&quot;" />',
      "**下一段**",
      "",
      "段中 <img src='../assets/A%23B%20C.png' alt='图二' width='90px'> 仍有文字",
      "",
      "`<img src='inline-code.png' width='80'>`",
      "",
      "```md",
      "<img src='fenced-code.png' width='80'>",
      "```",
    ].join("\r\n");
    const document = await exported(markdown, { format, readImage });
    const [standalone, inline] = [...document.querySelectorAll("main img")];
    expect(readImage).toHaveBeenCalledExactlyOnceWith("../assets/A%23B%20C.png");
    expect(standalone?.getAttribute("src")).toBe(png);
    expect(standalone?.getAttribute("width")).toBe("180");
    expect(standalone?.getAttribute("alt")).toBe("<示意图>");
    expect(standalone?.getAttribute("title")).toBe('说明 "图一"');
    expect(inline?.getAttribute("width")).toBe("90");
    expect(inline?.parentElement?.textContent).toBe("段中  仍有文字");
    expect(document.querySelector("p strong")?.textContent).toBe("下一段");
    expect(document.querySelectorAll("main img")).toHaveLength(2);
    expect(document.querySelector("style")?.textContent).toMatch(/img\s*\{[^}]*height: auto;/);
  },
);

it("leaves unsupported tags inert and blocks sized images outside the scope", async () => {
  const readImage = vi.fn(async (_href: string) => png);
  const markdown = [
    '<img src="outside.png" width="120" onload="evil()">',
    '<img src="outside.png" width="120" style="height: 10px">',
    '<img src="outside.png" width="120" src="elsewhere.png">',
    '<img src="https://example.test/remote.png" width="120">',
    '<img src="javascript&#58;payload.png" width="120">',
    '<img src="../../outside.png" width="120" alt="越界">',
    '<img src="../.quicknote/private.png" width="120" alt="私有目录">',
    '<img src="picture.svg" width="120" alt="SVG">',
  ].join("\n\n");
  const document = await exported(markdown, { readImage });
  expect(document.querySelector("img,[onload]")).toBeNull();
  expect(readImage).not.toHaveBeenCalled();
  expect(document.querySelectorAll(".qn-image-missing")).toHaveLength(3);
  expect(document.querySelector("main")?.textContent).toContain("onload=");
});

it("bounds emitted data for repeated images while performing the read once", async () => {
  const image = "data:image/png;base64," + "A".repeat(12 * 1024 * 1024);
  const readImage = vi.fn(async () => image);
  const html = await renderExportDocument({
    markdown: "![一](a.png) ![二](./a.png) ![三](a.png)",
    title: "测试",
    notePath,
    readImage,
  });
  expect(readImage).toHaveBeenCalledExactlyOnceWith("a.png");
  expect(Array.from(html.matchAll(/<img /g))).toHaveLength(2);
  expect(html).toContain("[图片未嵌入：三]");
  expect(html.length).toBeLessThan(32 * 1024 * 1024);
});

it.each(["html", "pdf"] as const)(
  "embeds all three reference image forms but skips remote references in %s",
  async (format) => {
    const readImage = vi.fn(async (_href: string) => png);
    const document = await exported(
      [
        "![原图][STRASSE 视图] ![Straße 视图][] ![Straße 视图] ![远端][remote]",
        "",
        '[Straße    视图]: <../assets/山 水%23.png> "图像说明"',
        "[STRASSE 视图]: ../assets/错误.png",
        "[remote]: https://example.invalid/panel.png",
      ].join("\n"),
      { format, readImage },
    );
    expect(readImage).toHaveBeenCalledExactlyOnceWith("../assets/%E5%B1%B1%20%E6%B0%B4%23.png");
    const images = Array.from(document.querySelectorAll<HTMLImageElement>("main img"));
    expect(images.map((image) => image.alt)).toEqual(["原图", "Straße 视图", "Straße 视图"]);
    expect(
      images.every((image) => image.getAttribute("src") === png && image.title === "图像说明"),
    ).toBe(true);
    expect(document.querySelector("main .qn-image-missing")?.textContent).toContain("远端");
  },
);

it.each(["html", "pdf"] as const)(
  "exports inline and display math in %s without interpreting code or prices",
  async (format) => {
    const markdown = [
      String.raw`中文 $x^2 + \frac{1}{y}$，价格 $5 和 $8，转义 \$x\$。`,
      "",
      "上一段",
      "$$",
      String.raw`\frac{1}{1+\frac{1}{2}} = \frac{2}{3}`,
      "$$",
      "下一段",
      "",
      "`$代码$`",
      "",
      "```md",
      "$$",
      "$example$",
      "$$",
      "```",
    ].join("\r\n");
    const document = await exported(markdown, { format });
    expect(document.querySelectorAll("math")).toHaveLength(2);
    expect(document.querySelector("p math mfrac")).not.toBeNull();
    expect(
      document.querySelector(".qn-math-block math[display='block'] mfrac mfrac"),
    ).not.toBeNull();
    expect(document.querySelector("p")?.textContent).toContain("价格 $5 和 $8，转义 $x$。");
    expect(document.querySelector("pre code")?.textContent).toBe("$$\n$example$\n$$\n");
    expect(document.querySelector("script,link,iframe")).toBeNull();
    expect(document.querySelector("style")?.textContent).toMatch(
      /@media print[\s\S]+\.qn-math-block\s*\{\s*overflow: visible;/,
    );
  },
);

it("preserves rejected TeX as inert source and keeps its text out of the outline", async () => {
  const document = await exported(
    [
      "[TOC]",
      "",
      "$$",
      String.raw`\unknown{`,
      "## 结论",
      '<a id="formula-source"></a>',
      "}",
      "$$",
      "",
      "## 结论",
      "",
      "[本节](#结论)",
    ].join("\n"),
  );
  expect(document.querySelector("pre code")?.textContent).toContain('<a id="formula-source">');
  expect(document.querySelector("h2")?.id).toBe("结论");
  expect(document.querySelectorAll("nav a")).toHaveLength(1);
  expect(document.getElementById("formula-source")).toBeNull();
  expect(document.querySelector("main > p a")?.getAttribute("href")).toBe("#%E7%BB%93%E8%AE%BA");
});

it("renders Mermaid once per unique fence and preserves invalid source in offline exports", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"></svg>';
  const dataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  const render = vi.mocked(renderMermaidDiagram);
  render.mockImplementation(async (source) =>
    source.startsWith("flowchart")
      ? { ok: true, svg, dataUrl }
      : { ok: false, message: "无法绘制" },
  );
  const document = await exported(
    [
      "```mermaid",
      "flowchart LR; A-->B",
      "```",
      "",
      "```MERMAID",
      "flowchart LR; A-->B",
      "```",
      "",
      "```mermaid",
      "not a diagram <unsafe>",
      "```",
      "",
      "```txt",
      "flowchart LR; A-->B",
      "```",
      "",
      "> ```mermaid",
      "> flowchart LR; A-->B",
      "> ```",
      "",
      "```mermaid",
      "flowchart LR; A-->B",
    ].join("\n"),
    { format: "pdf" },
  );
  expect(render.mock.calls.map(([source]) => source)).toEqual([
    "flowchart LR; A-->B\n",
    "not a diagram <unsafe>\n",
  ]);
  expect(
    [...document.querySelectorAll("figure img")].map((image) => image.getAttribute("src")),
  ).toEqual([dataUrl, dataUrl]);
  expect(document.querySelector("pre .language-mermaid")?.textContent).toBe(
    "not a diagram <unsafe>\n",
  );
  expect(document.querySelector("iframe,script,svg,unsafe")).toBeNull();
});

it.each(["html", "pdf"] as const)(
  "exports footnotes and callouts while masking YAML in %s",
  async (format) => {
    const markdown = [
      "---",
      "测试标题: 不应外露",
      "sample: |",
      "  # 假标题",
      "  ```markdown",
      "  [^假脚注]: 假内容",
      "  > [!NOTE]",
      "---",
      "",
      "# 正文标题",
      "",
      "[TOC]",
      "",
      "前文[^来源]。",
      "",
      "> [!WARNING]",
      "> **重点**，也引用[^来源]。",
      "",
      "[^来源]: 第一段说明。",
      "",
      "    第二段包含[正文](#正文标题)。",
    ].join("\r\n");
    const document = await exported(markdown, { format });
    expect(document.body.textContent).not.toMatch(/不应外露|假脚注|假标题/);
    expect(document.querySelector("nav a")?.textContent).toBe("正文标题");
    expect(document.querySelector("blockquote.qn-callout-warning strong")?.textContent).toBe(
      "重点",
    );
    const references = [...document.querySelectorAll('a[role="doc-noteref"]')];
    expect(references).toHaveLength(2);
    const target = references[0]!.getAttribute("href")!;
    expect(references[1]!.getAttribute("href")).toBe(target);
    const endnote = document.getElementById(target.slice(1));
    expect(endnote?.textContent).toContain("第二段包含正文");
    const returns = [...endnote!.querySelectorAll('a[role="doc-backlink"]')];
    expect(returns.map((link) => link.getAttribute("href"))).toEqual(
      references.map((link) => "#" + link.parentElement!.id),
    );
  },
);

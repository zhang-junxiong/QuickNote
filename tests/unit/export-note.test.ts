import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  defaultPdfExportOptions,
  exportNote,
  printNote,
  type ExportNoteSnapshot,
} from "@/features/export/export-note";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const note = {
  title: "报告",
  markdown: [
    "# 报告",
    "",
    "[TOC]",
    "",
    "![图](../assets/示意%20%23.png)",
    "![远程](https://example.test/track.png)",
    "",
    "## 本节",
    "",
    "[内链](#报告) [关联](next.md#说明)",
  ].join("\n"),
  notePath: "Inbox/报告.md",
  workspaceId: "test-workspace",
  workspaceRoot: "D:/隔离测试",
};

beforeEach(() => vi.mocked(invoke).mockReset());

it("HTML 导出以固定的工作区和路径读取本地图，再交给原生保存", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "document_export_image"
      ? "data:image/png;base64,iVBORw0KGgo="
      : "D:/隔离测试/报告.html",
  );
  const result = await exportNote(note, "html");
  expect(result).toEqual({ path: "D:/隔离测试/报告.html", skippedAttachments: false });
  expect(
    vi.mocked(invoke).mock.calls.filter(([command]) => command === "document_export_image"),
  ).toEqual([
    [
      "document_export_image",
      {
        notePath: "Inbox/报告.md",
        workspaceId: "test-workspace",
        expectedWorkspaceRoot: "D:/隔离测试",
        source: "../assets/%E7%A4%BA%E6%84%8F%20%23.png",
      },
    ],
  ]);
  const [command, args] = vi.mocked(invoke).mock.calls.at(-1)!;
  expect(command).toBe("document_export_html");
  expect(args).toEqual({ title: "报告", html: expect.any(String) });
  expect((args as { html: string }).html).toContain("data:image/png;base64,");
  expect((args as { html: string }).html).not.toContain("https://example.test/track.png");
  expect((args as { html: string }).html).toContain("@page { size: A4; margin: 16mm 18mm; }");
});

const external: ExportNoteSnapshot = {
  title: "外部报告",
  markdown: [
    "# 未保存的内容",
    "",
    "![相对图](assets/一%20%23.png) ![重复](./assets/一%20%23.png)",
    "![外部网络](https://example.test/track.png) ![越界](../private.png)",
    "",
    "[本文件](快照%20%23.markdown#未保存的内容) [同级](next.md#备注) [范围外](../other.md)",
  ].join("\n"),
  // External export must not treat the host directories as part of the root.
  notePath: "D:\\合成外部测试\\快照 #.markdown",
  externalDocumentId: "external-session",
};

it("外部 HTML 导出当前编辑缓冲区，只按外部会话读取相对图片", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "external_document_export_image"
      ? "data:image/png;base64,iVBORw0KGgo="
      : "D:/隔离导出/外部报告.html",
  );
  expect(await exportNote(external, "html")).toEqual({
    path: "D:/隔离导出/外部报告.html",
    skippedAttachments: false,
  });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    [
      "external_document_export_image",
      { id: "external-session", source: "assets/%E4%B8%80%20%23.png" },
    ],
    ["document_export_html", { title: "外部报告", html: expect.any(String) }],
  ]);
  const [, args] = vi.mocked(invoke).mock.calls[1]!;
  const html = (args as { html: string }).html;
  const document = new DOMParser().parseFromString(html, "text/html");
  expect(document.querySelector("main > h1")?.textContent).toBe("未保存的内容");
  expect(document.querySelectorAll('main img[src^="data:image/png;base64,"]')).toHaveLength(2);
  expect(document.querySelector('main a[href^="#"]')?.textContent).toBe("本文件");
  expect(document.querySelector('main a[href^="next.md#"]')?.textContent).toBe("同级");
  expect(document.querySelector('main a[href^="../"]')).toBeNull();
  expect(html).not.toMatch(/example\.test|private\.png|合成外部测试/);
});

it("外部 PDF 的附件读取失败时保留替代文字，原生参数不受来源影响", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "external_document_export_image") throw new Error("图片不存在");
    return null;
  });
  const options = { ...defaultPdfExportOptions, paper: "a5", orientation: "landscape" } as const;
  expect(await exportNote(external, "pdf", options)).toEqual({
    path: null,
    skippedAttachments: true,
  });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    [
      "external_document_export_image",
      { id: "external-session", source: "assets/%E4%B8%80%20%23.png" },
    ],
    ["pdf_export", { title: "外部报告", options, html: expect.any(String) }],
  ]);
  const [, args] = vi.mocked(invoke).mock.calls[1]!;
  const html = (args as { html: string }).html;
  const document = new DOMParser().parseFromString(html, "text/html");
  expect(document.querySelector("main > h1")?.textContent).toBe("未保存的内容");
  expect(document.querySelector('main a[href^="next.md#"]')).toBeNull();
  expect(document.querySelector(".qn-image-missing")?.textContent).toBe("[图片未嵌入：相对图]");
});

it("PDF 导出保留章节，附件读不到时显示说明，取消保存只返回空路径", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "document_export_image") throw new Error("合成图片不存在");
    return null;
  });
  expect(await exportNote(note, "pdf")).toEqual({ path: null, skippedAttachments: true });
  const [command, args] = vi.mocked(invoke).mock.calls.at(-1)!;
  expect(command).toBe("pdf_export");
  const { html } = args as { html: string };
  expect(html).toContain('id="报告"');
  expect(html).not.toContain('href="next.md');
  expect(html).toContain("关联");
  expect(html).toContain("图");
  expect(html).not.toContain("@page");
});

it("仅 PDF 保存接收所选纸张、方向及精确边距，取消后可复用这些选项", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const snapshot = { ...note, markdown: "# 检查报告" };
  const options = {
    ...defaultPdfExportOptions,
    paper: "letter",
    orientation: "landscape",
    marginVerticalMm: 31.5,
    marginHorizontalMm: 29,
  } as const;
  expect((await exportNote(snapshot, "pdf", options)).path).toBeNull();
  await exportNote(snapshot, "pdf", options);
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["pdf_export", { title: "报告", html: expect.any(String), options }],
    ["pdf_export", { title: "报告", html: expect.any(String), options }],
  ]);
  expect(options).not.toEqual(defaultPdfExportOptions);
});

it("一级标题分页只用于 PDF 排版，原生打印仍仅接收纸张和边距", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const snapshot = { ...note, markdown: "# 第一节\n\n内容\n\n# 第二节\n\n内容" };
  const options = { ...defaultPdfExportOptions, pageBreakBeforeHeadings: true };
  await exportNote(snapshot, "pdf", options);
  await exportNote(snapshot, "html", options);

  const calls = vi.mocked(invoke).mock.calls;
  expect(calls).toHaveLength(2);
  const pdf = calls[0]!;
  const html = calls[1]!;
  expect(pdf).toEqual([
    "pdf_export",
    { title: "报告", html: expect.any(String), options: defaultPdfExportOptions },
  ]);
  expect(html).toEqual(["document_export_html", { title: "报告", html: expect.any(String) }]);
  const headingOnNewPage = ([, args]: typeof pdf) =>
    new DOMParser()
      .parseFromString((args as { html: string }).html, "text/html")
      .querySelector("h1.qn-export-heading-page-start");
  expect(headingOnNewPage(pdf)?.textContent).toBe("第二节");
  expect(headingOnNewPage(html)).toBeNull();
});

it.each(["html", "pdf"] as const)("标题编号只随本次 %s 导出传递给渲染器", async (format) => {
  vi.mocked(invoke).mockResolvedValue(null);
  const markdown = "[TOC]\n\n# 主题\n\n### 子节\n\n[回到子节](#子节)";
  const snapshot = { ...note, markdown };
  const pageOptions = format === "pdf" ? defaultPdfExportOptions : undefined;
  await exportNote(snapshot, format, pageOptions, { includeHeadingNumbers: true });
  await exportNote(snapshot, format, pageOptions, { includeHeadingNumbers: false });

  const read = ([command, args]: Parameters<typeof invoke>) => {
    expect(command).toBe(format === "pdf" ? "pdf_export" : "document_export_html");
    expect(args).toEqual({
      title: note.title,
      html: expect.any(String),
      ...(pageOptions ? { options: pageOptions } : {}),
    });
    return new DOMParser().parseFromString((args as { html: string }).html, "text/html");
  };
  const [numbered, plain] = vi.mocked(invoke).mock.calls.map(read);
  expect(numbered?.querySelector("h3 .qn-export-heading-number")?.textContent?.trim()).toBe("1.1");
  expect(
    numbered
      ?.querySelector("nav a[href='#%E5%AD%90%E8%8A%82'] .qn-export-contents-number")
      ?.textContent?.trim(),
  ).toBe("1.1");
  expect(plain?.querySelector("h3")?.textContent).toBe("子节");
  expect(plain?.querySelector(".qn-export-contents-number")).toBeNull();
  expect(numbered?.querySelector("h3")?.id).toBe(plain?.querySelector("h3")?.id);
  expect(snapshot.markdown).toBe(markdown);
});

it("阅读器书签选项只传给 PDF 导出，且独立于正文编号和链接", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const snapshot = { ...note, markdown: "# 第一节\n\n### 子节\n\n[跳转](#子节)" };
  const options = { ...defaultPdfExportOptions, includeBookmarks: true };
  await exportNote(snapshot, "pdf", options);
  await exportNote(snapshot, "html", options);
  await exportNote(snapshot, "pdf", defaultPdfExportOptions);

  const [pdf, html, ordinaryPdf] = vi.mocked(invoke).mock.calls;
  expect(pdf).toEqual(["pdf_export", { title: note.title, html: expect.any(String), options }]);
  expect(html).toEqual(["document_export_html", { title: note.title, html: expect.any(String) }]);
  for (const call of [pdf!, html!, ordinaryPdf!]) {
    const doc = new DOMParser().parseFromString((call[1] as { html: string }).html, "text/html");
    expect(doc.querySelector("h3")?.textContent).toBe("子节");
    expect(doc.querySelector("a")?.getAttribute("href")).toBe("#%E5%AD%90%E8%8A%82");
    expect(doc.querySelector("main")?.hasAttribute("data-pdf-bookmarks")).toBe(call === pdf);
  }
});

it("页眉和页码只用于 PDF，普通 HTML 与原生页面参数保持原样", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const snapshot = { ...note, markdown: "# 检查报告" };
  const options = {
    ...defaultPdfExportOptions,
    pdfRunningText: { header: "${title}", footer: "第 ${pageNo} / ${pageCount} 页" },
  };
  await exportNote(snapshot, "pdf", options);
  await exportNote(snapshot, "html", options);

  const [pdf, html] = vi.mocked(invoke).mock.calls;
  expect(pdf).toEqual([
    "pdf_export",
    {
      title: "报告",
      options: defaultPdfExportOptions,
      html: expect.stringContaining("counter(page)"),
    },
  ]);
  expect(html).toEqual([
    "document_export_html",
    { title: "报告", html: expect.not.stringContaining("@top-center") },
  ]);
});

it("直接打印当前笔记，复用图片、表格、标题分页、编号和页眉页脚", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "document_export_image" ? "data:image/png;base64,iVBORw0KGgo=" : undefined,
  );
  const snapshot = {
    ...note,
    markdown: [
      "# 当前正文",
      "",
      "| 名称 | 数量 |",
      "| --- | ---: |",
      "| **条目** | 1 |",
      "",
      "![图](../assets/示意%20%23.png) ![远程](https://example.test/track.png)",
      "",
      "# 后续章节",
    ].join("\n"),
  };
  const pageOptions = {
    paper: "a5",
    orientation: "landscape",
    marginVerticalMm: 19.25,
    marginHorizontalMm: 22,
  } as const;
  const options = {
    ...pageOptions,
    pageBreakBeforeHeadings: true,
    includeBookmarks: true,
    pdfRunningText: { header: "${title}", footer: "第 ${pageNo} / ${pageCount} 页" },
  };
  expect(await printNote(snapshot, options, { includeHeadingNumbers: true })).toEqual({
    skippedAttachments: false,
  });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    [
      "document_export_image",
      {
        workspaceId: note.workspaceId,
        expectedWorkspaceRoot: note.workspaceRoot,
        notePath: note.notePath,
        source: "../assets/%E7%A4%BA%E6%84%8F%20%23.png",
      },
    ],
    ["document_print", { title: note.title, html: expect.any(String), options: pageOptions }],
  ]);
  const html = (vi.mocked(invoke).mock.calls[1]![1] as { html: string }).html;
  const rendered = new DOMParser().parseFromString(html, "text/html");
  const main = rendered.querySelector("main")!;
  expect(main.hasAttribute("data-pdf-bookmarks")).toBe(false);
  expect(main.querySelector("h1")?.textContent).toContain("当前正文");
  expect(main.querySelector("td > strong")?.textContent).toBe("条目");
  expect(main.querySelector('img[src^="data:image/png;base64,"]')).not.toBeNull();
  expect(
    main.querySelector(".qn-export-heading-page-start .qn-export-heading-number")?.textContent,
  ).toBe("2");
  expect(html).toContain("@top-center");
  expect(html).toContain("counter(page)");
  expect(html).not.toContain("https://example.test/track.png");
});

it("直接打印独立文档保留本地附件权限和失败说明，使用默认页面参数", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "external_document_export_image") throw new Error("合成附件已移除");
  });
  expect(await printNote(external)).toEqual({ skippedAttachments: true });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    [
      "external_document_export_image",
      { id: "external-session", source: "assets/%E4%B8%80%20%23.png" },
    ],
    [
      "document_print",
      { title: external.title, html: expect.any(String), options: defaultPdfExportOptions },
    ],
  ]);
  const html = (vi.mocked(invoke).mock.calls[1]![1] as { html: string }).html;
  const rendered = new DOMParser().parseFromString(html, "text/html");
  expect(rendered.querySelector("main > h1")?.textContent).toBe("未保存的内容");
  expect(rendered.querySelector(".qn-image-missing")?.textContent).toBe("[图片未嵌入：相对图]");
  expect(html).not.toMatch(/example\.test|private\.png|合成外部测试/);
});

it("直接打印请求失败时将错误返回给调用窗口", async () => {
  vi.mocked(invoke).mockRejectedValueOnce({
    code: "IO_ERROR",
    message: "无法打开系统打印窗口",
    retryable: true,
  });
  const snapshot = { ...note, markdown: "当前激活的文档" };
  await expect(printNote(snapshot)).rejects.toMatchObject({
    message: "无法打开系统打印窗口",
    retryable: true,
  });
  expect(vi.mocked(invoke)).toHaveBeenCalledExactlyOnceWith("document_print", {
    title: note.title,
    html: expect.stringContaining("当前激活的文档"),
    options: defaultPdfExportOptions,
  });
});

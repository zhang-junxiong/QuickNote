import { describe, expect, it } from "vitest";
import type { ExportNoteSnapshot } from "@/features/export/export-note";
import {
  getLastExportSettings,
  rememberExportSettings,
  type DocumentExportPreset,
} from "@/features/export/export-settings-history";

describe("per-document repeat export settings", () => {
  const html = { format: "html", includeHeadingNumbers: true } as const;

  it("keys a workspace preset by UUID, exact expected root and relative note path", () => {
    const note = {
      workspaceId: "workspace-export-test",
      workspaceRoot: "D:\\研发\\笔记",
      notePath: "设计/示例.md",
      title: "旧标题",
      markdown: "# 旧正文",
    } satisfies ExportNoteSnapshot;
    expect(getLastExportSettings(note)).toBeNull();
    rememberExportSettings(note, html);
    expect(getLastExportSettings({ ...note, title: "新标题", markdown: "# 新正文" })).toEqual(html);
    expect(getLastExportSettings({ ...note, workspaceId: "another-workspace" })).toBeNull();
    expect(getLastExportSettings({ ...note, workspaceRoot: "D:\\移动后\\笔记" })).toBeNull();
    expect(getLastExportSettings({ ...note, notePath: "设计/其他.md" })).toBeNull();
  });

  it("matches the external session and exact file independently of workspace documents", () => {
    const external = {
      externalDocumentId: "external-export-test",
      notePath: "D:\\外部\\file.md",
      title: "外部文件",
      markdown: "正文",
    } satisfies ExportNoteSnapshot;
    rememberExportSettings(external, html);
    expect(getLastExportSettings(external)).toEqual(html);
    expect(
      getLastExportSettings({ ...external, externalDocumentId: "reopened-session" }),
    ).toBeNull();
    expect(getLastExportSettings({ ...external, notePath: "D:\\外部\\renamed.md" })).toBeNull();
    expect(
      getLastExportSettings({
        workspaceId: external.externalDocumentId,
        workspaceRoot: "D:\\workspace",
        notePath: external.notePath,
        title: external.title,
        markdown: external.markdown,
      }),
    ).toBeNull();
  });

  it("snapshots all successful PDF options and replaces its preset with a later HTML save", () => {
    const note = {
      workspaceId: "workspace-pdf-test",
      workspaceRoot: "D:\\notes",
      notePath: "report.md",
      title: "报告",
      markdown: "# 报告",
    } satisfies ExportNoteSnapshot;
    const supplied = {
      format: "pdf",
      includeHeadingNumbers: false,
      pdfOptions: {
        paper: "a5",
        orientation: "landscape",
        marginVerticalMm: 10.5,
        marginHorizontalMm: 20,
        pageBreakBeforeHeadings: true,
        includeBookmarks: true,
        pdfRunningText: { header: "${title}", footer: "第 ${pageNo} 页" },
        destination: "D:\\never-retain.pdf",
      },
    } satisfies Omit<Extract<DocumentExportPreset, { format: "pdf" }>, "pdfOptions"> & {
      pdfOptions: Extract<DocumentExportPreset, { format: "pdf" }>["pdfOptions"] & {
        destination: string;
      };
    };
    rememberExportSettings(note, supplied);
    supplied.pdfOptions.marginVerticalMm = 39;
    supplied.pdfOptions.pdfRunningText.header = "错误编辑";
    const saved = getLastExportSettings(note);
    expect(saved).toEqual({
      format: "pdf",
      includeHeadingNumbers: false,
      pdfOptions: {
        paper: "a5",
        orientation: "landscape",
        marginVerticalMm: 10.5,
        marginHorizontalMm: 20,
        pageBreakBeforeHeadings: true,
        includeBookmarks: true,
        pdfRunningText: { header: "${title}", footer: "第 ${pageNo} 页" },
      },
    });
    if (saved?.format !== "pdf") throw new Error("没有找到上次 PDF 设置");
    saved.pdfOptions.pdfRunningText!.footer = "未保存修改";
    expect(getLastExportSettings(note)).toMatchObject({
      pdfOptions: { pdfRunningText: { footer: "第 ${pageNo} 页" } },
    });

    const next = { ...html, pdfOptions: supplied.pdfOptions, path: "D:\\never-retain.html" };
    rememberExportSettings(note, next);
    expect(getLastExportSettings(note)).toEqual(html);
  });
});

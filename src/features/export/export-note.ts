import { invokeCommand } from "@/services/ipc";
import { renderExportDocument, type DocumentExportOptions } from "./document-export";
import type { PdfRunningText } from "./pdf-running-text";

export type DocumentExportFormat = "html" | "pdf" | "docx";

export interface PdfExportOptions {
  paper: "a4" | "a5" | "letter";
  orientation: "portrait" | "landscape";
  marginVerticalMm: number;
  marginHorizontalMm: number;
  pageBreakBeforeHeadings?: boolean;
  includeBookmarks?: boolean;
  pdfRunningText?: PdfRunningText;
}

export const defaultPdfExportOptions: Readonly<PdfExportOptions> = {
  paper: "a4",
  orientation: "portrait",
  marginVerticalMm: 16,
  marginHorizontalMm: 18,
};

export type ExportNoteSnapshot = {
  title: string;
  markdown: string;
  notePath: string;
} & (
  | { workspaceId: string; workspaceRoot: string; externalDocumentId?: never }
  | { externalDocumentId: string; workspaceId?: never; workspaceRoot?: never }
);

const MAX_EMBEDDED_IMAGE_CHARS = 32 * 1024 * 1024;
const MAX_IMAGE_COUNT = 64;
const PDF_PAPER_DIMENSIONS_MM = {
  a4: [210, 297],
  a5: [148, 210],
  letter: [215.9, 279.4],
} as const;

type NoteOutputPresentation = Pick<DocumentExportOptions, "includeHeadingNumbers">;

function pdfPrintableWidthPx({ paper, orientation, marginHorizontalMm }: PdfExportOptions) {
  const widthMm = PDF_PAPER_DIMENSIONS_MM[paper][orientation === "portrait" ? 0 : 1];
  return ((widthMm - 2 * marginHorizontalMm) * 96) / 25.4;
}

async function prepareNoteOutput(
  note: ExportNoteSnapshot,
  format: DocumentExportFormat,
  pdfOptions: Readonly<PdfExportOptions>,
  { includeHeadingNumbers = false }: NoteOutputPresentation = {},
) {
  const { pageBreakBeforeHeadings = false, pdfRunningText, ...pageOptions } = pdfOptions;
  const notePath =
    note.externalDocumentId === undefined ? note.notePath : note.notePath.replace(/^.*[\\/]/, "");
  let imageChars = 0;
  let imageCount = 0;
  let skippedAttachments = false;
  const html = await renderExportDocument({
    markdown: note.markdown,
    title: note.title,
    notePath,
    format,
    includeHeadingNumbers,
    includeBookmarks: pageOptions.includeBookmarks,
    pageBreakBeforeHeadings: format === "pdf" && pageBreakBeforeHeadings,
    pdfRunningText:
      format === "pdf" && pdfRunningText
        ? { ...pdfRunningText, printableWidthPx: pdfPrintableWidthPx(pageOptions) }
        : undefined,
    readImage: async (source) => {
      if (imageCount >= MAX_IMAGE_COUNT || imageChars >= MAX_EMBEDDED_IMAGE_CHARS) {
        skippedAttachments = true;
        return null;
      }
      imageCount += 1;
      try {
        const image =
          note.externalDocumentId === undefined
            ? await invokeCommand<string>("document_export_image", {
                workspaceId: note.workspaceId,
                expectedWorkspaceRoot: note.workspaceRoot,
                notePath,
                source,
              })
            : await invokeCommand<string>("external_document_export_image", {
                id: note.externalDocumentId,
                source,
              });
        if (imageChars + image.length <= MAX_EMBEDDED_IMAGE_CHARS) {
          imageChars += image.length;
          return image;
        }
      } catch {
        // A missing or unsupported attachment is shown as text in the exported document.
      }
      skippedAttachments = true;
      return null;
    },
  });
  return { document: { title: note.title, html }, pageOptions, skippedAttachments };
}

export async function exportNote(
  note: ExportNoteSnapshot,
  format: DocumentExportFormat,
  pdfOptions?: PdfExportOptions,
  presentation?: NoteOutputPresentation,
) {
  const { document, pageOptions, skippedAttachments } = await prepareNoteOutput(
    note,
    format,
    pdfOptions ?? defaultPdfExportOptions,
    presentation,
  );
  if (format === "docx") {
    const { createWordDocument } = await import("./docx-export");
    const { base64, skippedImages } = await createWordDocument(document.html, note.title);
    const path = await invokeCommand<string | null>("document_export_docx", {
      title: note.title,
      base64,
    });
    return { path, skippedAttachments: skippedAttachments || skippedImages };
  }
  const path =
    format === "html"
      ? await invokeCommand<string | null>("document_export_html", document)
      : await invokeCommand<string | null>("pdf_export", {
          ...document,
          options: pdfOptions ? pageOptions : undefined,
        });
  return { path, skippedAttachments };
}

export async function printNote(
  note: ExportNoteSnapshot,
  pdfOptions: PdfExportOptions = defaultPdfExportOptions,
  presentation?: NoteOutputPresentation,
) {
  const { document, pageOptions, skippedAttachments } = await prepareNoteOutput(
    note,
    "pdf",
    { ...pdfOptions, includeBookmarks: false },
    presentation,
  );
  const { paper, orientation, marginVerticalMm, marginHorizontalMm } = pageOptions;
  await invokeCommand<void>("document_print", {
    ...document,
    options: { paper, orientation, marginVerticalMm, marginHorizontalMm },
  });
  return { skippedAttachments };
}

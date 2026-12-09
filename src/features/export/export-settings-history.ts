import type { ExportNoteSnapshot, PdfExportOptions } from "./export-note";

export type DocumentExportPreset =
  | { format: "html" | "docx"; includeHeadingNumbers: boolean }
  | { format: "pdf"; includeHeadingNumbers: boolean; pdfOptions: PdfExportOptions };

const presets = new Map<string, DocumentExportPreset>();

function keyFor(note: ExportNoteSnapshot): string {
  return note.externalDocumentId === undefined
    ? JSON.stringify(["workspace", note.workspaceId, note.workspaceRoot, note.notePath])
    : JSON.stringify(["external", note.externalDocumentId, note.notePath]);
}

function copyPreset(preset: DocumentExportPreset): DocumentExportPreset {
  const { format, includeHeadingNumbers } = preset;
  if (format !== "pdf") return { format, includeHeadingNumbers };

  const {
    paper,
    orientation,
    marginVerticalMm,
    marginHorizontalMm,
    pageBreakBeforeHeadings,
    includeBookmarks,
    pdfRunningText,
  } = preset.pdfOptions;
  return {
    format,
    includeHeadingNumbers,
    pdfOptions: {
      paper,
      orientation,
      marginVerticalMm,
      marginHorizontalMm,
      pageBreakBeforeHeadings,
      includeBookmarks,
      pdfRunningText: pdfRunningText
        ? { header: pdfRunningText.header, footer: pdfRunningText.footer }
        : undefined,
    },
  };
}

export function getLastExportSettings(note: ExportNoteSnapshot): DocumentExportPreset | null {
  const preset = presets.get(keyFor(note));
  return preset ? copyPreset(preset) : null;
}

/** Called after a successful save. Settings live only in this WebView. */
export function rememberExportSettings(
  note: ExportNoteSnapshot,
  preset: DocumentExportPreset,
): void {
  presets.set(keyFor(note), copyPreset(preset));
}

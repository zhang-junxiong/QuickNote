import type { EditorView } from "@codemirror/view";
import { clipboardDocument } from "./markdown/clipboard-origin";
import {
  applyClipboardFootnotes,
  inlineClipboardMode,
  pastePlainBody,
  prepareRichClipboardBody,
} from "./markdown/inline-clipboard";
import {
  pasteStandaloneTable,
  type StandaloneTablePasteResult,
} from "./markdown/table-paste-insert";
import { pastePlainTextAtTableCell, pasteTableClipboardAt } from "./markdown/table-widget";

async function readClipboard(clipboard: Clipboard, readRich: boolean, readImage: boolean) {
  if ((readRich || readImage) && clipboard.read) {
    let image = false;
    try {
      const [item] = await clipboard.read();
      if (item) {
        image = readImage && item.types.some((type) => type.startsWith("image/"));
        if (image && !readRich) return { image, html: "", text: "", tsv: "" };
        const read = async (type: string) => {
          if (!item.types.includes(type)) return "";
          try {
            return await (await item.getType(type)).text();
          } catch (error) {
            if (image) return "";
            throw error;
          }
        };
        const [html, text, tsv] = await Promise.all([
          read("text/html"),
          read("text/plain"),
          read("text/tab-separated-values"),
        ]);
        if (image || html || text || tsv) return { image, html, text, tsv };
      }
    } catch {
      if (image) return { image, html: "", text: "", tsv: "" };
      // Some clipboards permit text even when reading typed items is unavailable.
    }
  }
  return { image: false, html: "", text: await clipboard.readText(), tsv: "" };
}

function clipboardData({ html, text, tsv }: Awaited<ReturnType<typeof readClipboard>>) {
  const values: Record<string, string> = {
    "text/plain": text,
    "text/html": html,
    "text/tab-separated-values": tsv,
  };
  return { getData: (type: string) => values[type] ?? "" };
}

/** Keep the target captured before the clipboard permission prompt. */
function menuPasteTarget(view: EditorView) {
  const { doc, selection } = view.state;
  const inlineMode = view.state.facet(inlineClipboardMode);
  const documentScope = view.state.facet(clipboardDocument);
  const page = view.dom.ownerDocument;
  const clipboard = page.defaultView?.navigator.clipboard;
  if (!clipboard) throw new Error("无法读取剪贴板，请使用 Ctrl+V");
  const canPaste = () =>
    view.dom.isConnected &&
    view.hasFocus &&
    !view.state.readOnly &&
    !view.compositionStarted &&
    view.state.facet(inlineClipboardMode) === inlineMode &&
    view.state.facet(clipboardDocument) === documentScope &&
    view.state.doc === doc &&
    view.state.selection.eq(selection);
  return { page, clipboard, doc, canPaste };
}

export type TableMenuPasteResult = StandaloneTablePasteResult | "stale";

export async function pasteTableFromEditorMenu(view: EditorView): Promise<TableMenuPasteResult> {
  if (!view.state.facet(inlineClipboardMode) || view.state.readOnly || view.compositionStarted) {
    return "invalid-position";
  }
  const { clipboard, canPaste } = menuPasteTarget(view);
  if (!canPaste()) return "stale";
  const content = await readClipboard(clipboard, true, false);
  if (!canPaste()) return "stale";
  return pasteStandaloneTable(view, clipboardData(content), true);
}

export async function pasteFromEditorMenu(
  view: EditorView,
  plain: boolean,
  cell: HTMLTextAreaElement | null,
  pasteImage?: () => Promise<string | null>,
  insertClipboardImage?: () => void,
): Promise<boolean> {
  if (view.state.readOnly || view.compositionStarted || cell?.readOnly) return false;
  const cellValue = cell?.value;
  const start = cell?.selectionStart;
  const end = cell?.selectionEnd;
  const { page, clipboard, doc, canPaste } = menuPasteTarget(view);
  const isRich = !plain && (cell !== null || view.state.facet(inlineClipboardMode));
  const canReadImage = !plain && !cell && Boolean(pasteImage || insertClipboardImage);
  const content = await readClipboard(
    clipboard,
    isRich || (canReadImage && Boolean(insertClipboardImage)),
    canReadImage,
  );
  if (cell) {
    if (
      !cell.isConnected ||
      page.activeElement !== cell ||
      view.state.readOnly ||
      cell.readOnly ||
      view.state.doc !== doc ||
      cell.value !== cellValue ||
      cell.selectionStart !== start ||
      cell.selectionEnd !== end
    )
      return false;
    if (plain) return pastePlainTextAtTableCell(cell, content.text);
    if (pasteTableClipboardAt(cell, clipboardData(content))) return true;
    if (!content.text) return false;
    // Keep the browser's textarea undo and input handling for grid cells.
    return page.execCommand("insertText", false, content.text.replace(/\r\n?|\n/g, " "));
  }
  if (!canPaste()) return false;
  if (plain) return pastePlainBody(view, content.text);
  if (isRich && pasteStandaloneTable(view, clipboardData(content)) === "inserted") {
    return true;
  }
  const rich = isRich ? prepareRichClipboardBody(view, content.html) : null;
  const text = rich?.text || content.text;
  if (insertClipboardImage && content.image && !text && !content.tsv) {
    insertClipboardImage();
    return true;
  }
  const insert = content.image && pasteImage ? await pasteImage() : text;
  if (!insert || !canPaste()) return false;
  if (rich && (!content.image || !pasteImage) && applyClipboardFootnotes(view, rich.footnotes))
    return true;
  view.dispatch(view.state.replaceSelection(insert), {
    userEvent: "input.paste",
    scrollIntoView: true,
  });
  return true;
}

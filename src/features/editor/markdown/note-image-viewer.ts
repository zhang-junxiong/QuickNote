import { DocInput, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import MarkdownIt from "markdown-it";
import { buildAssetUrl, buildExternalAssetUrl } from "./asset-url";
import {
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceRelativePath,
  workspaceMarkdownPath,
} from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { resolveEditorMarkdownImage } from "./markdown-image-reference";
import { inlineMathToken, useMarkdownMath } from "./markdown-it-math";
import { scanMarkdownMath } from "./math-syntax";
import { parseNoteImageTag, type NoteImage } from "./note-image";
import { decodeTablePipes } from "./table-model";

export interface NoteImageViewItem {
  from: number;
  url: string;
  label: string;
  alt: string;
}

const rasterExtension = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const inlineMathParser = new MarkdownIt({ html: true });
useMarkdownMath(inlineMathParser);

export function noteImageViewItem(
  image: NoteImage,
  from: number,
  notePath: string,
  workspaceId: string | null,
  externalDocumentId: string | null = null,
): NoteImageViewItem | null {
  let filename: string;
  let url: string;
  if (externalDocumentId !== null) {
    if (!externalDocumentId.trim()) return null;
    const noteName = notePath.split(/[\\/]/).at(-1) ?? "";
    const source = image.src.replace(/^\.\//, "");
    const attachment = resolveWorkspaceAttachmentLink(noteName, source);
    // The external window may only walk ordinary components beneath its own directory.
    if (!attachment || source.split("/").length !== attachment.relativePath.split("/").length) {
      return null;
    }
    filename = attachment.relativePath.split("/").at(-1)!;
    url = buildExternalAssetUrl(externalDocumentId, image.src);
  } else {
    if (!workspaceId?.trim() || !resolveWorkspaceRelativePath(notePath, image.src)) return null;
    filename = decodeURIComponent(image.src.slice(image.src.lastIndexOf("/") + 1));
    url = buildAssetUrl(notePath, image.src, workspaceId);
  }
  if (!rasterExtension.test(filename)) return null;
  return {
    from,
    url,
    label: image.alt.trim() || image.title.trim() || filename,
    alt: image.alt,
  };
}

function inlineFormulas(text: string) {
  return (
    inlineMathParser
      .parseInline(text, {})[0]
      ?.children?.filter(({ type }) => type === inlineMathToken)
      .map(({ meta }) => meta as { from: number; to: number }) ?? []
  );
}

/** Read image occurrences from the whole note, independently of the rendered viewport. */
export function noteImageViewerItems(
  state: EditorState,
  notePath: string,
  workspaceId: string | null,
  externalDocumentId: string | null = null,
): NoteImageViewItem[] {
  if (
    externalDocumentId === null
      ? !workspaceId?.trim() || !workspaceMarkdownPath(notePath)
      : !externalDocumentId.trim() || !notePath
  ) {
    return [];
  }
  const { doc } = state;
  const tree = syntaxTreeAvailable(state, doc.length)
    ? syntaxTree(state)
    : quicknoteMarkdownParser.parse(new DocInput(doc));
  const math = scanMarkdownMath(doc.toString());
  const lineFormulas = new Map<number, ReturnType<typeof inlineFormulas>>();
  let formulaIndex = 0;
  const items: NoteImageViewItem[] = [];
  tree.iterate({
    enter({ name, from, to, node }) {
      if (name !== "Image" && name !== "QuickNoteImage") return;
      while (math[formulaIndex] && math[formulaIndex]!.to <= from) formulaIndex += 1;
      const formula = math[formulaIndex];
      if (formula && formula.from <= from && to <= formula.to) return false;

      const line = doc.lineAt(from);
      if (to <= line.to && line.text.includes("$")) {
        // Inline TeX can contain text that looks like a Markdown URL. The table/export
        // parser recognizes that formula before it tries to interpret the inner image.
        let formulas = lineFormulas.get(line.number);
        if (!formulas) {
          formulas = inlineFormulas(line.text);
          lineFormulas.set(line.number, formulas);
        }
        if (formulas.some((entry) => line.from + entry.from <= from && to <= line.from + entry.to))
          return false;
      }

      let source = state.sliceDoc(from, to);
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.name !== "Table") continue;
        source = decodeTablePipes(source);
        break;
      }
      const image =
        name === "Image" ? resolveEditorMarkdownImage(state, source) : parseNoteImageTag(source);
      const item =
        image && noteImageViewItem(image, from, notePath, workspaceId, externalDocumentId);
      if (item) items.push(item);
      return false;
    },
  });
  return items;
}

import { DocInput, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { resolveWorkspaceAttachmentLink } from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { resolveEditorMarkdownImage } from "./markdown-image-reference";
import {
  escapeImageAttribute,
  escapeMarkdownImageAlt,
  parseNoteImageTag,
  scanNoteImageTag,
  type NoteImage,
} from "./note-image";

export interface ImageMetadataFields {
  alt: string;
  title: string;
  path: string;
}

type ImageMetadataPlan =
  | { status: "ok"; insert: string; src: string; checkPath: boolean }
  | { status: "invalid-path" | "invalid-text" | "stale" };

type Edit = { from: number; to: number; text: string };

const rasterExtension = /\.(?:png|jpe?g|gif|webp|bmp)$/i;

export function imageMetadataFields(image: NoteImage): ImageMetadataFields {
  return { alt: image.alt, title: image.title, path: decodeURIComponent(image.src) };
}

function encodeRelativePath(path: string): string | null {
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !part || /[<>:"|?*\p{Cc}\p{Cs}]/u.test(part))) return null;
  return parts
    .filter((part) => part !== ".")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

function applyEdits(source: string, edits: Edit[]) {
  for (const { from, to, text } of edits.sort((left, right) => right.from - left.from)) {
    source = source.slice(0, from) + text + source.slice(to);
  }
  return source;
}

function updateImageTag(source: string, before: NoteImage, next: NoteImage) {
  const changed = new Map<string, string>(
    (["src", "alt", "title"] as const)
      .filter((field) => before[field] !== next[field])
      .map((field) => [field, next[field]] as const),
  );
  const edits: Edit[] = [];
  let attributesEnd = 0;
  scanNoteImageTag(source, 0, source.length, (name, from, to) => {
    attributesEnd = to + 1;
    const text = changed.get(name);
    if (text === undefined) return;
    changed.delete(name);
    edits.push({ from, to, text: escapeImageAttribute(text) });
  });
  if (changed.size) {
    const text = [...changed]
      .map(([name, value]) => ` ${name}="${escapeImageAttribute(value)}"`)
      .join("");
    edits.push({ from: attributesEnd, to: attributesEnd, text });
  }
  return applyEdits(source, edits);
}

function markdownTitle(title: string, delimiter = '"') {
  const escaped = escapeImageAttribute(title.replaceAll("\\", "\\\\"));
  if (delimiter === "(") return `(${escaped.replace(/[()]/g, "\\$&")})`;
  return delimiter + escaped + delimiter;
}

function updateMarkdownImage(source: string, node: SyntaxNode, before: NoteImage, next: NoteImage) {
  const [open, close] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  const from = node.from;
  const originalAlt = source.slice(open.to - from, close.from - from);
  const altChanged = before.alt !== next.alt;
  const alt = altChanged ? escapeMarkdownImageAlt(next.alt) : originalAlt;
  const edits: Edit[] = altChanged
    ? [{ from: open.to - from, to: close.from - from, text: alt }]
    : [];
  const url = node.getChild("URL");
  if (!url) {
    if (before.src !== next.src || before.title !== next.title) {
      const suffix = next.title ? ` ${markdownTitle(next.title)}` : "";
      return `![${alt}](${next.src}${suffix})`;
    }
    const label = node.getChild("LinkLabel");
    if (altChanged && (!label || source.slice(label.from - from, label.to - from) === "[]")) {
      edits.push({
        from: (label?.from ?? close.to) - from,
        to: (label?.to ?? close.to) - from,
        text: `[${originalAlt}]`,
      });
    }
    return applyEdits(source, edits);
  }

  if (before.src !== next.src) {
    const start = url.from - from;
    const text = source[start] === "<" ? `<${next.src}>` : next.src;
    edits.push({ from: start, to: url.to - from, text });
  }
  if (before.title !== next.title) {
    const title = node.getChild("LinkTitle");
    if (title) {
      const start = title.from - from;
      edits.push({
        from: start,
        to: title.to - from,
        text: next.title ? markdownTitle(next.title, source[start]) : "",
      });
    } else if (next.title) {
      const position = url.to - from;
      edits.push({ from: position, to: position, text: ` ${markdownTitle(next.title)}` });
    }
  }
  return applyEdits(source, edits);
}

export function planImageMetadataEdit(
  state: EditorState,
  from: number,
  to: number,
  notePath: string,
  fields: ImageMetadataFields,
): ImageMetadataPlan {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to <= from ||
    to > state.doc.length
  )
    return { status: "stale" };
  const tree = syntaxTreeAvailable(state, state.doc.length)
    ? syntaxTree(state)
    : quicknoteMarkdownParser.parse(new DocInput(state.doc));
  let node: SyntaxNode | null = tree.resolveInner(from, 1);
  while (
    node &&
    !(node.from === from && node.to === to && /^(Image|QuickNoteImage)$/.test(node.name))
  )
    node = node.parent;
  if (!node) return { status: "stale" };

  const source = state.sliceDoc(from, to);
  const html = node.name === "QuickNoteImage";
  const readImage = (value: string) =>
    html ? parseNoteImageTag(value) : resolveEditorMarkdownImage(state, value);
  const before = readImage(source);
  if (!before) return { status: "stale" };
  if (
    (fields.alt !== before.alt && /[\p{Cc}\p{Cs}]/u.test(fields.alt)) ||
    (fields.title !== before.title && /[\p{Cc}\p{Cs}]/u.test(fields.title))
  )
    return { status: "invalid-text" };

  const encoded =
    fields.path === imageMetadataFields(before).path ? before.src : encodeRelativePath(fields.path);
  const relative = encoded && resolveWorkspaceAttachmentLink(notePath, encoded)?.relativePath;
  if (!encoded || !relative || !rasterExtension.test(relative)) return { status: "invalid-path" };

  const checkPath = relative !== resolveWorkspaceAttachmentLink(notePath, before.src)?.relativePath;
  const src = checkPath ? encoded : before.src;
  const next = { src, alt: fields.alt, title: fields.title, width: before.width };
  const insert = html
    ? updateImageTag(source, before, next)
    : updateMarkdownImage(source, node, before, next);
  if (insert === null) return { status: "stale" };
  const after = readImage(insert);
  if (
    !after ||
    after.alt !== next.alt ||
    after.title !== next.title ||
    after.width !== next.width ||
    resolveWorkspaceAttachmentLink(notePath, after.src)?.relativePath !== relative
  )
    return { status: "invalid-text" };
  return { status: "ok", insert, src, checkPath };
}

import MarkdownIt from "markdown-it";
import { isRelativeAssetReference } from "./asset-url";

export interface NoteImage {
  src: string;
  alt: string;
  title: string;
  width: number | null;
}

export type ImageReferenceDefinitions = Readonly<Record<string, { href: string; title: string }>>;

interface NoteImageTag extends NoteImage {
  srcFrom: number;
  srcTo: number;
  end: number;
  inlineBoundary: boolean;
}

export const NOTE_IMAGE_MAX_WIDTH = 4096;

const markdown = new MarkdownIt();
const imageAttribute = /[ \t]+(src|alt|title|width)[ \t]*=[ \t]*(["'])/iy;
const entity = /&(?:[a-z][a-z\d]{1,31}|#\d{1,8}|#x[\da-f]{1,8});/gi;
// A bare HTML tag can start a CommonMark HTML block that consumes the next line.
// An adjacent empty comment keeps this image inline without changing visible text.
const inlineImageBoundary = "<!---->";

function safeImageSource(source: string): string | null {
  const path = source
    .trim()
    .replace(/^(?:\.\/)+/, "")
    .replace(/#/g, "%23");
  if (!isRelativeAssetReference(path) || /%(?:2f|5c)/i.test(path)) return null;
  try {
    const decoded = decodeURIComponent(path);
    if (!isRelativeAssetReference(decoded) || /[<>:"|?*\p{Cc}]/u.test(decoded)) return null;
  } catch {
    return null;
  }
  return path;
}

function decodeAttribute(value: string): string {
  return value.replace(entity, (match) => markdown.utils.unescapeAll(match));
}

function isImageWidth(width: number): boolean {
  return Number.isInteger(width) && width >= 1 && width <= NOTE_IMAGE_MAX_WIDTH;
}

/** Read one restricted image tag, returning offsets into the original source. */
export function scanNoteImageTag(
  source: string,
  from: number,
  limit = source.length,
  onAttribute?: (name: string, valueFrom: number, valueTo: number) => void,
): NoteImageTag | null {
  if (source.slice(from, from + 4).toLowerCase() !== "<img") return null;

  const attributes = new Map<string, string>();
  let position = from + 4;
  let srcFrom = -1;
  let srcTo = -1;
  while (position < limit) {
    imageAttribute.lastIndex = position;
    const match = imageAttribute.exec(source);
    if (!match || imageAttribute.lastIndex > limit) break;
    const name = match[1]!.toLowerCase();
    if (attributes.has(name)) return null;

    const quote = match[2];
    const start = imageAttribute.lastIndex;
    let end = start;
    while (end < limit && source[end] !== quote) {
      const character = source[end];
      if (character === "\n" || character === "\r" || character === "\0") return null;
      end += 1;
    }
    if (end === limit) return null;
    if (name === "src") {
      srcFrom = start;
      srcTo = end;
    }
    attributes.set(name, decodeAttribute(source.slice(start, end)));
    onAttribute?.(name, start, end);
    position = end + 1;
  }

  while (position < limit && (source[position] === " " || source[position] === "\t")) {
    position += 1;
  }
  if (source[position] === "/") position += 1;
  if (position >= limit || source[position] !== ">") return null;

  const src = safeImageSource(attributes.get("src") ?? "");
  const widthValue = attributes.get("width");
  const width = widthValue === undefined ? null : Number(/^(\d+)(?:px)?$/i.exec(widthValue)?.[1]);
  if (!src || (width !== null && !isImageWidth(width))) return null;
  const tagEnd = position + 1;
  const boundaryEnd = tagEnd + inlineImageBoundary.length;
  const inlineBoundary = boundaryEnd <= limit && source.startsWith(inlineImageBoundary, tagEnd);
  return {
    src,
    alt: attributes.get("alt") ?? "",
    title: attributes.get("title") ?? "",
    width,
    srcFrom,
    srcTo,
    end: inlineBoundary ? boundaryEnd : tagEnd,
    inlineBoundary,
  };
}

export function parseNoteImageTag(source: string): NoteImageTag | null {
  const tag = scanNoteImageTag(source, 0);
  return tag?.end === source.length ? tag : null;
}

/** Resolve one Markdown image using the same CommonMark grammar as export. */
export function parseMarkdownNoteImage(
  source: string,
  references?: ImageReferenceDefinitions,
): NoteImage | null {
  if (!source.startsWith("![")) return null;
  const tokens = markdown.parseInline(source, { references })[0]?.children;
  const token = tokens?.length === 1 && tokens[0]?.type === "image" ? tokens[0] : undefined;
  if (!token) return null;

  const src = safeImageSource(String(token.attrGet("src") ?? ""));
  if (!src) return null;
  const alt = markdown.renderer.renderInlineAsText(token.children ?? [], markdown.options, {});
  return { src, alt, title: String(token.attrGet("title") ?? ""), width: null };
}

function escapeAttributeLine(value: string): string {
  return value.replace(/[\r\n\t]/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function escapeImageAttribute(value: string): string {
  return escapeAttributeLine(
    markdown.utils.escapeHtml(value).replace(/'/g, "&#39;").replace(/\|/g, "&#124;"),
  );
}

export function escapeMarkdownImageAlt(value: string): string {
  return escapeImageAttribute(value).replace(/[\\[\]`*_~^=]/g, "\\$&");
}

export function formatNoteImage(
  image: NoteImage,
  width: number | null,
  keepInline = false,
): string {
  if (width !== null) {
    if (!isImageWidth(width)) throw new RangeError("Image width is out of range");
    const src = escapeImageAttribute(image.src);
    const alt = escapeImageAttribute(image.alt);
    const title = image.title ? ` title="${escapeImageAttribute(image.title)}"` : "";
    const boundary = keepInline ? inlineImageBoundary : "";
    return `<img src="${src}" alt="${alt}"${title} width="${width}">${boundary}`;
  }

  const alt = escapeMarkdownImageAlt(image.alt);
  const src = escapeImageAttribute(
    image.src.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/gu, encodeURIComponent),
  );
  const title = image.title ? ` "${escapeImageAttribute(image.title.replace(/\\/g, "\\\\"))}"` : "";
  return `![${alt}](${src}${title})`;
}

import { Facet } from "@codemirror/state";
import { noteDirectory } from "./asset-url";
import {
  isSafeExternalUrl,
  linkReferenceKey,
  resolveWorkspaceRelativePath,
  workspaceMarkdownPath,
} from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { escapeImageAttribute } from "./note-image";
import { rebaseNoteLinks } from "./rebase-note-links";

export interface ClipboardDocument {
  workspaceId: string;
  notePath: string;
}

type References = Readonly<Record<string, { href: string; title: string }>>;

const originAttribute = "data-quicknote-clipboard-document";
const maxHtmlLength = 2 * 1024 * 1024;
const maxPathLength = 4096;
const unsafeCharacter = /[\p{Cc}\p{Cs}]/u;

export const clipboardDocument = Facet.define<ClipboardDocument, ClipboardDocument | null>({
  combine: ([origin]) => origin ?? null,
});

function validOrigin(value: unknown): value is ClipboardDocument {
  if (!value || typeof value !== "object") return false;
  const { workspaceId, notePath } = value as Partial<ClipboardDocument>;
  return (
    typeof workspaceId === "string" &&
    /^[a-z0-9_-]{1,128}$/i.test(workspaceId) &&
    typeof notePath === "string" &&
    notePath.length <= maxPathLength &&
    !unsafeCharacter.test(notePath) &&
    workspaceMarkdownPath(notePath)
  );
}

export function sameClipboardWorkspace(
  source: ClipboardDocument | null,
  target: ClipboardDocument | null,
): boolean {
  return validOrigin(source) && validOrigin(target) && source.workspaceId === target.workspaceId;
}

/** Only workspace-relative metadata enters the rich clipboard. */
export function withClipboardOrigin(html: string, source: ClipboardDocument | null): string {
  if (!html || html.length >= maxHtmlLength || !validOrigin(source)) return html;
  const { workspaceId, notePath } = source;
  const metadata = escapeImageAttribute(JSON.stringify({ version: 1, workspaceId, notePath }));
  const wrapped = `<div ${originAttribute}="${metadata}">${html}</div>`;
  return wrapped.length <= maxHtmlLength ? wrapped : html;
}

export function readClipboardOrigin(html: string, document: Document): ClipboardDocument | null {
  if (html.length > maxHtmlLength || !html.toLowerCase().includes(originAttribute)) return null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const markers = template.content.querySelectorAll(`[${originAttribute}]`);
  const marker = markers[0];
  if (markers.length !== 1 || marker?.tagName !== "DIV" || marker.parentNode !== template.content)
    return null;
  // WebView clipboard HTML can include fragment comments and document metadata.
  for (const node of template.content.childNodes) {
    if (
      node === marker ||
      node.nodeType === Node.COMMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) ||
      ["META", "STYLE", "LINK", "TITLE"].includes(node.nodeName)
    )
      continue;
    return null;
  }
  const encoded = marker.getAttribute(originAttribute)!;
  if (encoded.length > maxPathLength * 2) return null;
  try {
    const value: unknown = JSON.parse(encoded);
    if (validOrigin(value) && "version" in value && value.version === 1) {
      const { workspaceId, notePath } = value;
      return { workspaceId, notePath };
    }
  } catch {
    // Clipboard HTML from any application can contain malformed metadata.
  }
  return null;
}

export function clipboardLocalImage(src: string, source: ClipboardDocument | null): boolean {
  if (!validOrigin(source) || src.length > maxPathLength || unsafeCharacter.test(src)) return false;
  const path = src.split(/[?#]/, 1)[0]!;
  return Boolean(resolveWorkspaceRelativePath(source.notePath, path));
}

function referenceUses(markdown: string, references: References) {
  const uses: { key: string; from: number; to: number }[] = [];
  if (!markdown.includes("[")) return uses;
  quicknoteMarkdownParser.parse(markdown).iterate({
    enter({ name, node }) {
      if (name !== "Link" && name !== "Image") return;
      const key = linkReferenceKey(node, (from, to) => markdown.slice(from, to))?.toUpperCase();
      const closer = node.getChildren("LinkMark")[1];
      if (key && closer && Object.hasOwn(references, key)) {
        uses.push({ key, from: closer.to, to: node.to });
      }
    },
  });
  return uses;
}

export function clipboardReferencesUsed(markdown: string, references: References): References {
  return Object.fromEntries(
    referenceUses(markdown, references).map(({ key }) => [key, references[key]!]),
  );
}

function inlineReferences(markdown: string, source: ClipboardDocument, references: References) {
  const edits = referenceUses(markdown, references).sort((left, right) => left.from - right.from);
  const output: string[] = [];
  let end = 0;
  for (const { key, from, to } of edits) {
    const { href, title } = references[key]!;
    if (
      from < end ||
      unsafeCharacter.test(href) ||
      unsafeCharacter.test(title.replace(/[\t\r\n]/g, ""))
    )
      continue;
    if (!isSafeExternalUrl(href) && !href.startsWith("#") && !clipboardLocalImage(href, source))
      continue;
    const label = title ? ` "${escapeImageAttribute(title.replaceAll("\\", "\\\\"))}"` : "";
    output.push(markdown.slice(end, from), `(<${escapeImageAttribute(href)}>${label})`);
    end = to;
  }
  return output.join("") + markdown.slice(end);
}

export function rebaseClipboardMarkdown(
  markdown: string,
  source: ClipboardDocument | null,
  target: ClipboardDocument | null,
  references?: References,
): string {
  if (!markdown.includes("[") && !/<img\b/i.test(markdown)) return markdown;
  if (!source || !target || !sameClipboardWorkspace(source, target)) return markdown;
  if (source.notePath.toLowerCase() === target.notePath.toLowerCase()) return markdown;
  const portable = references ? inlineReferences(markdown, source, references) : markdown;
  return rebaseNoteLinks(portable, source.notePath, noteDirectory(target.notePath));
}

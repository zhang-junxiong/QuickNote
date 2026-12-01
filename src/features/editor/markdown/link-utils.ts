import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import MarkdownIt from "markdown-it";
import { quicknoteMarkdownParser } from "./markdown-extensions";

export interface LinkInfo {
  from: number;
  to: number;
  url: string;
  text: string;
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const PRIVATE_FOLDERS = new Set([".git", ".quicknote", ".quicknote-wiki"]);
const ATTACHMENT_EXTENSION =
  /\.(?:pdf|txt|csv|docx|xlsx|pptx|png|jpe?g|gif|webp|bmp|mp3|wav|flac|mp4|webm)$/i;
const INTERNAL_DIRECTORY_NAMES = new Set([
  "node_modules",
  "target",
  "dist",
  "trash",
  "logs",
  "cache",
  "caches",
  "temp",
  "tmp",
  "$recycle.bin",
  "system volume information",
]);
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i;
const unescape = new MarkdownIt().utils.unescapeAll;

export function workspaceMarkdownPath(path: string): boolean {
  return (
    /\.(?:md|markdown)$/i.test(path) &&
    path
      .split("/")
      .every((part) => validComponent(part) && !PRIVATE_FOLDERS.has(part.toLowerCase()))
  );
}

function validComponent(part: string) {
  return (
    Boolean(part) &&
    !/[<>:"/\\|?*]/.test(part) &&
    !/[. ]$/.test(part) &&
    ![...part].some((character) => character.charCodeAt(0) < 32)
  );
}

export function externalMarkdownPath(path: string): boolean {
  return (
    /^(?:[a-z]:[\\/]|\/|\\\\[^\\/]+[\\/][^\\/]+[\\/])/i.test(path) &&
    /\.(?:md|markdown)$/i.test(path)
  );
}

function relativeMarkdownLinkFolders(href: string): string[] | null {
  if (/\p{Cc}/u.test(href)) return null;
  const trimmed = href.trim();
  const boundary = trimmed.indexOf("#");
  const encodedPath = boundary < 0 ? trimmed : trimmed.slice(0, boundary);
  if (!encodedPath) return null;
  try {
    if (boundary >= 0 && /\p{Cc}/u.test(decodeURIComponent(trimmed.slice(boundary + 1))))
      return null;
    const parts = encodedPath.split("/");
    const file = decodeURIComponent(parts.pop()!);
    const ordinary = (part: string) =>
      validComponent(part) &&
      !part.startsWith(".") &&
      !WINDOWS_RESERVED_NAME.test(part.split(".", 1)[0]!.trim()) &&
      !/\p{Cc}/u.test(part);
    return file &&
      ordinary(file) &&
      (/\.(?:md|markdown)$/i.test(file) || !file.includes(".")) &&
      parts.every((part) => {
        if (part === "." || part === "..") return true;
        const folder = decodeURIComponent(part);
        return ordinary(folder) && !INTERNAL_DIRECTORY_NAMES.has(folder.toLowerCase());
      })
      ? parts
      : null;
  } catch {
    return null;
  }
}

/** Recognize a relative note link in an external document; disk resolution is native. */
export function isExternalMarkdownLink(notePath: string, href: string): boolean {
  return externalMarkdownPath(notePath) && relativeMarkdownLinkFolders(href) !== null;
}

/** Workspace links that climb above the root require an explicit open confirmation. */
export function isOutboundWorkspaceMarkdownLink(notePath: string, href: string): boolean {
  if (!workspaceMarkdownPath(notePath)) return false;
  const folders = relativeMarkdownLinkFolders(href);
  if (!folders) return false;
  let depth = notePath.split("/").length - 1;
  for (const folder of folders) {
    if (folder === "..") {
      if (depth === 0) return true;
      depth -= 1;
    } else if (folder !== ".") {
      depth += 1;
    }
  }
  return false;
}

/** Decode path components individually while keeping the destination within the workspace. */
export function resolveWorkspaceRelativePath(fromPath: string, encodedPath: string): string | null {
  if (!workspaceMarkdownPath(fromPath)) return null;
  const path = encodedPath.trim();
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes(":")) return null;
  const destination = fromPath.split("/").slice(0, -1);
  try {
    for (const segment of path.split("/")) {
      const part = decodeURIComponent(segment);
      if (part === ".") continue;
      if (part === "..") {
        if (!destination.length) return null;
        destination.pop();
        continue;
      }
      if (!validComponent(part) || PRIVATE_FOLDERS.has(part.toLowerCase())) return null;
      destination.push(part);
    }
  } catch {
    return null;
  }
  return destination.join("/") || null;
}

function workspaceLinkParts(fromPath: string, href: string) {
  const boundary = href.indexOf("#");
  const path = (boundary < 0 ? href : href.slice(0, boundary)).trim();
  const fragment = boundary < 0 ? null : href.slice(boundary + 1);
  const relativePath = resolveWorkspaceRelativePath(fromPath, path);
  return relativePath ? { path, relativePath, fragment } : null;
}

/** Resolve links whose Markdown extension is already known, including in offline exports. */
export function resolveWorkspaceMarkdownLink(fromPath: string, href: string) {
  const parts = workspaceLinkParts(fromPath, href);
  if (!parts || !workspaceMarkdownPath(parts.relativePath)) return null;
  return { relativePath: parts.relativePath, fragment: parts.fragment };
}

/** Describe a workspace link for native resolution, optionally allowing an omitted extension. */
export function resolveWorkspaceDocumentLink(fromPath: string, href: string) {
  const parts = workspaceLinkParts(fromPath, href);
  if (!parts) return null;
  const { path, relativePath, fragment } = parts;
  const inferMarkdownExtension = !workspaceMarkdownPath(relativePath);
  if (inferMarkdownExtension) {
    // Components were percent-decoded and checked by resolveWorkspaceRelativePath.
    // In particular a terminal dot path must not turn a directory into a note name.
    const basename = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
    if (!basename || basename.includes(".")) return null;
  }
  return { relativePath, fragment, inferMarkdownExtension };
}

function attachmentPathComponent(part: string) {
  return (
    !part.startsWith(".") &&
    !INTERNAL_DIRECTORY_NAMES.has(part.toLowerCase()) &&
    !WINDOWS_RESERVED_NAME.test(part.split(".", 1)[0]!.trim()) &&
    !/\p{Cc}/u.test(part)
  );
}

/** External attachments use ordinary paths below the document's own directory. */
export function isExternalAttachmentLink(notePath: string, href: string): boolean {
  if (!externalMarkdownPath(notePath) || /[#?\p{Cc}]/u.test(href)) return false;
  const encoded = href.trim().replace(/^\.\//, "");
  try {
    const parts = encoded.split("/").map((part) => decodeURIComponent(part));
    return (
      ATTACHMENT_EXTENSION.test(parts.at(-1) ?? "") &&
      parts.every((part) => validComponent(part) && attachmentPathComponent(part))
    );
  } catch {
    return false;
  }
}

export function isExternalLocalLink(notePath: string, href: string): boolean {
  return isExternalMarkdownLink(notePath, href) || isExternalAttachmentLink(notePath, href);
}

/** Classify a local attachment link; the native opener separately validates the file on disk. */
export function resolveWorkspaceAttachmentLink(
  fromPath: string,
  href: string,
): { relativePath: string } | null {
  if (/\p{Cc}/u.test(href)) return null;
  const parts = workspaceLinkParts(fromPath, href);
  if (!parts || parts.fragment !== null) return null;
  // Check the decoded terminal component, not a parent left by a final /. or /...
  const filename = decodeURIComponent(parts.path.slice(parts.path.lastIndexOf("/") + 1));
  if (
    !ATTACHMENT_EXTENSION.test(filename) ||
    !fromPath.split("/").every(attachmentPathComponent) ||
    !parts.relativePath.split("/").every(attachmentPathComponent)
  ) {
    return null;
  }
  return { relativePath: parts.relativePath };
}

export function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_PROTOCOLS.has(parsed.protocol)) return false;
    if (parsed.protocol === "mailto:") return parsed.pathname.length > 0;
    return parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Classify a link for the editor; native openers still validate files and permissions. */
export function isNavigableEditorLink(notePath: string, url: string): boolean {
  return (
    url.startsWith("#") ||
    isSafeExternalUrl(url) ||
    isExternalLocalLink(notePath, url) ||
    isOutboundWorkspaceMarkdownLink(notePath, url) ||
    Boolean(
      resolveWorkspaceDocumentLink(notePath, url) || resolveWorkspaceAttachmentLink(notePath, url),
    )
  );
}

function linkNodeAt(state: EditorState, position: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(
    Math.max(0, Math.min(position, state.doc.length)),
    1,
  );
  while (node) {
    if (node.name === "Image") return null;
    if (
      node.name === "Link" ||
      node.name === "Autolink" ||
      (node.name === "URL" && !["Link", "Autolink", "Image"].includes(node.parent?.name ?? ""))
    )
      return node;
    node = node.parent;
  }
  return null;
}

export function findLinkAt(state: EditorState, position: number): LinkInfo | null {
  const node = linkNodeAt(state, position);
  if (!node) return null;
  const references =
    node.name === "Link" && !node.getChild("URL")
      ? linkReferences(
          state,
          syntaxTreeAvailable(state, state.doc.length)
            ? syntaxTree(state)
            : quicknoteMarkdownParser.parse(state.doc.toString()),
        )
      : undefined;
  const url = linkUrlFromNode(state, node, references);
  if (!url) return null;
  return {
    from: node.from,
    to: node.to,
    url,
    text: state.sliceDoc(node.from, node.to),
  };
}

export function referenceKey(label: string) {
  return unescape(label).trim().replace(/\s+/g, " ").toUpperCase().toLowerCase();
}

export function linkReferenceKey(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
  normalize = referenceKey,
): string | null {
  const label = node.getChild("LinkLabel");
  const [open, close, direct] = node.getChildren("LinkMark");
  if (direct || !open || !close) return null;
  const explicit = label ? slice(label.from + 1, label.to - 1) : "";
  return normalize(explicit || slice(open.to, close.from));
}

function extractDestination(state: EditorState, node: SyntaxNode): string {
  const source = state.sliceDoc(node.from, node.to).trim();
  return unescape(source.startsWith("<") && source.endsWith(">") ? source.slice(1, -1) : source);
}

export function linkReferences(state: EditorState, tree: Tree): ReadonlyMap<string, string> {
  const references = new Map<string, string>();
  tree.iterate({
    enter({ name, node }) {
      if (name !== "LinkReference") return;
      const label = node.getChild("LinkLabel");
      const destination = node.getChild("URL");
      if (!label || !destination) return;
      const key = referenceKey(state.sliceDoc(label.from + 1, label.to - 1));
      if (key && !references.has(key)) references.set(key, extractDestination(state, destination));
      return false;
    },
  });
  return references;
}

export function linkUrlFromNode(
  state: EditorState,
  node: SyntaxNode,
  references?: ReadonlyMap<string, string>,
): string | null {
  const urlNode = node.name === "URL" ? node : node.getChild("URL");
  if (urlNode) {
    const url = extractDestination(state, urlNode);
    if (node.name === "Autolink" && /^[^\s:@]+@[^\s:@]+$/.test(url)) return `mailto:${url}`;
    return url || null;
  }
  if (node.name !== "Link" || !references) return null;
  const key = linkReferenceKey(node, (from, to) => state.sliceDoc(from, to));
  return key ? (references.get(key) ?? null) : null;
}

export function isLinkNode(name: string): boolean {
  return name === "Link" || name === "Autolink";
}

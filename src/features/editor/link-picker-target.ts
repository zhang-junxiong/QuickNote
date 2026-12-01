import {
  decodeDocumentFragment,
  describeDocumentHeadings,
  documentHeadingsWithAnchors,
} from "@/features/notes/document-outline";
import type { NoteSummary } from "@/types/api";
import { relativeAssetFromWorkspace } from "./markdown/asset-url";
import {
  externalMarkdownPath,
  isExternalLocalLink,
  isOutboundWorkspaceMarkdownLink,
  isSafeExternalUrl,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  resolveWorkspaceMarkdownLink,
  workspaceMarkdownPath,
} from "./markdown/link-utils";

export interface LinkPickerHeading {
  label: string;
  fragment: string;
  level: number;
  context?: string;
}

export interface LinkPickerCatalog {
  notes: NoteSummary[];
  readMarkdown?(path: string): Promise<string>;
  pickAttachment?: () => Promise<LinkPickerAttachment | null>;
}

export interface LinkPickerAttachment {
  href: string;
  label: string;
}

function normalizedFragment(fragment: string | null, external = false): string | null {
  if (fragment === null) return null;
  if (fragment === "") return "#";
  const decoded = decodeDocumentFragment(fragment);
  return decoded && !(external && /\p{Cc}/u.test(decoded))
    ? "#" + encodeURIComponent(decoded)
    : null;
}

export function linkPickerLocalTarget(sourcePath: string, href: string) {
  const external = externalMarkdownPath(sourcePath);
  if ((!external && !workspaceMarkdownPath(sourcePath)) || /\p{Cc}/u.test(href)) return null;
  href = href.trim();
  if (href.startsWith("#")) {
    const fragment = normalizedFragment(href.slice(1), external);
    return fragment === null ? null : { path: sourcePath, fragment };
  }
  if (external) return null;
  const resolved = resolveWorkspaceMarkdownLink(sourcePath, href);
  if (!resolved) return null;
  const fragment = normalizedFragment(resolved.fragment);
  if (resolved.fragment !== null && fragment === null) return null;
  return { path: resolved.relativePath, fragment };
}

export function isLinkPickerHref(sourcePath: string, href: string): boolean {
  if (/\p{Cc}/u.test(href)) return false;
  if (linkPickerLocalTarget(sourcePath, href) || isSafeExternalUrl(href)) return true;
  if (externalMarkdownPath(sourcePath)) return isExternalLocalLink(sourcePath, href);
  if (
    isOutboundWorkspaceMarkdownLink(sourcePath, href) ||
    resolveWorkspaceAttachmentLink(sourcePath, href)
  )
    return true;
  const alias = resolveWorkspaceDocumentLink(sourcePath, href.trim());
  return Boolean(
    alias?.inferMarkdownExtension &&
    (alias.fragment === null || normalizedFragment(alias.fragment) !== null),
  );
}

export function formatLinkPickerTarget(
  sourcePath: string,
  targetPath: string,
  fragment: string | null,
): string | null {
  const external = externalMarkdownPath(sourcePath);
  if (
    external
      ? sourcePath !== targetPath
      : !workspaceMarkdownPath(sourcePath) || !workspaceMarkdownPath(targetPath)
  )
    return null;
  const anchor = fragment?.startsWith("#") ? normalizedFragment(fragment.slice(1), external) : null;
  if (fragment !== null && anchor === null) return null;
  if (external || sourcePath.toLowerCase() === targetPath.toLowerCase()) return anchor ?? "#";
  return encodedRelativeTarget(sourcePath, targetPath) + (anchor ?? "");
}

function encodedRelativeTarget(sourcePath: string, targetPath: string): string {
  return relativeAssetFromWorkspace(sourcePath, targetPath)
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

export function formatLinkPickerAttachment(
  sourcePath: string,
  targetPath: string,
): LinkPickerAttachment | null {
  const href = encodedRelativeTarget(sourcePath, targetPath);
  const label = targetPath.split("/").at(-1);
  return label && resolveWorkspaceAttachmentLink(sourcePath, href)?.relativePath === targetPath
    ? { href, label }
    : null;
}

export function linkPickerHeadings(markdown: string): LinkPickerHeading[] {
  const headings = documentHeadingsWithAnchors(markdown);
  const fragments = new Map(
    headings.flatMap(({ position, href }) => (href ? [[position, href] as const] : [])),
  );
  return describeDocumentHeadings(headings, ({ position }) => fragments.has(position)).map(
    ({ position, ...heading }) => ({ ...heading, fragment: fragments.get(position)! }),
  );
}

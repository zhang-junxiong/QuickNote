import MarkdownIt from "markdown-it";
import {
  linkReferenceKey,
  referenceKey,
  resolveWorkspaceDocumentLink,
  resolveWorkspaceRelativePath,
} from "./link-utils";
import { quicknoteMarkdownParser } from "./markdown-extensions";
import { escapeImageAttribute, parseNoteImageTag } from "./note-image";

const unescape = new MarkdownIt().utils.unescapeAll;
const destinations = new Set(["Image", "Link", "LinkReference"]);

function directory(path: string) {
  return path.split("/").slice(0, -1);
}

function encodeSegment(part: string) {
  return encodeURIComponent(part).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeDestinationSyntax(part: string) {
  return part.replace(/[&<>"()|\\\s\p{C}]/gu, (char) =>
    char === "&" ? "&amp;" : encodeSegment(char),
  );
}

function isAbsoluteDestination(path: string) {
  return /^(?:[/\\]|%(?:2f|5c)|[a-z][\da-z+.-]*:)/i.test(path.trimStart());
}

function relativeFrom(parent: string[], target: string[]) {
  let shared = 0;
  while (
    shared < parent.length &&
    shared < target.length &&
    parent[shared]!.toLowerCase() === target[shared]!.toLowerCase()
  ) {
    shared += 1;
  }
  return [
    ...Array<string>(parent.length - shared).fill(".."),
    ...target.slice(shared).map(encodeSegment),
  ].join("/");
}

/** Rebase links and images when saving a copy in a different directory. */
export function rebaseNoteLinks(
  markdown: string,
  sourceNote: string,
  targetParent: string,
): string {
  return rebaseLinks(markdown, sourceNote, targetParent, false).content;
}

/** The native move must verify inferred self-links against the original directory. */
export function rebaseMovedNoteLinks(markdown: string, sourceNote: string, targetParent: string) {
  return rebaseLinks(markdown, sourceNote, targetParent, true);
}

export interface OrganizationLinks {
  resolveNote(path: string, infer: boolean): string | undefined;
  remap(path: string): string;
  reference?(path: string): void;
}

export function organizeLinks(
  markdown: string,
  source: string,
  destination: string,
  links: OrganizationLinks,
) {
  return rebaseLinks(markdown, source, directory(destination).join("/"), true, links).content;
}

function rebaseLinks(
  markdown: string,
  sourceNote: string,
  targetParent: string,
  moving: boolean,
  links?: OrganizationLinks,
) {
  const sourceParent = directory(sourceNote);
  const dest = targetParent ? targetParent.split("/") : [];
  let rewriteExtensionlessSelfLinks = false;
  const sameParent = sourceParent.join("/").toLowerCase() === targetParent.toLowerCase();
  if (!links && sameParent) {
    return { content: markdown, rewriteExtensionlessSelfLinks };
  }
  const sourcePath = sourceNote.toLowerCase();
  const sourceStem = sourcePath.replace(/\.(?:md|markdown)$/, "");

  function rebaseDestination(url: string, inferSelf = false, referenced = inferSelf) {
    const boundary = url.search(/[?#]/);
    const path = boundary < 0 ? url : url.slice(0, boundary);
    if (!path || isAbsoluteDestination(path)) return null;
    const suffix = boundary < 0 ? "" : url.slice(boundary);
    const trailingSlash = path.endsWith("/");
    const resolved = resolveWorkspaceRelativePath(sourceNote, path.replace(/\/$/, ""));
    if (resolved) {
      if (links) {
        const inferred =
          !trailingSlash &&
          inferSelf &&
          resolveWorkspaceDocumentLink(sourceNote, url)?.inferMarkdownExtension;
        const known = trailingSlash ? undefined : links.resolveNote(resolved, !!inferred);
        if (known && referenced) links.reference?.(known);
        const oldTarget = known ?? resolved;
        const newTarget = links.remap(oldTarget);
        if (sameParent && newTarget === oldTarget) return null;
        const oldRelative = relativeFrom(sourceParent, oldTarget.split("/"));
        const newRelative = relativeFrom(dest, newTarget.split("/"));
        if (oldRelative === newRelative && !(inferred && known && !sameParent)) return null;
        return (newRelative || ".") + (trailingSlash ? "/" : "") + suffix;
      }
      if (moving && !trailingSlash) {
        const resolvedPath = resolved.toLowerCase();
        const inferredSelf =
          inferSelf &&
          resolvedPath === sourceStem &&
          resolveWorkspaceDocumentLink(sourceNote, url)?.inferMarkdownExtension === true;
        if (resolvedPath === sourcePath || inferredSelf) {
          rewriteExtensionlessSelfLinks ||= inferredSelf;
          return encodeSegment(sourceNote.slice(sourceNote.lastIndexOf("/") + 1)) + suffix;
        }
      }
      const rebased = relativeFrom(dest, resolved.split("/")) || ".";
      return rebased + (trailingSlash ? "/" : "") + suffix;
    }
    // Keep an unresolved relative target anchored to the original directory, too.
    // In particular, a path escaping the source must not become local at another depth.
    if (sameParent) return null;
    const sourcePrefix = relativeFrom(dest, sourceParent);
    return [sourcePrefix, path].filter(Boolean).join("/") + suffix;
  }

  const tree = quicknoteMarkdownParser.parse(markdown);
  const imageReferences = new Set<string>();
  const textReferences = new Set<string>();
  const seenDefinitions = new Set<string>();
  if (moving) {
    tree.iterate({
      enter({ name, node }) {
        if ((name !== "Image" && !(links && name === "Link")) || node.getChild("URL")) return;
        const key = linkReferenceKey(node, (from, to) => markdown.slice(from, to));
        if (key) (name === "Image" ? imageReferences : textReferences).add(key);
      },
    });
  }

  const replacements: Array<{ from: number; to: number; insert: string }> = [];
  tree.iterate({
    enter({ name, node }) {
      if (name === "QuickNoteImage") {
        const image = parseNoteImageTag(markdown.slice(node.from, node.to));
        if (image) {
          const insert = rebaseDestination(image.src);
          if (insert !== null) {
            replacements.push({
              from: node.from + image.srcFrom,
              to: node.from + image.srcTo,
              insert: escapeImageAttribute(insert),
            });
          }
        }
        return;
      }
      const parent = node.parent;
      if (name !== "URL" || !parent || !destinations.has(parent.name)) return;
      const label = parent.name === "LinkReference" ? parent.getChild("LinkLabel") : null;
      const key = label && referenceKey(markdown.slice(label.from + 1, label.to - 1));
      const textDefinition = !!key && textReferences.has(key) && !seenDefinitions.has(key);
      if (key) seenDefinitions.add(key);
      const inferSelf =
        parent.name === "Link" || (!!key && (!imageReferences.has(key) || textDefinition));
      const raw = markdown.slice(node.from, node.to);
      const brackets = raw.startsWith("<") && raw.endsWith(">");
      // Markdown entity and backslash decoding precede URL parsing. Keep percent
      // escapes intact so %23 is still a path character, separate from a fragment.
      const url = unescape(brackets ? raw.slice(1, -1) : raw);
      const rebased = rebaseDestination(url, inferSelf, parent.name === "Link" || textDefinition);
      if (rebased === null) return;
      const insert = encodeDestinationSyntax(rebased);
      replacements.push({
        from: node.from,
        to: node.to,
        insert: brackets ? `<${insert}>` : insert,
      });
    },
  });

  let previousEnd = 0;
  const parts = [];
  for (const { from, to, insert } of replacements) {
    parts.push(markdown.slice(previousEnd, from), insert);
    previousEnd = to;
  }
  return { content: parts.join("") + markdown.slice(previousEnd), rewriteExtensionlessSelfLinks };
}

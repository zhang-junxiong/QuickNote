const wikiDirectory = ".quicknote-wiki";
const metadataNames = new Set([".git", ".quicknote"]);

interface WikiLink {
  kind: "wiki";
  sourceRoot: string;
  document: string;
}

export function wikiDocumentPath(sourceRoot: string, document: string): string {
  return [sourceRoot, wikiDirectory, document].filter(Boolean).join("/");
}

/** 已发布文档之间的路径遵循工作区相对路径，后端仍会重新核验目录归属。 */
export function parseWikiDocumentPath(relative: string): WikiLink | undefined {
  const segments = relative.split("/");
  const position = segments.findIndex((segment) => segment.toLowerCase() === wikiDirectory);
  if (position < 0 || segments.length === position + 1) return undefined;
  const document = segments.slice(position + 1);
  if (document.some((part) => part.toLowerCase() === "metadata" || part.startsWith("."))) {
    return undefined;
  }
  return {
    kind: "wiki",
    sourceRoot: segments.slice(0, position).join("/"),
    document: document.join("/"),
  };
}

/** 只解析本地 Markdown 链接。以分段解码避免编码斜杠改变路径边界。 */
export function resolveWikiLink(
  fromPath: string,
  href: string,
): WikiLink | { kind: "note"; relativePath: string } | undefined {
  const path = href.trim().split("#", 1)[0] ?? "";
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes(":")) {
    return undefined;
  }
  const destination = fromPath.split("/").slice(0, -1);
  try {
    for (const encoded of path.split("/")) {
      const component = decodeURIComponent(encoded);
      if (component === ".") continue;
      if (component === "..") {
        if (!destination.length) return undefined;
        destination.pop();
        continue;
      }
      if (
        !component ||
        /[/\\:]/.test(component) ||
        Array.from(component).some((character) => character.charCodeAt(0) < 32) ||
        metadataNames.has(component.toLowerCase())
      ) {
        return undefined;
      }
      destination.push(component);
    }
  } catch {
    return undefined;
  }
  const relativePath = destination.join("/");
  if (!/\.(?:md|markdown)$/i.test(relativePath)) return undefined;
  const wiki = parseWikiDocumentPath(relativePath);
  if (wiki) return wiki;
  if (destination.some((segment) => segment.toLowerCase() === wikiDirectory)) return undefined;
  return { kind: "note", relativePath };
}

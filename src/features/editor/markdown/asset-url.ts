const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** 前端只做快速拒绝；最终安全性由 Rust canonicalize + 工作区校验决定。 */
export function isRelativeAssetReference(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (URI_SCHEME.test(trimmed)) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) return false;
  if (trimmed.includes("\\") || trimmed.includes("\0")) return false;
  return trimmed.split("/").every((segment) => segment !== "" && segment !== ".");
}

export function buildAssetUrl(notePath: string, src: string, workspaceId?: string | null): string {
  const base = `http://qnasset.localhost/?note=${encodeURIComponent(notePath)}&src=${encodeURIComponent(src)}`;
  // 多工作区下必须带上工作区标识，否则附件会按当前工作区解析。
  return workspaceId ? `${base}&ws=${encodeURIComponent(workspaceId)}` : base;
}

export function buildExternalAssetUrl(docId: string, src: string): string {
  return `http://qnasset.localhost/?doc=${encodeURIComponent(docId)}&src=${encodeURIComponent(src)}`;
}

/** 把工作区相对附件路径转换为相对当前笔记目录的 Markdown 路径。 */
export function relativeAssetFromWorkspace(notePath: string, workspaceRelative: string): string {
  const noteParts = notePath.split("/").filter(Boolean);
  const assetParts = workspaceRelative.split("/").filter(Boolean);
  noteParts.pop();
  let common = 0;
  while (
    common < noteParts.length &&
    common < assetParts.length &&
    noteParts[common] === assetParts[common]
  ) {
    common += 1;
  }
  const parents = Array.from({ length: noteParts.length - common }, () => "..");
  return [...parents, ...assetParts.slice(common)].join("/");
}

export function noteDirectory(notePath: string): string {
  const parts = notePath.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

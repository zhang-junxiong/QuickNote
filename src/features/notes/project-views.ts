import type { SearchOptions } from "@/types/api";

export interface ProjectView {
  name: string;
  paths: string[];
  active: string;
  folder: string | null;
  query: string;
  options: SearchOptions;
}

const key = (id: string) => "quicknote.project-views.v1." + id;
const safePath = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length < 4096 &&
  !/[\\:\p{Cc}]/u.test(s) &&
  s.split("/").every((p) => p && !p.startsWith("."));
const safeText = (s: string) =>
  !/[\p{Cc}]/u.test(s) &&
  !/(?:bearer\s+|\b(?:gh[pousr]_|github_pat_|sk-)[a-zA-Z0-9_-]{8,}|(?:token|password|secret|api[_-]?key)\s*[:=])/i.test(
    s,
  );

// Store explicitly chosen view metadata only. Never serialize sessions, editor
// state, absolute paths, returned matches, previews or undo history.
function clean(view: ProjectView): ProjectView {
  if (
    !view ||
    typeof view.name !== "string" ||
    !view.name.trim() ||
    view.name.length > 48 ||
    !safeText(view.name) ||
    !Array.isArray(view.paths) ||
    view.paths.length > 48 ||
    !view.paths.every((p) => safePath(p) && /\.(md|markdown)$/i.test(p)) ||
    (view.active && !view.paths.includes(view.active)) ||
    (view.folder !== null && !safePath(view.folder)) ||
    typeof view.query !== "string" ||
    view.query.length > 256 ||
    !safeText(view.query)
  )
    throw new Error("视图名称、笔记路径或搜索条件无效。请勿保存密钥或敏感查询。");
  return {
    name: view.name.trim(),
    paths: [...new Set(view.paths)],
    active: view.active || "",
    folder: view.folder,
    query: view.query,
    options: {
      caseSensitive: view.options?.caseSensitive === true,
      regexp: view.options?.regexp === true,
      wholeWord: view.options?.wholeWord === true,
    },
  };
}
export function readProjectViews(id: string): ProjectView[] {
  if (!id) return [];
  const raw = localStorage.getItem(key(id));
  if (!raw) return [];
  if (raw.length > 1024 * 1024) throw new Error("项目视图超过本机容量");
  const items: ProjectView[] = JSON.parse(raw);
  if (!Array.isArray(items) || items.length > 24) throw new Error("项目视图无效");
  return items.map(clean);
}
export function writeProjectViews(id: string, views: ProjectView[]) {
  if (!id || views.length > 24) throw new Error("每个工作区最多保存 24 个视图");
  const text = JSON.stringify(views.map(clean));
  if (text.length > 1024 * 1024) throw new Error("项目视图超过本机容量");
  localStorage.setItem(key(id), text);
}

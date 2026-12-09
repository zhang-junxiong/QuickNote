import { scanMarkdownMath } from "@/features/editor/markdown/math-syntax";
import { quicknoteMarkdownParser } from "@/features/editor/markdown/markdown-extensions";

export interface WorkspaceTask {
  path: string;
  folder: string;
  label: string;
  line: number;
  marker: number;
  revision: string | null;
  /** Only an unsaved tab needs to retain its exact buffer; disk results carry a revision. */
  draft: string | null;
}

export function incompleteTasks(
  path: string,
  source: string,
  revision: string | null = null,
): WorkspaceTask[] {
  if (!source.includes("[ ]")) return [];
  const found: WorkspaceTask[] = [];
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  let line = 1;
  let offset = 0;
  const math = scanMarkdownMath(source);
  let mathIndex = 0;
  quicknoteMarkdownParser.parse(source).iterate({
    enter(node) {
      if (node.name !== "TaskMarker" || source.slice(node.from, node.to) !== "[ ]") return;
      while (mathIndex < math.length && math[mathIndex]!.to <= node.from) mathIndex++;
      if (math[mathIndex] && math[mathIndex]!.from <= node.from) return;
      const end = source.indexOf("\n", node.to);
      const label = source.slice(node.to, end < 0 ? undefined : end).trim();
      if (!label) return;
      while (offset < node.from) {
        const newline = source.indexOf("\n", offset);
        if (newline < 0 || newline >= node.from) break;
        line++;
        offset = newline + 1;
      }
      found.push({
        path,
        folder,
        label,
        line,
        marker: node.from,
        revision,
        draft: revision === null ? source : null,
      });
    },
  });
  return found;
}

export function taskIsCurrent(task: WorkspaceTask, current: string, cleanRevision: string | null) {
  return (
    (task.draft !== null ? task.draft === current : task.revision === cleanRevision) &&
    current.slice(task.marker, task.marker + 3) === "[ ]"
  );
}
export function completeTask(
  task: WorkspaceTask,
  current: string,
  cleanRevision: string | null = null,
) {
  if (!taskIsCurrent(task, current, cleanRevision)) {
    throw new Error("任务来源已变化，请刷新后重新选择");
  }
  return current.slice(0, task.marker + 1) + "x" + current.slice(task.marker + 2);
}

export interface TaskFilter {
  folder: string;
  query: string;
}
export function matchesTask(task: WorkspaceTask, filter: TaskFilter) {
  const folder = filter.folder;
  return (
    (folder === "*" ||
      task.folder === folder ||
      (!!folder && task.folder.startsWith(folder + "/"))) &&
    (task.label + "\n" + task.path)
      .toLocaleLowerCase()
      .includes(filter.query.trim().toLocaleLowerCase())
  );
}

export function readSavedTaskFilters(id: string): TaskFilter[] {
  try {
    const data = JSON.parse(localStorage.getItem("quicknote.task-filters." + id) ?? "[]");
    return Array.isArray(data)
      ? data.filter(
          (item) => item && typeof item.folder === "string" && typeof item.query === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function saveTaskFilters(id: string, filters: TaskFilter[]) {
  localStorage.setItem("quicknote.task-filters." + id, JSON.stringify(filters));
}

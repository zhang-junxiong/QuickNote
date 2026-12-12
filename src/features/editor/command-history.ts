export interface WindowCommand {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

// Only stable command identifiers are counted, never search text, selection or document paths.
const key = "quicknote.commands.v1";
type Usage = Record<string, number>;
function history(): Usage {
  try {
    const counts = JSON.parse(localStorage.getItem(key) || "{}");
    if (counts && typeof counts === "object" && !Array.isArray(counts)) return counts;
  } catch {
    /* Storage can be unavailable in a private window. */
  }
  return {};
}
export function recordCommand(id: string) {
  if (!/^[a-z][\w.-]{0,60}$/i.test(id)) return;
  const counts = history();
  counts[id] = Math.min(999, (Number(counts[id]) || 0) + 1);
  try {
    localStorage.setItem(key, JSON.stringify(counts));
  } catch {
    /* In-memory UI still works. */
  }
}
export function frequentCommands<T extends { id: string }>(items: readonly T[]): T[] {
  const counts = history();
  return [...items].sort((a, b) => (Number(counts[b.id]) || 0) - (Number(counts[a.id]) || 0));
}

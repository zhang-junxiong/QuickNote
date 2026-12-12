import type { EditorTab } from "./use-editor-document-tabs";

// Keep ordinary labels short. With collisions use only as much of the parent
// path as is necessary, preserving the complete filename on hover.
export function tabContexts(tabs: readonly EditorTab[]) {
  const result = new Map<string, string>();
  const groups = new Map<string, EditorTab[]>();
  for (const tab of tabs) {
    const key = tab.label.toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(tab);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const paths = group.map((tab) =>
      (tab.relativePath ?? tab.absolutePath ?? "").split(/[\\/]/).slice(0, -1),
    );
    for (const [index, tab] of group.entries()) {
      const own = paths[index]!;
      // Distinct workspace names are already visible on mixed-workspace tabs.
      const others = paths.filter(
        (_, i) => i !== index && group[i]?.workspaceName === tab.workspaceName,
      );
      if (!others.length) continue;
      if (!own.length) {
        result.set(tab.key, "根目录");
        continue;
      }
      let n = 1;
      while (
        n < own.length &&
        others.some(
          (parts) =>
            parts.slice(-n).join("/").toLowerCase() === own.slice(-n).join("/").toLowerCase(),
        )
      )
        n++;
      result.set(tab.key, own.slice(-n).join("/"));
    }
  }
  return result;
}

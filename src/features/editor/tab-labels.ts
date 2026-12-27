import type { EditorTab } from "./use-editor-document-tabs";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const splitName = (name: string) => Array.from(graphemes.segment(name), ({ segment }) => segment);

// Reserve space for the filename. If both ends match, show the part of the
// workspace name where it diverges instead of two identical abbreviations.
export function tabWorkspaceLabels(tabs: readonly EditorTab[]) {
  const names = [...new Set(tabs.map((tab) => tab.workspaceName))];
  const labels = new Map<string, string>();
  for (const name of names) {
    const parts = splitName(name);
    if (parts.length <= 7) {
      labels.set(name, name);
      continue;
    }
    const head = parts.slice(0, 3).join("");
    const tail = parts.slice(-3).join("");
    const similar = names.filter((n) => n !== name && n.startsWith(head) && n.endsWith(tail));
    if (!similar.length) {
      labels.set(name, `${head}…${tail}`);
      continue;
    }
    let prefix = head;
    let index = 3;
    while (index < parts.length - 3 && similar.some((n) => n.startsWith(prefix + parts[index]))) {
      prefix += parts[index++];
    }
    const start = Math.min(index - 2, parts.length - 6);
    labels.set(name, `…${parts.slice(start, start + 5).join("")}…`);
  }
  const taken = new Set(labels.values());
  if (taken.size === labels.size) return labels;

  // A family of names can differ in two places (e.g. team and region).
  // Trim their common ends together, keeping literal short names untouched.
  const collisions = names
    .filter((name) => {
      const label = labels.get(name);
      return name !== label && names.some((other) => other !== name && labels.get(other) === label);
    })
    .sort();
  const parts = collisions.map(splitName);
  const first = parts[0]!;
  let start = 0;
  let end = 0;
  while (start < first.length && parts.every((p) => p[start] === first[start])) start++;
  while (parts.every((p) => p.length > start + end && p.at(-end - 1) === first.at(-end - 1))) end++;
  let index = 0;
  for (const [i, name] of collisions.entries()) {
    const full = parts[i]!;
    const core = full.slice(start, full.length - end);
    const short = core.length > 7 ? [...core.slice(0, 3), "…", ...core.slice(-3)] : core;
    let label = short.join("");
    while (!label || taken.has(label)) {
      const suffix = "·" + ++index;
      label = (core.length ? core : full).slice(0, 7 - suffix.length).join("") + suffix;
    }
    labels.set(name, label);
    taken.add(label);
  }
  return labels;
}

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

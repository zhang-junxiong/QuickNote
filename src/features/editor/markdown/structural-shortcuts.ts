export const structuralShortcutLabels = {
  selectStyleScope: "Ctrl+E",
  deleteStyleScope: "Ctrl+Alt+Shift+E",
  deleteLine: "Ctrl+Alt+Shift+L",
  selectBlock: "Ctrl+Alt+P",
  deleteBlock: "Ctrl+Alt+Shift+P",
} as const;

export type StructuralShortcut = keyof typeof structuralShortcutLabels;

export function structuralEditorShortcut(event: KeyboardEvent): StructuralShortcut | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !event.ctrlKey ||
    event.metaKey ||
    event.getModifierState("AltGraph")
  )
    return null;

  const key = event.key.toLowerCase();
  if (!event.altKey) return !event.shiftKey && key === "e" ? "selectStyleScope" : null;
  if (key === "p") return event.shiftKey ? "deleteBlock" : "selectBlock";
  if (!event.shiftKey) return null;
  if (key === "e") return "deleteStyleScope";
  return key === "l" ? "deleteLine" : null;
}

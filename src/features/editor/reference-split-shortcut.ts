export const referenceSplitShortcut = "Ctrl+Alt+\\";

export function isReferenceSplitShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.ctrlKey &&
    event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.getModifierState("AltGraph") &&
    (event.key === "\\" || event.code === "Backslash")
  );
}

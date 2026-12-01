export const documentPrintShortcut = "Alt+Shift+P";

export type DocumentOutputAction = "export" | "repeat" | "print";

export function isDocumentPrintShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.altKey &&
    event.shiftKey &&
    event.key.toLowerCase() === "p"
  );
}

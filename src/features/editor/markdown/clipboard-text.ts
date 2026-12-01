/** Write explicit text under the user's copy gesture without changing the selection. */
export async function writePlainTextClipboard(document: Document, text: string): Promise<void> {
  let wrote = false;
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.clipboardData) return;
    try {
      event.clipboardData.clearData();
      event.clipboardData.setData("text/plain", text);
      wrote = true;
    } catch {
      // Fall through to the clipboard API.
    }
  };
  document.addEventListener("copy", onCopy, true);
  try {
    document.execCommand?.("copy");
  } catch {
    // Some WebViews disable the synchronous command.
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
  if (wrote) return;
  const clipboard = document.defaultView?.navigator.clipboard;
  if (!clipboard?.writeText) throw new Error("Clipboard is unavailable");
  await clipboard.writeText(text);
}

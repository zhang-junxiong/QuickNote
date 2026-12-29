import type { Text } from "@codemirror/state";

// CodeMirror Text is immutable. Share its LF string across syntax helpers and
// the model-value echo, never across different document revisions.
const sources = new WeakMap<Text, string>();
export const LARGE_DOCUMENT = 64 * 1024;
export function documentText(doc: Text): string {
  if (doc.length < LARGE_DOCUMENT) return doc.toString();
  let cached = sources.get(doc);
  if (cached === undefined) {
    cached = doc.toString();
    sources.set(doc, cached);
  }
  return cached;
}

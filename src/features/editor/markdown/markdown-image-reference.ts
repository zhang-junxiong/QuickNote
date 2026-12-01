import type { EditorState, Text } from "@codemirror/state";
import MarkdownIt from "markdown-it";
import { useMarkdownFootnotes } from "./markdown-it-footnotes";
import { useMarkdownFrontMatter } from "./markdown-it-front-matter";
import { useMarkdownMath } from "./markdown-it-math";
import { useMarkdownNoteImages } from "./markdown-it-note-images";
import {
  parseMarkdownNoteImage,
  type ImageReferenceDefinitions,
  type NoteImage,
} from "./note-image";

// Collect only block definitions, using the same literal block boundaries as export.
const referenceParser = new MarkdownIt({ html: true });
// Preserve the first definition even if its destination cannot be used as an image.
// The collector never renders content, and parseMarkdownNoteImage validates the chosen path.
referenceParser.validateLink = () => true;
useMarkdownFrontMatter(referenceParser);
useMarkdownMath(referenceParser);
useMarkdownFootnotes(referenceParser);
useMarkdownNoteImages(referenceParser);
referenceParser.core.ruler.disable([
  "inline",
  "linkify",
  "text_join",
  "quicknote_footnotes_endnotes",
]);

const referenceCache = new WeakMap<Text, ImageReferenceDefinitions | undefined>();

function referencesFor(state: EditorState): ImageReferenceDefinitions | undefined {
  const { doc } = state;
  if (referenceCache.has(doc)) return referenceCache.get(doc);
  const environment: { references?: ImageReferenceDefinitions } = {};
  referenceParser.parse(doc.toString(), environment);
  referenceCache.set(doc, environment.references);
  return environment.references;
}

/** Resolve an Image syntax node, including definitions outside the current viewport. */
export function resolveEditorMarkdownImage(state: EditorState, source: string): NoteImage | null {
  if (!source.startsWith("![")) return null;
  if (!source.endsWith("]")) return parseMarkdownNoteImage(source);
  const references = referencesFor(state);
  return references ? parseMarkdownNoteImage(source, references) : null;
}

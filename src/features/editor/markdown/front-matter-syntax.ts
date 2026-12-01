import { isMap, parseDocument, visit } from "yaml";

export const maxFrontMatterLength = 16 * 1024;
const opener = /^(?:\uFEFF)?---[ \t]*\r?\n/;
const closer = /^---[ \t]*(?=\r?\n|$)/m;

export interface FrontMatterSource {
  from: 0;
  to: number;
  bodyFrom: number;
  bodyTo: number;
  nextLineFrom: number;
  yaml: string;
}

function isMetadataMapping(yaml: string): boolean {
  if (/^%/m.test(yaml)) return false;
  try {
    const document = parseDocument(yaml, {
      version: "1.2",
      schema: "failsafe",
      resolveKnownTags: false,
      merge: false,
      strict: true,
      stringKeys: true,
      prettyErrors: false,
    });
    const mapping = document.contents;
    if (
      document.errors.length ||
      document.warnings.length ||
      !isMap(mapping) ||
      !mapping.items.length
    )
      return false;

    let explicitTags = false;
    visit(mapping, {
      Value(_key, node) {
        if (!node.tag) return;
        explicitTags = true;
        return visit.BREAK;
      },
    });
    // The parser is used for recognition only. Aliases and anchors are never resolved.
    return !explicitTags;
  } catch {
    return false;
  }
}

/** Recognize one bounded top-of-file YAML mapping and preserve the original source offsets. */
export function scanFrontMatter(source: string): FrontMatterSource | null {
  if (!source.startsWith("---") && !source.startsWith("\uFEFF---")) return null;
  const opening = opener.exec(source.slice(0, maxFrontMatterLength));
  if (!opening) return null;
  const bodyFrom = opening[0].length;
  const closing = closer.exec(source.slice(bodyFrom, maxFrontMatterLength + 2));
  if (!closing) return null;
  const closeFrom = bodyFrom + closing.index;
  const to = closeFrom + closing[0].length;
  if (to > maxFrontMatterLength) return null;
  const following = /^(?:\r?\n|$)/.exec(source.slice(to, to + 2));
  if (!following || (following[0] === "" && to !== source.length)) return null;
  let bodyTo = closeFrom;
  if (bodyTo > bodyFrom && source[bodyTo - 1] === "\n") bodyTo -= 1;
  if (bodyTo > bodyFrom && source[bodyTo - 1] === "\r") bodyTo -= 1;
  const yaml = source.slice(bodyFrom, bodyTo);
  if (!isMetadataMapping(yaml)) return null;
  return { from: 0, to, bodyFrom, bodyTo, nextLineFrom: to + following[0].length, yaml };
}

/** Hide YAML from Markdown parsers without shifting line or UTF-16 positions. */
export function maskFrontMatter(source: string): string {
  const range = scanFrontMatter(source);
  if (!range) return source;
  return source.slice(0, range.to).replace(/[^\r\n]/g, " ") + source.slice(range.to);
}

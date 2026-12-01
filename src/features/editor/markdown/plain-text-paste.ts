const inlinePunctuation = "\\`*_~^=$<>[]&";
const autolinkPunctuation =
  /(?:https?|ftp):(?=\/\/)|(?:mailto|xmpp):|\bwww\.|(?<=[\w.+-])@(?=[\w-]+\.[\w-])|(?<![\w/:])\/(?=\/[\w\p{L}])/giu;
const blockPrefix =
  /^ {0,3}(?:(\d{1,9})[.)](?=[ \t]|$)|#{1,6}(?=[ \t]|$)|[-+](?=[ \t]|$)|-(?=(?:[ \t]*-){2}))/;

function escapeLiteralLine(line: string, body: boolean): string {
  if (!line) return line;
  const escape = new Set<number>();
  for (const link of line.matchAll(autolinkPunctuation)) {
    escape.add(link.index + link[0].length - 1);
  }
  if (body) {
    const block = blockPrefix.exec(line);
    if (block) {
      const prefix = block[0];
      escape.add(block[1] ? prefix.length - 1 : prefix.length - prefix.trimStart().length);
    }
  }
  let result = "";
  for (let position = 0; position < line.length; position += 1) {
    const character = line[position]!;
    if (
      body &&
      (position === 0 || position === line.length - 1) &&
      (character === " " || character === "\t")
    ) {
      // Keep edge whitespace as text, including the indentation of plain code samples.
      result += character === " " ? "&#32;" : "&#9;";
    } else {
      if (
        inlinePunctuation.includes(character) ||
        (body && character === "|") ||
        escape.has(position)
      ) {
        result += "\\";
      }
      result += character;
    }
  }
  return result;
}

function encodeLiteralText(text: string, body: boolean): string {
  return text
    .split(/\r\n?|\n/)
    .map((line) => escapeLiteralLine(line, body))
    .join("\n");
}

/** Preserve plain text as Markdown prose without interpreting inline or block syntax. */
export function encodePlainMarkdownText(text: string): string {
  return encodeLiteralText(text, true);
}

/** Preserve literal inline glyphs. Table callers own structural pipes, padding and line breaks. */
export function encodeInlineLiteralText(text: string): string {
  return encodeLiteralText(text, false);
}

export interface EditorLineTarget {
  line: number;
  column?: number;
}

type LineQuery =
  | { kind: "empty" }
  | { kind: "valid"; target: EditorLineTarget }
  | { kind: "invalid"; reason: "syntax" | "line-zero" | "column-zero" | "overflow" | "line-limit" };

/** A null result leaves the palette in command search mode. */
export function parseEditorLineJump(query: string, lineCount: number): LineQuery | null {
  const text = query.normalize("NFKC").trim();
  if (!text.startsWith(":")) return null;
  if (text === ":") return { kind: "empty" };
  const match = /^:\s*(\d+)(?:\s*[:,]\s*(\d+))?$/.exec(text);
  if (!match) return { kind: "invalid", reason: "syntax" };
  const line = Number(match[1]);
  const column = match[2] === undefined ? undefined : Number(match[2]);
  if (!Number.isSafeInteger(line) || (column !== undefined && !Number.isSafeInteger(column)))
    return { kind: "invalid", reason: "overflow" };
  if (line === 0) return { kind: "invalid", reason: "line-zero" };
  if (column === 0) return { kind: "invalid", reason: "column-zero" };
  if (line > lineCount) return { kind: "invalid", reason: "line-limit" };
  return { kind: "valid", target: column === undefined ? { line } : { line, column } };
}

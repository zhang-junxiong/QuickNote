import { shallowRef } from "vue";
import type { AiEvidence, SearchMode } from "@/services/ai.service";
import type { SearchContentMatch } from "@/types/api";

// One in-memory return ticket. Never store questions, excerpts or answers in
// the route, workspace or localStorage. Re-read authorized results on return.
export interface EvidenceVisit {
  workspaceId: string;
  root: string;
  settingsRevision: string;
  question: string;
  mode: SearchMode;
  turnId: string | null;
  source: Pick<
    AiEvidence,
    "relativePath" | "wikiRoot" | "wikiDocument" | "lineStart" | "lineEnd" | "kind" | "revision"
  >;
}
export const evidenceVisit = shallowRef<EvidenceVisit | null>(null);
export const questionBytes = (text: string) => new TextEncoder().encode(text.trim()).length;
export const questionByteLimit = 2048;

export function evidenceRange(
  content: string,
  start: number,
  end: number,
  question: string,
): SearchContentMatch | null {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    end > lines.length
  )
    return null;
  const part = lines.slice(start - 1, end).join("\n");
  const offset = start === 1 ? 0 : lines.slice(0, start - 1).join("\n").length + 1;
  const needle = question.trim();
  const match = needle ? part.indexOf(needle) : -1;
  const from = match < 0 ? part.search(/\S/) : match;
  if (from < 0) return null;
  const text = match < 0 ? part.slice(from).split("\n")[0]! : needle;
  return { from: offset + from, to: offset + from + text.length, text };
}

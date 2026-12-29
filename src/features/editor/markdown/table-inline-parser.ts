import type { Text } from "@codemirror/state";
import { documentText } from "./document-text";
import MarkdownIt, { type Token } from "markdown-it";
import { inlineMathToken, useMarkdownMathSyntax } from "./markdown-it-math-syntax";
import { useMarkdownFrontMatter } from "./markdown-it-front-matter";
import { tableBreakToken, useMarkdownTableBreaks } from "./markdown-it-table-break";
import { decodeTablePipes, tableCellBreakSpans } from "./table-model";
import { useMarkdownTypography } from "./typographic-syntax";

export type TableLinkReferences = Record<string, { href: string; title: string }>;

const markdown = new MarkdownIt({ html: false, linkify: true });
useMarkdownFrontMatter(markdown);
useMarkdownMathSyntax(markdown);
useMarkdownTypography(markdown);
useMarkdownTableBreaks(markdown, tableCellBreakSpans, true);
const referencesByDocument = new WeakMap<Text, TableLinkReferences>();
export const inlineSyntax = /[\r\n\u005c&$*_~`[<:@=^]|\bwww\./i;

export function tableLinkReferences(doc: Text): TableLinkReferences {
  const cached = referencesByDocument.get(doc);
  if (cached) return cached;
  const source = documentText(doc);
  const environment: { references: TableLinkReferences } = { references: Object.create(null) };
  if (source.includes("]:")) markdown.parse(source, environment);
  referencesByDocument.set(doc, environment.references);
  return environment.references;
}

export function inlineTokens(source: string, references: TableLinkReferences) {
  return markdown.parseInline(source, { references })[0]?.children ?? [];
}

export function tableInlineMathContains(
  rawSource: string,
  position: number,
  references: TableLinkReferences,
): boolean {
  if (!rawSource.includes("$")) return false;
  const source = decodeTablePipes(rawSource);
  const offset = decodeTablePipes(rawSource.slice(0, position)).length;
  return inlineTokens(source, references).some((token) => {
    if (token.type !== inlineMathToken) return false;
    const { from, to } = token.meta as { from: number; to: number };
    return from <= offset && offset < to;
  });
}

export function tokenText(token: Token): string {
  switch (token.type) {
    case "text":
    case "text_special":
    case "image":
    case "code_inline":
      return token.content;
    case "softbreak":
    case "hardbreak":
    case tableBreakToken:
      return "\n";
    case inlineMathToken:
      return `$${token.content}$`;
    default:
      return "";
  }
}

export function tableInlinePlainText(rawSource: string, references: TableLinkReferences): string {
  const source = decodeTablePipes(rawSource);
  return inlineSyntax.test(source)
    ? inlineTokens(source, references).map(tokenText).join("")
    : source;
}

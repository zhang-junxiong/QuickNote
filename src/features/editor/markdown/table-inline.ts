import type { Text } from "@codemirror/state";
import MarkdownIt, { type Token } from "markdown-it";
import type { ClipboardDocument } from "./clipboard-origin";
import {
  externalMarkdownPath,
  isExternalLocalLink,
  isOutboundWorkspaceMarkdownLink,
  isSafeExternalUrl,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  workspaceMarkdownPath,
} from "./link-utils";
import { inlineMathToken, useMarkdownMath } from "./markdown-it-math";
import { useMarkdownFrontMatter } from "./markdown-it-front-matter";
import { tableBreakToken, useMarkdownTableBreaks } from "./markdown-it-table-break";
import { renderMath } from "./math-render";
import { portableClipboardImageHtml } from "./rich-clipboard";
import { decodeTablePipes, tableCellBreakSpans } from "./table-model";
import { useMarkdownTypography } from "./typographic-syntax";

type References = Record<string, { href: string; title: string }>;

const markdown = new MarkdownIt({ html: false, linkify: true });
useMarkdownFrontMatter(markdown);
useMarkdownMath(markdown);
useMarkdownTypography(markdown);
useMarkdownTableBreaks(markdown, tableCellBreakSpans, true);
const referencesByDocument = new WeakMap<Text, References>();
const inlineSyntax = /[\r\n\u005c&$*_~`[<:@=^]|\bwww\./i;

export function tableLinkReferences(doc: Text): References {
  const cached = referencesByDocument.get(doc);
  if (cached) return cached;
  const source = doc.toString();
  const environment: { references: References } = { references: Object.create(null) };
  if (source.includes("]:")) markdown.parse(source, environment);
  referencesByDocument.set(doc, environment.references);
  return environment.references;
}

export function isAllowedTableLink(
  href: string,
  notePath: string,
  editorNavigation = false,
): boolean {
  if (
    !href ||
    [...href].some(
      (character) =>
        character === "\\" || character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
    )
  )
    return false;
  if (isSafeExternalUrl(href) || href.startsWith("#")) return true;
  if (externalMarkdownPath(notePath)) return isExternalLocalLink(notePath, href);
  if (workspaceMarkdownPath(notePath)) {
    return Boolean(
      (editorNavigation && isOutboundWorkspaceMarkdownLink(notePath, href)) ||
      resolveWorkspaceDocumentLink(notePath, href) ||
      resolveWorkspaceAttachmentLink(notePath, href),
    );
  }
  return !href.startsWith("/") && !href.includes(":") && /\.(?:md|markdown)(?:#.*)?$/i.test(href);
}

function inlineTokens(source: string, references: References) {
  return markdown.parseInline(source, { references })[0]?.children ?? [];
}

export function tableInlineMathContains(
  rawSource: string,
  position: number,
  linkDestinations: ReadonlyMap<string, string>,
): boolean {
  if (!rawSource.includes("$")) return false;
  const source = decodeTablePipes(rawSource);
  const offset = decodeTablePipes(rawSource.slice(0, position)).length;
  const references: References = Object.create(null);
  for (const [label, href] of linkDestinations) {
    references[label.toUpperCase()] = { href, title: "" };
  }
  return inlineTokens(source, references).some((token) => {
    if (token.type !== inlineMathToken) return false;
    const { from, to } = token.meta as { from: number; to: number };
    return from <= offset && offset < to;
  });
}

function tokenText(token: Token): string {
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

export function tableInlinePlainText(rawSource: string, references: References): string {
  const source = decodeTablePipes(rawSource);
  return inlineSyntax.test(source)
    ? inlineTokens(source, references).map(tokenText).join("")
    : source;
}

export function renderTableInline(
  doc: Document,
  rawSource: string,
  references: References,
  clipboard = false,
  notePath = "",
  clipboardOrigin: ClipboardDocument | null = null,
) {
  const fragment = doc.createDocumentFragment();
  const source = decodeTablePipes(rawSource);
  if (!inlineSyntax.test(source)) {
    fragment.append(source);
    return { fragment, formatted: false, text: source };
  }

  const stack: ParentNode[] = [fragment];
  let formatted = false;
  let text = "";
  for (const token of inlineTokens(source, references)) {
    const parent = stack[stack.length - 1]!;
    text += tokenText(token);
    if (token.type === "image" && clipboardOrigin) {
      const html = portableClipboardImageHtml(
        {
          src: String(token.attrGet("src") ?? ""),
          title: String(token.attrGet("title") ?? ""),
          alt: token.content,
          width: null,
        },
        clipboardOrigin,
      );
      if (html) {
        const image = doc.createElement("template");
        image.innerHTML = html;
        parent.append(image.content);
      } else parent.append(token.content);
    } else if (token.type === "text" || token.type === "text_special" || token.type === "image") {
      parent.append(token.content);
    } else if (
      token.type === "softbreak" ||
      token.type === "hardbreak" ||
      token.type === tableBreakToken
    ) {
      parent.append(doc.createElement("br"));
      formatted = true;
    } else if (token.type === "code_inline") {
      const code = doc.createElement("code");
      code.textContent = token.content;
      parent.append(code);
      formatted = true;
    } else if (token.type === inlineMathToken) {
      const formula = `$${token.content}$`;
      const html = renderMath(token.content, false, "mathml");
      if (html) {
        const span = doc.createElement("span");
        span.innerHTML = html;
        parent.append(span);
        formatted = true;
      } else {
        parent.append(formula);
      }
    } else if (token.type === "link_open") {
      const href = token.attrGet("href");
      const url = typeof href === "string" ? href : "";
      const link = isAllowedTableLink(url, notePath, !clipboard || clipboardOrigin !== null);
      const element = doc.createElement(link ? "a" : "span");
      if (link) {
        if (clipboard) element.setAttribute("href", url);
        else {
          element.dataset.href = url;
          const label = token.meta?.label;
          if (typeof label === "string") element.dataset.referenceKey = label;
          element.setAttribute("role", "link");
          element.tabIndex = 0;
        }
      }
      parent.append(element);
      stack.push(element);
      formatted ||= link;
    } else if (
      token.nesting === 1 &&
      ["strong", "em", "s", "mark", "sub", "sup", "u"].includes(token.tag)
    ) {
      const element = doc.createElement(token.tag === "s" ? "del" : token.tag);
      parent.append(element);
      stack.push(element);
      formatted = true;
    } else if (token.nesting === -1 && stack.length > 1) {
      stack.pop();
    }
  }
  return { fragment, formatted, text };
}

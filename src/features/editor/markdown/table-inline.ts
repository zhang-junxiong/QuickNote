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
import { inlineMathToken } from "./markdown-it-math-syntax";
import { tableBreakToken } from "./markdown-it-table-break";
import { mathRendererReady, renderMath, renderMathAsync, renderMathSource } from "./math-render";
import { portableClipboardImageHtml } from "./rich-clipboard";
import { decodeTablePipes } from "./table-model";
import {
  inlineTokens,
  tokenText,
  inlineSyntax,
  type TableLinkReferences,
} from "./table-inline-parser";
export {
  tableLinkReferences,
  tableInlineMathContains,
  tableInlinePlainText,
  type TableLinkReferences,
} from "./table-inline-parser";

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

export function renderTableInline(
  doc: Document,
  rawSource: string,
  references: TableLinkReferences,
  clipboard = false,
  notePath = "",
  clipboardOrigin: ClipboardDocument | null = null,
  isCurrent: () => boolean = () => true,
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
      const html =
        renderMath(token.content, false, "mathml") ??
        (clipboard && !mathRendererReady() ? renderMathSource(token.content, false) : null);
      if (html) {
        const span = doc.createElement("span");
        span.innerHTML = html;
        parent.append(span);
        formatted = true;
      } else if (!clipboard && !mathRendererReady()) {
        const span = doc.createElement("span");
        span.textContent = formula;
        parent.append(span);
        formatted = true;
        void renderMathAsync(token.content, false, "mathml").then((loaded) => {
          if (span.isConnected && isCurrent() && loaded) span.innerHTML = loaded;
        });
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

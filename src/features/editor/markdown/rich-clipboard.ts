import MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import TurndownService from "turndown";
import { calloutKind, installMarkdownItCallouts } from "./callouts";
import { clipboardLocalImage, type ClipboardDocument } from "./clipboard-origin";
import {
  clipboardFootnoteScopeKey,
  finishClipboardFootnotes,
  useMarkdownFootnotes,
  type ClipboardFootnoteScope,
} from "./markdown-it-footnotes";
import { useMarkdownMath } from "./markdown-it-math";
import { useMarkdownNoteImages } from "./markdown-it-note-images";
import { printPageBreakToken, useMarkdownPageBreaks } from "./markdown-it-page-break";
import { tableBreakTagEnd, useMarkdownTableBreaks } from "./markdown-it-table-break";
import {
  formatNoteImage,
  parseMarkdownNoteImage,
  parseNoteImageTag,
  type ImageReferenceDefinitions,
  type NoteImage,
} from "./note-image";
import { PRINT_PAGE_BREAK } from "./page-break-syntax";
import { scriptSpanAt, useMarkdownTypography } from "./typographic-syntax";
import {
  alignmentMarker,
  encodeTablePipes,
  serializeRow,
  tableCellBreakSpans,
  type TableAlignment,
} from "./table-model";

export const MAX_HTML_LENGTH = 2 * 1024 * 1024;
const taskAttribute = "data-qn-task";
const pageBreakAttribute = "data-qn-clipboard-page-break";
const portableImageAttribute = "data-qn-clipboard-image";
const taskGlyphs = { checked: "☑", unchecked: "☐" } as const;

function safeHref(url: string) {
  const normalized = url.trim();
  if (!normalized) return false;
  for (const character of normalized) {
    if (character === "\\" || character.charCodeAt(0) <= 32) return false;
  }
  const scheme = normalized.match(/^[a-z][a-z0-9+.-]*:/i)?.[0].toLowerCase();
  return !scheme || scheme === "https:" || scheme === "http:" || scheme === "mailto:";
}

const markdown = new MarkdownIt({ html: false, breaks: true });
useMarkdownMath(markdown);
useMarkdownFootnotes(markdown);
useMarkdownTypography(markdown);
installMarkdownItCallouts(markdown);
useMarkdownNoteImages(markdown);
useMarkdownPageBreaks(markdown);
useMarkdownTableBreaks(markdown, tableCellBreakSpans);
markdown.validateLink = safeHref;
export function portableClipboardImageHtml(
  image: NoteImage,
  source: ClipboardDocument | null,
): string | null {
  if (!clipboardLocalImage(image.src, source)) return null;
  const formatted = formatNoteImage(image, image.width, true);
  const escape = markdown.utils.escapeHtml;
  return `<span ${portableImageAttribute}="${escape(formatted)}">${escape(image.alt)}</span>`;
}

// A portable image uses inert metadata; unrelated HTML readers still see its description.
markdown.renderer.rules.image = (tokens, index, options, env) => {
  const token = tokens[index]!;
  const imageOrigin = (env as ClipboardRenderOptions).imageOrigin ?? null;
  if (imageOrigin) {
    const width = token.attrGet("width");
    const encoded = portableClipboardImageHtml(
      {
        src: String(token.attrGet("src") ?? ""),
        alt: markdown.renderer.renderInlineAsText(token.children ?? [], options, env),
        title: String(token.attrGet("title") ?? ""),
        width: width === null ? null : Number(width),
      },
      imageOrigin,
    );
    if (encoded) return encoded;
  }
  return markdown.utils.escapeHtml(token.content);
};
markdown.renderer.rules[printPageBreakToken] = () =>
  `<div ${pageBreakAttribute}="true">分页符</div>\n`;
markdown.renderer.rules.qn_clipboard_task = (tokens, index) => {
  const state = tokens[index]?.content === "checked" ? "checked" : "unchecked";
  return `<span ${taskAttribute}="${state}">${taskGlyphs[state]}</span> `;
};
markdown.core.ruler.before("inline", "quicknote_task_prefix", ({ tokens }) => {
  for (const [index, token] of tokens.entries()) {
    if (
      token.type !== "inline" ||
      tokens[index - 1]?.type !== "paragraph_open" ||
      tokens[index - 2]?.type !== "list_item_open"
    )
      continue;
    // Consume the raw task prefix before inline links, escapes, or entities are parsed.
    const check = /^\[([ xX])\][ \t]+/.exec(token.content);
    if (!check) continue;
    token.attrSet(taskAttribute, check[1] === " " ? "unchecked" : "checked");
    token.content = token.content.slice(check[0].length);
  }
});
markdown.core.ruler.push("quicknote_list_markers", (state) => {
  const { tokens } = state;
  let depth = 0;
  for (const token of tokens) {
    if (token.type === "ordered_list_open") {
      token.attrSet("type", depth === 0 ? "1" : depth === 1 ? "a" : "i");
      depth += 1;
    } else if (token.type === "bullet_list_open") {
      const marker = depth === 0 ? "disc" : depth === 1 ? "circle" : "square";
      token.attrSet("style", "list-style-type:" + marker);
      depth += 1;
    } else if (token.type === "ordered_list_close" || token.type === "bullet_list_close") {
      depth -= 1;
    } else if (token.type === "inline" && token.children) {
      const task = token.attrGet(taskAttribute);
      if (task === "checked" || task === "unchecked") {
        const marker = new state.Token("qn_clipboard_task", "span", 0);
        marker.content = task;
        token.children.unshift(marker);
      }
    }
  }
});

interface ClipboardRenderOptions {
  imageOrigin?: ClipboardDocument | null;
  references?: ImageReferenceDefinitions;
}

function clipboardRenderEnvironment(options: ClipboardRenderOptions) {
  return {
    imageOrigin: options.imageOrigin,
    references: Object.assign(Object.create(null), options.references),
  };
}

function assignClipboardHeadingIds(tokens: Token[], headingIds?: ReadonlyMap<number, string>) {
  if (!headingIds?.size) return;
  for (const token of tokens) {
    if (token.type !== "heading_open" || !token.map) continue;
    const id = headingIds.get(token.map[0]);
    if (id) token.attrSet("id", id);
  }
}

export function clipboardFootnoteMarker(source: string): string {
  const occupied = new Set<string>();
  const pattern = /qn-copy-footnote-(\d+):/g;
  for (const variant of [source, markdown.utils.unescapeAll(source)]) {
    for (const match of variant.matchAll(pattern)) occupied.add(match[1]!);
  }
  let index = 0;
  while (occupied.has(String(index))) index += 1;
  return `qn-copy-footnote-${index}:`;
}

export function markdownToClipboardHtml(
  source: string,
  headingIds?: ReadonlyMap<number, string>,
  options: ClipboardRenderOptions = {},
): string {
  if (source.length > MAX_HTML_LENGTH) return "";
  const environment = clipboardRenderEnvironment(options);
  if (!headingIds?.size) return markdown.render(source, environment);
  const tokens = markdown.parse(source, environment);
  assignClipboardHeadingIds(tokens, headingIds);
  return markdown.renderer.render(tokens, markdown.options, environment);
}

/** Retain independent block parsing but share reachable footnote definitions across ranges. */
export function markdownWithClipboardFootnotes(
  fragments: readonly { source: string; headingIds?: ReadonlyMap<number, string> }[],
  options: ClipboardRenderOptions,
  scope: ClipboardFootnoteScope,
): string {
  const source = fragments.map((fragment) => fragment.source).join("\n");
  if (source.length > MAX_HTML_LENGTH) return "";
  const tokens: Token[] = [];
  for (const fragment of fragments) {
    const parsed = markdown.parse(fragment.source, {
      ...clipboardRenderEnvironment(options),
      [clipboardFootnoteScopeKey]: scope,
    });
    assignClipboardHeadingIds(parsed, fragment.headingIds);
    for (const token of parsed) tokens.push(token);
  }
  const environment = clipboardRenderEnvironment(options);
  if (
    !finishClipboardFootnotes(
      markdown,
      tokens,
      source,
      environment,
      scope,
      MAX_HTML_LENGTH - source.length,
    )
  )
    return "";
  // A clipped slice can change its surrounding Markdown context. Never expose
  // the temporary tag if a renderer treated a formerly valid reference literally.
  return markdown.renderer
    .render(tokens, markdown.options, environment)
    .replaceAll(scope.marker, "");
}

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*",
});

turndown.addRule("clipboardImage", {
  filter: (node) => node.nodeName === "SPAN" && node.hasAttribute(portableImageAttribute),
  replacement: (_content, node) => node.getAttribute(portableImageAttribute) ?? "",
});

function firstContentNode(parent: Element) {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (
      node.nodeType === Node.ELEMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
    )
      return node;
  }
  return null;
}

function taskMarkerValue(node: HTMLElement) {
  if (node.nodeName === "INPUT" && node.getAttribute("type")?.toLowerCase() === "checkbox") {
    return node.hasAttribute("checked") ? "x" : " ";
  }
  if (node.nodeName !== "SPAN") return null;
  const state = node.getAttribute(taskAttribute);
  if (state === "checked" && node.textContent === taskGlyphs.checked) return "x";
  if (state === "unchecked" && node.textContent === taskGlyphs.unchecked) return " ";
  return null;
}

turndown.addRule("taskMarker", {
  filter: (node) => {
    if (taskMarkerValue(node) === null) return false;
    const parent = node.parentElement;
    const item = parent?.nodeName === "P" ? parent.parentElement : parent;
    const list = item?.parentElement?.nodeName;
    return (
      parent !== null &&
      item?.nodeName === "LI" &&
      (list === "UL" || list === "OL") &&
      (parent === item || firstContentNode(item) === parent) &&
      firstContentNode(parent) === node
    );
  },
  replacement: (_content, node) => {
    const space = /^\s/.test(node.nextSibling?.textContent ?? "") ? "" : " ";
    return `[${taskMarkerValue(node)}]${space}`;
  },
});

turndown.addRule("strikethrough", {
  filter: (node) => ["S", "DEL", "STRIKE"].includes(node.nodeName),
  replacement: (content) => (content.trim() ? "~~" + content + "~~" : content),
});

turndown.addRule("pageBreak", {
  filter: (node) =>
    node.nodeName === "DIV" &&
    node.getAttribute(pageBreakAttribute) === "true" &&
    node.childElementCount === 0 &&
    node.textContent === "分页符" &&
    !node.closest("blockquote, li, table, pre"),
  replacement: () => `\n\n${PRINT_PAGE_BREAK}\n\n`,
});

turndown.addRule("typography", {
  filter: ["mark", "sub", "sup", "u", "ins"],
  replacement: (content, node) => {
    const text = content.trim().replace(/[ \t]*\r?\n[ \t]*/g, " ");
    if (!text) return content;
    if (node.nodeName === "U" || node.nodeName === "INS") return `<u>${text}</u>`;
    if (node.nodeName === "MARK") {
      return text.includes("==") ? `<mark>${text}</mark>` : `==${text}==`;
    }
    const marker = node.nodeName === "SUB" ? "~" : "^";
    const script = text.replace(/[ \t]+/g, "\\ ").replaceAll(marker, `\\${marker}`);
    const wrapped = marker + script + marker;
    if (scriptSpanAt(wrapped, 0)?.to === wrapped.length) return wrapped;
    const tag = node.nodeName.toLowerCase();
    return `<${tag}>${text}</${tag}>`;
  },
});

turndown.addRule("formula", {
  filter: (node) =>
    (node.nodeName === "PRE" || node.nodeName === "SPAN") &&
    node.hasAttribute("data-qn-clipboard-math"),
  replacement: (_content, node) =>
    node.nodeName === "PRE"
      ? `\n\n$$\n${node.textContent ?? ""}\n$$\n\n`
      : `$${node.getAttribute("data-qn-clipboard-math")}$`,
});

turndown.addRule("callout", {
  filter: (node) =>
    node.nodeName === "BLOCKQUOTE" &&
    calloutKind(`[!${node.getAttribute("data-qn-callout") ?? ""}]`) !== null,
  replacement: (content, node) => {
    const kind = node.getAttribute("data-qn-callout")!.toUpperCase();
    const quoted = content.trim().replace(/^/gm, "> ");
    return `\n\n> [!${kind}]${content.trim() ? "\n" + quoted : ""}\n\n`;
  },
});

turndown.addRule("footnote", {
  filter: (node) => node.hasAttribute("data-qn-clipboard-footnote"),
  replacement: (content, node) => {
    const label = node.getAttribute("data-qn-clipboard-footnote");
    if (node.nodeName === "SPAN") {
      const reference = `[^${label}]`;
      return node.textContent === reference + ":" ? reference + "\\:" : reference;
    }
    return `\n\n[^${label}]: ${content.trim().replace(/\n/g, "\n    ")}\n\n`;
  },
});

function clipboardColumnAlignment(rows: HTMLTableCellElement[][], column: number): TableAlignment {
  let alignment: TableAlignment = "none";
  for (const row of rows) {
    const cell = row[column];
    if (!cell) continue;
    const declared = (cell.style.textAlign || cell.getAttribute("align") || "")
      .trim()
      .toLowerCase();
    if (declared !== "left" && declared !== "center" && declared !== "right") continue;
    // A Markdown table has one alignment per column, not one per cell.
    if (alignment !== "none" && alignment !== declared) return "none";
    alignment = declared;
  }
  return alignment;
}

// A BR element in a cell becomes a semantic break. Literal text that merely
// spells a BR must still be text after the table is converted back to Markdown.
turndown.addRule("tableBreak", {
  filter: (node) =>
    node.nodeName === "BR" && Boolean(node.closest("td, th")) && !node.closest("pre, code"),
  replacement: () => "<br>",
});

function tableCellMarkdown(cell: HTMLTableCellElement): string {
  const walker = cell.ownerDocument.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent;
    if (!text?.includes("<") || node.parentElement?.closest("pre, code")) continue;
    node.textContent = text.replace(/</g, (angle, from: number) =>
      tableBreakTagEnd(text, from) === null ? angle : "&lt;",
    );
  }
  return encodeTablePipes(turndown.turndown(cell).replace(/\r\n?|\n/g, " "));
}

turndown.addRule("tableRows", {
  filter: "table",
  replacement: (_content, node) => {
    const rowCells = Array.from((node as HTMLTableElement).rows, (row) => Array.from(row.cells));
    const values = rowCells.map((row) =>
      row.map((cell) => (cell.textContent ?? "").replace(/[\r\n]+/g, " ")),
    );
    if (rowCells.some((row) => row.some((cell) => cell.rowSpan !== 1 || cell.colSpan !== 1))) {
      return "\n\n" + values.map((row) => row.join("\t")).join("\n") + "\n\n";
    }
    const rows = rowCells.map((row) => row.map(tableCellMarkdown));
    const columns = rows.reduce((width, row) => Math.max(width, row.length), 0);
    if (!columns) return "";
    const [header, ...body] = rows;
    const fill = (row: string[]) => Array.from({ length: columns }, (_, col) => row[col] ?? "");
    const divider = Array.from({ length: columns }, (_, col) =>
      alignmentMarker(clipboardColumnAlignment(rowCells, col)),
    );
    return (
      "\n\n" +
      [
        serializeRow(fill(header!)),
        serializeRow(divider),
        ...body.map((row) => serializeRow(fill(row))),
      ].join("\n") +
      "\n\n"
    );
  },
});

/** Parse clipboard HTML in an inert template. Only converted Markdown enters the editor. */
export function clipboardHtmlToMarkdown(
  html: string,
  document: Document,
  imageOrigin: ClipboardDocument | null = null,
): string {
  if (!html || html.length > MAX_HTML_LENGTH) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  for (const quote of fragment.querySelectorAll("blockquote[data-qn-callout]")) {
    if (calloutKind(`[!${quote.getAttribute("data-qn-callout") ?? ""}]`)) {
      quote.querySelector(":scope > p.qn-callout-label")?.remove();
    }
  }
  for (const math of fragment.querySelectorAll("math")) {
    const tex = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (!tex?.trim()) continue;
    if (math.getAttribute("display") === "block") {
      const block = document.createElement("pre");
      block.setAttribute("data-qn-clipboard-math", "");
      block.textContent = tex;
      math.replaceWith(block);
    } else {
      const inline = document.createElement("span");
      inline.setAttribute("data-qn-clipboard-math", tex);
      inline.textContent = `$${tex}$`;
      math.replaceWith(inline);
    }
  }
  fragment
    .querySelectorAll("script,style,meta,link,iframe,object,embed,svg,math,template,noscript")
    .forEach((node) => node.remove());
  for (const image of fragment.querySelectorAll("img")) {
    image.replaceWith(document.createTextNode(image.alt));
  }
  for (const marker of fragment.querySelectorAll(`span[${portableImageAttribute}]`)) {
    const source = marker.getAttribute(portableImageAttribute) ?? "";
    marker.removeAttribute(portableImageAttribute);
    if (!imageOrigin || marker.childElementCount) continue;
    const image = source.startsWith("<img")
      ? parseNoteImageTag(source)
      : parseMarkdownNoteImage(source);
    if (!image || !clipboardLocalImage(image.src, imageOrigin) || marker.textContent !== image.alt)
      continue;
    marker.setAttribute(portableImageAttribute, formatNoteImage(image, image.width, true));
    marker.removeAttribute("style");
    // Turndown's blank rule takes priority over custom rules on empty spans.
    if (!image.alt.trim()) marker.textContent = "\u2060";
  }
  for (const link of fragment.querySelectorAll("a")) {
    if (!safeHref(link.getAttribute("href") ?? "")) link.removeAttribute("href");
  }
  const noteLabel = (element: Element) => {
    const label = element.getAttribute("data-quicknote-footnote") ?? "";
    return /^[^\s[\]\\]+$/u.test(label) ? label : null;
  };
  for (const reference of fragment.querySelectorAll("sup.qn-export-footnote-ref")) {
    const label = noteLabel(reference);
    if (!label) continue;
    const marker = document.createElement("span");
    marker.setAttribute("data-qn-clipboard-footnote", label);
    marker.textContent = `[^${label}]`;
    const following = reference.nextSibling;
    if (
      reference.parentElement?.tagName === "P" &&
      following?.nodeType === Node.TEXT_NODE &&
      following.nodeValue?.startsWith(":")
    ) {
      let previous = reference.previousSibling;
      while (previous?.nodeType === Node.TEXT_NODE && /^[ \t\r\n]*$/.test(previous.nodeValue ?? ""))
        previous = previous.previousSibling;
      if (!previous || previous.nodeName === "BR") {
        // After clipping a paragraph, this punctuation would otherwise start a definition.
        following.nodeValue = following.nodeValue.slice(1);
        marker.textContent += ":";
      }
    }
    reference.replaceWith(marker);
  }
  for (const endnotes of fragment.querySelectorAll("section.qn-export-footnotes")) {
    const definitions: HTMLElement[] = [];
    for (const item of endnotes.querySelectorAll(":scope > ol > li[data-quicknote-footnote]")) {
      const label = noteLabel(item);
      if (!label) continue;
      item.querySelector(":scope > .qn-export-footnote-returns")?.remove();
      const definition = document.createElement("div");
      definition.setAttribute("data-qn-clipboard-footnote", label);
      definition.append(...item.childNodes);
      definitions.push(definition);
    }
    if (definitions.length) endnotes.replaceWith(...definitions);
  }
  for (const node of fragment.querySelectorAll<HTMLElement>("span[style]")) {
    const style = node.style;
    const children = document.createDocumentFragment();
    children.append(...Array.from(node.childNodes));
    let wrapped: DocumentFragment | HTMLElement = children;
    const wrap = (tag: string) => {
      const element = document.createElement(tag);
      element.append(wrapped);
      wrapped = element;
    };
    if (style.fontWeight === "bold" || Number.parseInt(style.fontWeight, 10) >= 600) wrap("strong");
    if (style.fontStyle === "italic") wrap("em");
    const decoration = style.textDecorationLine || style.textDecoration;
    if (decoration.includes("line-through")) wrap("del");
    if (decoration.includes("underline")) wrap("u");
    if (style.verticalAlign === "sub") wrap("sub");
    if (style.verticalAlign === "super") wrap("sup");
    node.replaceWith(wrapped);
  }
  return turndown.turndown(fragment);
}

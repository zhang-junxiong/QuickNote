import MarkdownIt, { type Env, type Token } from "markdown-it";
import { loadMathRenderer } from "@/features/editor/markdown/math-render";
import { relativeAssetFromWorkspace } from "@/features/editor/markdown/asset-url";
import { installMarkdownItCallouts } from "@/features/editor/markdown/callouts";
import calloutStylesheet from "@/features/editor/markdown/callouts.css?inline";
import { renderMermaidDiagram } from "@/features/editor/markdown/diagram-render";
import {
  externalMarkdownPath,
  isExternalLocalLink,
  isSafeExternalUrl,
  resolveWorkspaceAttachmentLink,
  resolveWorkspaceDocumentLink,
  resolveWorkspaceMarkdownLink,
  resolveWorkspaceRelativePath,
} from "@/features/editor/markdown/link-utils";
import { containsMathTokens, useMarkdownMath } from "@/features/editor/markdown/markdown-it-math";
import { useMarkdownFrontMatter } from "@/features/editor/markdown/markdown-it-front-matter";
import { useMarkdownFootnotes } from "@/features/editor/markdown/markdown-it-footnotes";
import { useMarkdownTasks } from "@/features/editor/markdown/markdown-it-tasks";
import { useMarkdownNoteImages } from "@/features/editor/markdown/markdown-it-note-images";
import {
  printPageBreakToken,
  useMarkdownPageBreaks,
} from "@/features/editor/markdown/markdown-it-page-break";
import { useMarkdownTypography } from "@/features/editor/markdown/typographic-syntax";
import { useMarkdownTableBreaks } from "@/features/editor/markdown/markdown-it-table-break";
import { tableCellBreakSpans } from "@/features/editor/markdown/table-model";
import {
  createDocumentAnchorResolver,
  decodeDocumentFragment,
  documentHeadingsWithAnchors,
  namedAnchorNames,
  numberDocumentHeadings,
} from "@/features/notes/document-outline";
import stylesheet from "./document-export.css?inline";
import { pdfRunningTextCss, type PdfRunningText } from "./pdf-running-text";

const htmlPrintPage = "@page { size: A4; margin: 16mm 18mm; }";

export interface DocumentExportOptions {
  markdown: string;
  title: string;
  format?: "html" | "pdf" | "docx";
  includeHeadingNumbers?: boolean;
  includeBookmarks?: boolean;
  pageBreakBeforeHeadings?: boolean;
  pdfRunningText?: PdfRunningText & { printableWidthPx?: number };
  /** Actual workspace-relative Markdown path, with decoded filesystem characters. */
  notePath: string;
  /** Read a note-relative, percent-encoded image path with the app's filesystem checks. */
  readImage?: (href: string) => Promise<string | null>;
}

type BodyFormat = NonNullable<DocumentExportOptions["format"]> | "reference";
type DocumentBodyOptions = Pick<
  DocumentExportOptions,
  "markdown" | "notePath" | "readImage" | "includeHeadingNumbers" | "pageBreakBeforeHeadings"
> & { format: BodyFormat };

const rasterPath = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const rasterData = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[a-zA-Z0-9+/]+={0,2}$/;
const maxImageLength = 16 * 1024 * 1024;
const maxImagesLength = 32 * 1024 * 1024;
const maxDiagramsLength = 8 * 1024 * 1024;
const anchorClose = /^<\/a\s*>$/i;
const parser = new MarkdownIt({ html: true, breaks: true, linkify: true });
useMarkdownFrontMatter(parser);
useMarkdownMath(parser);
useMarkdownFootnotes(parser);
useMarkdownTasks(parser);
useMarkdownTypography(parser);
installMarkdownItCallouts(parser);
useMarkdownNoteImages(parser);
useMarkdownPageBreaks(parser);
useMarkdownTableBreaks(parser, tableCellBreakSpans);
const escape = parser.utils.escapeHtml;

parser.renderer.rules[printPageBreakToken] = () =>
  '<div class="qn-export-page-break" aria-hidden="true"></div>\n';

function isAnchorOnly(children: readonly Token[]): boolean {
  let foundAnchor = false;
  let open = false;
  for (const token of children) {
    if (token.type === "text" && !token.content.trim()) continue;
    if (token.type !== "html_inline") return false;
    if (namedAnchorNames(token.content).length) {
      foundAnchor = true;
      open = true;
    } else if (open && anchorClose.test(token.content)) {
      open = false;
    } else {
      return false;
    }
  }
  return foundAnchor;
}

function applyPageBreaks(tokens: Token[], betweenHeadings: boolean) {
  const result: Token[] = [];
  let previousContent = false;
  let previousHeading = false;
  let pendingBreak: number | null = null;
  for (const [index, token] of tokens.entries()) {
    if (token.type === printPageBreakToken) {
      if (previousContent && pendingBreak === null) {
        pendingBreak = result.length;
        result.push(token);
      }
      continue;
    }
    result.push(token);
    // A named anchor, a hidden definition and generated endnotes don't delimit source content.
    if (token.level !== 0 || (!token.map && token.type !== "quicknote_footnote_definition")) {
      continue;
    }
    if (token.type === "html_block" && namedAnchorNames(token.content.trim()).length) continue;
    if (token.type === "paragraph_open" && isAnchorOnly(tokens[index + 1]?.children ?? [])) {
      token.attrJoin("class", "qn-export-anchor-only");
      continue;
    }
    if (token.type === "heading_open" && token.tag === "h1") {
      if (betweenHeadings && previousHeading && pendingBreak === null) {
        token.attrJoin("class", "qn-export-heading-page-start");
      }
      previousHeading = true;
    }
    previousContent = true;
    pendingBreak = null;
  }
  if (pendingBreak !== null) result.splice(pendingBreak, 1);
  return result;
}

type ExportEnvironment = {
  images: ReadonlyMap<string, string>;
  remainingImageLength: number;
  diagrams: ReadonlyMap<Token, string>;
  remainingDiagramLength: number;
  contents: string;
  headingNumbers: ReadonlyMap<Token, string>;
  emittedAnchors: Set<string>;
};

function numberPrefix(
  className: "qn-export-heading-number" | "qn-export-contents-number",
  number: string,
) {
  const label = escape(number);
  return `<span class="${className}" data-heading-number="${label}">${label}</span> `;
}

const renderHeadingOpen = parser.renderer.rules.heading_open;
parser.renderer.rules.heading_open = (tokens, index, options, env, renderer) => {
  const start = renderHeadingOpen
    ? renderHeadingOpen(tokens, index, options, env, renderer)
    : renderer.renderToken(tokens, index, options);
  const number = (env as ExportEnvironment | undefined)?.headingNumbers?.get(tokens[index]!);
  return number ? start + numberPrefix("qn-export-heading-number", number) : start;
};

function isMermaidFence(token: Token, lines: readonly string[]): boolean {
  if (
    token.type !== "fence" ||
    token.level !== 0 ||
    token.info.trim().toLowerCase() !== "mermaid" ||
    !token.map
  )
    return false;
  const closing = /^ {0,3}(`+|~+)[\t ]*$/.exec(lines[token.map[1] - 1] ?? "")?.[1];
  return closing?.startsWith(token.markup) ?? false;
}

const renderFence = parser.renderer.rules.fence!;
parser.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!;
  const context = env as ExportEnvironment | undefined;
  const data = context?.diagrams.get(token);
  if (context && data && data.length <= context.remainingDiagramLength) {
    context.remainingDiagramLength -= data.length;
    return `<figure class="qn-export-diagram"><img src="${escape(data)}" alt="Mermaid 图表"></figure>\n`;
  }
  return renderFence(tokens, index, options, env, renderer);
};

function renderRawAnchor(raw: string, environment: Env | undefined): string | null {
  const env = environment as ExportEnvironment | undefined;
  if (!env) return null;
  const ids = namedAnchorNames(raw.trim());
  if (!ids.length) return null;
  let output = "";
  for (const id of ids) {
    if (env.emittedAnchors.has(id)) continue;
    env.emittedAnchors.add(id);
    output += `<span id="${escape(id)}"></span>`;
  }
  return output;
}

parser.renderer.rules.html_inline = (tokens, index, _options, env) =>
  renderRawAnchor(tokens[index]!.content, env) ?? escape(tokens[index]!.content);
parser.renderer.rules.html_block = (tokens, index, _options, env) =>
  renderRawAnchor(tokens[index]!.content, env) ?? `<pre>${escape(tokens[index]!.content)}</pre>\n`;
parser.renderer.rules.quicknote_export_toc = (_tokens, _index, _options, env) =>
  (env as ExportEnvironment | undefined)?.contents ?? "";
parser.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!;
  const href = String(token.attrGet("src") ?? "");
  const alt = renderer.renderInlineAsText(token.children ?? [], options, env);
  const context = env as ExportEnvironment | undefined;
  const data = context?.images.get(href);
  if (!context || !data || data.length > context.remainingImageLength) {
    return `<span class="qn-image-missing">${escape(alt ? `[图片未嵌入：${alt}]` : "[图片未嵌入]")}</span>`;
  }
  context.remainingImageLength -= data.length;
  token.attrSet("src", data);
  token.attrSet("alt", alt);
  return renderer.renderToken(tokens, index, options);
};

type Heading = { label: string; fragment: string | null; level: number; number?: string };

function indexHeadings(
  source: string,
  headings: ReturnType<typeof documentHeadingsWithAnchors>,
  numbers: ReadonlyMap<number, string> | null,
) {
  const byLine = new Map<number, Heading>();
  let offset = 0;
  let next = 0;
  for (const [number, line] of source.split("\n").entries()) {
    const heading = headings[next];
    if (heading && heading.position <= offset + line.length) {
      byLine.set(number, {
        label: heading.text,
        fragment: heading.href,
        level: heading.level,
        number: numbers?.get(heading.position),
      });
      next += 1;
    }
    offset += line.length + 1;
  }
  return byLine;
}

function contentsHtml(headings: Heading[]) {
  // A numbered title with no slug still belongs in the printed hierarchy, but
  // has no destination. Retain the previous link-only list when numbering is off.
  const visible = headings.filter(({ fragment, number }) => fragment || number);
  if (!visible.length) {
    return '<nav class="qn-export-toc" aria-label="文档目录"><p>目录</p>文档没有可链接的标题。</nav>\n';
  }
  const minimum = visible.reduce((value, { level }) => Math.min(value, level), 6);
  const entries = visible.map(({ label, level, fragment, number }) => {
    const text = (number ? numberPrefix("qn-export-contents-number", number) : "") + escape(label);
    const entry = fragment ? `<a href="${escape(fragment)}">${text}</a>` : `<span>${text}</span>`;
    return `<li class="qn-toc-level-${level - minimum}">${entry}</li>`;
  });
  return `<nav class="qn-export-toc" aria-label="文档目录"><p>目录</p><ol>${entries.join("")}</ol></nav>\n`;
}

/** Use [TOC] only as an independent root paragraph, retaining a real link reference named "toc". */
function replaceContents(tokens: Token[]) {
  for (let index = tokens.length - 3; index >= 0; index -= 1) {
    const [block, inline, end] = tokens.slice(index, index + 3);
    if (
      block?.type !== "paragraph_open" ||
      block.level !== 0 ||
      inline?.content.trim().toLowerCase() !== "[toc]" ||
      inline.children?.length !== 1 ||
      inline.children[0]?.type !== "text" ||
      end?.type !== "paragraph_close"
    )
      continue;
    block.type = "quicknote_export_toc";
    tokens.splice(index, 3, block);
  }
}

function linkTarget(
  href: string,
  notePath: string,
  sameDocument: (fragment: string) => string | null,
  format: BodyFormat,
): string | null {
  if (href.startsWith("#")) return sameDocument(href.slice(1));
  if (isSafeExternalUrl(href)) return href;
  if (format === "reference" && externalMarkdownPath(notePath)) {
    if (!isExternalLocalLink(notePath, href)) return null;
    const filename = pathBasename(notePath);
    const target = resolveWorkspaceMarkdownLink(filename, href);
    return target?.relativePath.toLowerCase() === filename.toLowerCase() && target.fragment !== null
      ? sameDocument(target.fragment)
      : href;
  }
  const target =
    format === "reference"
      ? resolveWorkspaceDocumentLink(notePath, href)
      : resolveWorkspaceMarkdownLink(notePath, href);
  if (!target) {
    const attachment = format === "reference" && resolveWorkspaceAttachmentLink(notePath, href);
    return attachment ? encodeWorkspaceRelativeHref(notePath, attachment.relativePath) : null;
  }
  const { relativePath, fragment } = target;
  if (relativePath.toLowerCase() === notePath.toLowerCase() && fragment !== null) {
    return sameDocument(fragment);
  }
  if (format === "pdf") return null;
  const path = encodeWorkspaceRelativeHref(notePath, relativePath);
  if (fragment === null) return path;
  const name = fragment === "" ? "" : decodeDocumentFragment(fragment);
  return name === null ? null : path + "#" + encodeURIComponent(name);
}

function pathBasename(notePath: string): string {
  return notePath.slice(Math.max(notePath.lastIndexOf("/"), notePath.lastIndexOf("\\")) + 1);
}

function encodeWorkspaceRelativeHref(notePath: string, resolvedPath: string): string {
  return relativeAssetFromWorkspace(notePath, resolvedPath)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

async function embedImages(
  images: Set<string>,
  notePath: string,
  readImage: DocumentExportOptions["readImage"],
): Promise<Map<string, string>> {
  const embedded = new Map<string, string>();
  if (!readImage) return embedded;
  const cache = new Map<string, string | null>();
  let length = 0;
  for (const href of images) {
    const path = !href.includes("#") && resolveWorkspaceRelativePath(notePath, href);
    if (!path || !rasterPath.test(path)) continue;
    const cached = cache.get(path);
    if (cached !== undefined) {
      if (cached) embedded.set(href, cached);
      continue;
    }
    cache.set(path, null);
    try {
      const data = await readImage(encodeWorkspaceRelativeHref(notePath, path));
      if (!data || data.length > maxImageLength || !rasterData.test(data)) continue;
      if (length + data.length > maxImagesLength) continue;
      length += data.length;
      cache.set(path, data);
      embedded.set(href, data);
    } catch {
      // Report the unavailable image at its position rather than aborting document export.
    }
  }
  return embedded;
}

async function embedDiagrams(tokens: Token[], source: string): Promise<Map<Token, string>> {
  const diagrams = new Map<Token, string>();
  if (!tokens.some((token) => token.type === "fence")) return diagrams;
  const lines = source.split("\n");
  const seen = new Map<string, string | null>();
  let remaining = maxDiagramsLength;
  for (const token of tokens) {
    if (!isMermaidFence(token, lines)) continue;
    let image = seen.get(token.content);
    if (image === undefined) {
      const result = await renderMermaidDiagram(token.content);
      image = result.ok && result.dataUrl.length <= remaining ? result.dataUrl : null;
      if (image) remaining -= image.length;
      seen.set(token.content, image);
    }
    if (image) diagrams.set(token, image);
  }
  return diagrams;
}

/** Render the safe Markdown content shared by exports and the read-only reference pane. */
export async function renderDocumentBody({
  markdown,
  format,
  includeHeadingNumbers = false,
  pageBreakBeforeHeadings = false,
  notePath,
  readImage,
}: DocumentBodyOptions): Promise<string> {
  const source = markdown.replace(/\r\n?/g, "\n");
  const environment = {};
  const tokens = applyPageBreaks(
    parser.parse(source, environment),
    format === "pdf" && pageBreakBeforeHeadings,
  );
  if (containsMathTokens(tokens) && !(await loadMathRenderer())) {
    throw new Error("无法加载离线公式组件，请重试");
  }
  const outline = documentHeadingsWithAnchors(source);
  const anchors = new Map<number, string>();
  for (const { position, href } of outline) if (href) anchors.set(position, href);
  const numbers = includeHeadingNumbers ? numberDocumentHeadings(outline) : null;
  const headings = indexHeadings(source, outline, numbers);
  const resolveAnchor = createDocumentAnchorResolver(source);
  const sameDocument = (fragment: string) => {
    if (!fragment) return "#";
    const name = decodeDocumentFragment(fragment);
    if (name === null) return null;
    const position = resolveAnchor(name);
    return (
      (position === null ? undefined : anchors.get(position)) ?? "#" + encodeURIComponent(name)
    );
  };

  const imageLinks = new Set<string>();
  const headingNumbers = new Map<Token, string>();
  for (const token of tokens) {
    if (token.type === "heading_open" && token.map) {
      const heading = headings.get(token.map[0]);
      const id = heading?.fragment && decodeDocumentFragment(heading.fragment.slice(1));
      if (id) token.attrSet("id", id);
      if (heading?.number && token.tag === `h${heading.level}`) {
        headingNumbers.set(token, heading.number);
      }
    }
    const inline = token.children ?? [];
    let inertAnchorOpen = false;
    for (const child of inline) {
      if (child.type === "link_open") {
        const href = linkTarget(
          String(child.attrGet("href") ?? ""),
          notePath,
          sameDocument,
          format,
        );
        if (href) child.attrSet("href", href);
        else child.attrs = child.attrs?.filter(([name]) => name !== "href") ?? null;
        if (href && isSafeExternalUrl(href)) child.attrSet("rel", "noreferrer noopener");
      } else if (child.type === "image") {
        const href = child.attrGet("src");
        if (typeof href === "string" && href) imageLinks.add(href);
      } else if (child.type === "html_inline") {
        if (namedAnchorNames(child.content).length) inertAnchorOpen = true;
        if (inertAnchorOpen && anchorClose.test(child.content)) {
          child.content = "";
          inertAnchorOpen = false;
        }
      }
    }
  }

  replaceContents(tokens);
  const imageNotePath =
    format === "reference" && externalMarkdownPath(notePath) ? pathBasename(notePath) : notePath;
  const [images, diagrams] = await Promise.all([
    embedImages(imageLinks, imageNotePath, readImage),
    // Word can retain the editable diagram source when this renderer produces SVG.
    format === "docx" ? new Map<Token, string>() : embedDiagrams(tokens, source),
  ]);
  const renderEnv: ExportEnvironment = {
    ...environment,
    images,
    remainingImageLength: maxImagesLength,
    diagrams,
    remainingDiagramLength: maxDiagramsLength,
    contents: contentsHtml([...headings.values()]),
    headingNumbers,
    emittedAnchors: new Set<string>(),
  };
  return parser.renderer.render(tokens, parser.options, renderEnv);
}

/** Generate a self-contained, offline HTML page. The caller chooses where to save or print it. */
export async function renderExportDocument({
  title,
  format = "html",
  includeBookmarks = false,
  pdfRunningText,
  ...bodyOptions
}: DocumentExportOptions): Promise<string> {
  const body = await renderDocumentBody({ ...bodyOptions, format });
  const printStyles =
    format === "pdf" ? pdfRunningTextCss(pdfRunningText, title) : "\n" + htmlPrintPage;
  const bookmarkAttribute = format === "pdf" && includeBookmarks ? " data-pdf-bookmarks" : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(title)}</title>
<style>${stylesheet}\n${calloutStylesheet}${printStyles}</style>
</head>
<body><main class="qn-export-document"${bookmarkAttribute}>${body}</main></body>
</html>
`;
}

import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, Facet, Prec, type EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { frontMatterSource } from "./front-matter";
import {
  clipboardDocument,
  readClipboardOrigin,
  rebaseClipboardMarkdown,
  sameClipboardWorkspace,
  withClipboardOrigin,
} from "./clipboard-origin";
import { planFootnotePaste } from "./clipboard-footnotes";
import { readEditorCallouts } from "./callout-editor";
import { calloutLabels } from "./callouts";
import { documentFootnotes } from "./footnote-editor";
import { completeMarkdownTree, renderedMarkdownText } from "./markdown-readable-text";
import {
  clipboardFootnoteMarker,
  clipboardHtmlToMarkdown,
  markdownToClipboardHtml,
  markdownWithClipboardFootnotes,
  MAX_HTML_LENGTH,
} from "./rich-clipboard";
import { writePlainTextClipboard } from "./clipboard-text";
import { inlineStyleEnvelope } from "./clipboard-style";
import { contentsForClipboard } from "./table-of-contents";
import { selectedFencedCodeText } from "./code-fence-content";
import { encodePlainMarkdownText } from "./plain-text-paste";
import { scanMarkdownMath } from "./math-syntax";
import { renderTableInline, tableLinkReferences } from "./table-inline";
import { pasteStandaloneTable } from "./table-paste-insert";
import type { Tree } from "@lezer/common";

const rawCopyRequested = new WeakSet<EditorView>();
const plainPasteUntil = new WeakMap<EditorView, number>();
type CopiedContents = ReturnType<typeof contentsForClipboard>;
type ClipboardReferences = NonNullable<Parameters<typeof markdownToClipboardHtml>[2]>["references"];

function richSource(
  state: EditorState,
  tree: Tree,
  from: number,
  to: number,
  contents: CopiedContents,
  references: ClipboardReferences,
  referenceTags: readonly { from: number; to: number; markdown: string }[] = [],
) {
  const { before, after } = inlineStyleEnvelope(
    tree,
    from,
    to,
    (start, end) => state.sliceDoc(start, end),
    references,
  );
  const parts = [before];
  let position = from;
  const replacements = contents?.replacements ?? [];
  for (const replacement of referenceTags.length
    ? [...replacements, ...referenceTags].sort((left, right) => left.from - right.from)
    : replacements) {
    if (replacement.from < position) continue;
    parts.push(state.sliceDoc(position, replacement.from), replacement.markdown);
    position = replacement.to;
  }
  return parts.join("") + state.sliceDoc(position, to) + after;
}

function rawSource(state: EditorState) {
  return selectedRanges(state)
    .map(({ from, to }) => state.sliceDoc(from, to))
    .join(state.lineBreak);
}

export const inlineClipboardMode = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

function selectedRanges(state: EditorState) {
  const ranges = state.selection.ranges.filter((range) => !range.empty);
  if (ranges.length) return ranges;
  return Array.from(
    new Set(state.selection.ranges.map(({ from }) => state.doc.lineAt(from).number)),
    (number) => state.doc.line(number),
  );
}

function richCopyRanges(state: EditorState, selected = selectedRanges(state)) {
  const header = frontMatterSource(state);
  return selected.map(({ from, to }) => {
    const start = header && from === header.from && to > header.to ? header.nextLineFrom : from;
    return { from: start, to, contents: contentsForClipboard(state, start, to) };
  });
}

function richSelectionHtml(
  state: EditorState,
  tree: Tree,
  ranges: ReturnType<typeof richCopyRanges>,
  options: NonNullable<Parameters<typeof markdownToClipboardHtml>[2]>,
) {
  if (!ranges.some(({ from, to }) => state.sliceDoc(from, to).includes("[^"))) {
    const html = ranges.map(({ from, to, contents }) =>
      markdownToClipboardHtml(
        richSource(state, tree, from, to, contents, options.references),
        contents?.headingIds,
        options,
      ),
    );
    return html.some(Boolean) ? html.join("\n") : "";
  }

  const { definitions, markers } = documentFootnotes(state);
  const source = state.doc.toString();
  const marker = clipboardFootnoteMarker(source);

  let index = 0;
  const fragments = ranges.map(({ from, to, contents }) => {
    const tags: { from: number; to: number; markdown: string }[] = [];
    const tag = (offset: number) => tags.push({ from: offset, to: offset, markdown: marker });
    let insideDefinitionUntil = -1;
    for (; index < markers.length; index += 1) {
      const occurrence = markers[index]!;
      if (occurrence.from >= to) break;
      if (occurrence.from < from) continue;
      if (occurrence.kind === "definition") {
        if (occurrence.markerTo > to) continue;
        insideDefinitionUntil = occurrence.to;
        if (definitions.get(occurrence.key) === occurrence) tag(occurrence.from + 2);
      } else if (
        occurrence.to <= to &&
        occurrence.from >= insideDefinitionUntil &&
        definitions.has(occurrence.key)
      ) {
        tag(occurrence.from + 2);
        // Cutting off preceding prose must not turn a reference plus colon into a definition.
        if (occurrence.to < to && source[occurrence.to] === ":") tag(occurrence.to);
      }
    }
    return {
      source: richSource(state, tree, from, to, contents, options.references, tags),
      headingIds: contents?.headingIds,
    };
  });
  return markdownWithClipboardFootnotes(fragments, options, { definitions, marker });
}

function clipboardPlainText(
  state: EditorState,
  tree: Tree,
  from: number,
  to: number,
  contents: CopiedContents,
  document: Document,
) {
  const replacements: { from: number; to: number; text: string }[] = [
    ...(contents?.replacements ?? []),
  ];
  for (const { markerFrom, markerTo, kind } of readEditorCallouts(state, from, to)) {
    if (from <= markerFrom && markerTo <= to) {
      replacements.push({
        from: markerFrom,
        to: markerTo,
        text: calloutLabels[kind].title,
      });
    }
  }

  return renderedMarkdownText(state, tree, from, to, {
    replacements,
    renderTableCell: (source, links) => renderTableInline(document, source, links).text,
  });
}

export const inlineClipboard = EditorView.domEventHandlers({
  copy(event, view) {
    if (
      !event.clipboardData ||
      !(event.target instanceof Node) ||
      !view.contentDOM.contains(event.target) ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    )
      return false;
    const nativeSelection = view.contentDOM.ownerDocument.getSelection();
    if (
      nativeSelection?.anchorNode &&
      nativeSelection.focusNode &&
      (!view.contentDOM.contains(nativeSelection.anchorNode) ||
        !view.contentDOM.contains(nativeSelection.focusNode))
    ) {
      return false;
    }

    const { state } = view;
    event.clipboardData.clearData();
    if (rawCopyRequested.has(view)) {
      event.clipboardData.setData("text/plain", rawSource(state));
      return true;
    }
    const code = selectedFencedCodeText(state);
    if (code !== null) {
      event.clipboardData.setData("text/plain", code);
      return true;
    }
    const tree = completeMarkdownTree(state);
    const ranges = richCopyRanges(state);
    const text = ranges.map(({ from, to, contents }) =>
      clipboardPlainText(state, tree, from, to, contents, view.dom.ownerDocument),
    );
    event.clipboardData.setData("text/plain", text.join(state.lineBreak));
    const origin = state.facet(clipboardDocument);
    const references = tableLinkReferences(state.doc);
    const html = richSelectionHtml(state, tree, ranges, { imageOrigin: origin, references });
    if (html) event.clipboardData.setData("text/html", withClipboardOrigin(html, origin));
    return true;
  },
});

export function prepareRichClipboardBody(view: EditorView, html: string) {
  const document = view.dom.ownerDocument;
  const target = view.state.facet(clipboardDocument);
  const source = target && readClipboardOrigin(html, document);
  const origin = sameClipboardWorkspace(source, target) ? source : null;
  const markdown = clipboardHtmlToMarkdown(html, document, origin);
  const rebase = (content: string) => rebaseClipboardMarkdown(content, origin, target);
  const footnotes = planFootnotePaste(view.state, markdown, rebase);
  return { text: footnotes ? markdown : rebase(markdown), footnotes };
}

export function applyClipboardFootnotes(
  view: EditorView,
  plan: ReturnType<typeof planFootnotePaste>,
): boolean {
  if (!plan) return false;
  if (plan === "blocked") {
    view.dispatch({
      effects: EditorView.announce.of("无法放置脚注，请检查粘贴位置和未闭合的 Markdown 块"),
    });
    return true;
  }
  view.dispatch(plan);
  return true;
}

export function copyAsHtmlCode(view: EditorView): boolean {
  const { state } = view;
  if (!view.dom.isConnected || view.compositionStarted || !state.facet(inlineClipboardMode))
    return false;
  const announce = (message: string) => {
    if (view.dom.isConnected) view.dispatch({ effects: EditorView.announce.of(message) });
  };
  const tooLarge = () => {
    announce("内容过大，无法复制 HTML 代码，请缩小选区");
    return true;
  };
  const selected = selectedRanges(state);
  if (selected.reduce((size, { from, to }) => size + to - from, 0) > MAX_HTML_LENGTH) {
    return tooLarge();
  }

  const html: string[] = [];
  let size = 0;
  try {
    const tree = completeMarkdownTree(state);
    const options = { references: tableLinkReferences(state.doc) };
    for (const { from, to, contents } of richCopyRanges(state, selected)) {
      const markdown = richSource(state, tree, from, to, contents, options.references);
      if (markdown.length > MAX_HTML_LENGTH) return tooLarge();
      const fragment = markdownToClipboardHtml(markdown, contents?.headingIds, options);
      size += fragment.length + (html.length ? 1 : 0);
      if (size > MAX_HTML_LENGTH) return tooLarge();
      html.push(fragment);
    }
  } catch {
    announce("无法生成可复制的 HTML 代码");
    return true;
  }
  if (!html.some(Boolean)) {
    announce("没有可复制的 HTML 内容");
    return true;
  }
  void writePlainTextClipboard(view.dom.ownerDocument, html.join("\n")).catch(() => {
    announce("无法复制 HTML 代码，请检查剪贴板权限");
  });
  return true;
}

export function copyAsMarkdown(view: EditorView) {
  if (view.compositionStarted) return false;
  // Native copy remains synchronous when the WebView grants it for this key press.
  const document = view.dom.ownerDocument;
  if (view.state.facet(inlineClipboardMode)) {
    rawCopyRequested.add(view);
    try {
      if (document.execCommand?.("copy")) return true;
    } catch {
      // Fall through to the asynchronous clipboard API.
    } finally {
      rawCopyRequested.delete(view);
    }
  }
  const clipboard = document.defaultView?.navigator.clipboard;
  const reportFailure = () =>
    view.dispatch({ effects: EditorView.announce.of("无法复制 Markdown，请检查剪贴板权限") });
  if (clipboard?.writeText) {
    void clipboard.writeText(rawSource(view.state)).catch(reportFailure);
    return true;
  }
  if (!view.state.facet(inlineClipboardMode) && document.execCommand?.("copy")) return true;
  reportFailure();
  return true;
}

function plainPasteSourceRanges(state: EditorState) {
  const metadata = frontMatterSource(state);
  const source = state.doc.toString();
  const formulas = source.includes("$") ? scanMarkdownMath(source) : [];
  const tree = completeMarkdownTree(state);

  return ({ from, to }: { from: number; to: number }) => {
    if (metadata && from >= metadata.bodyFrom && to <= metadata.bodyTo) return true;
    if (formulas.some(({ bodyFrom, bodyTo }) => from >= bodyFrom && to <= bodyTo)) return true;

    for (const side of [1, -1] as const) {
      for (let node = tree.resolve(from, side); node.parent; node = node.parent) {
        if (node.name === "CodeBlock" && to <= node.to) return true;
        if (node.name !== "InlineCode" && node.name !== "FencedCode") continue;
        const [open, close] = node.getChildren("CodeMark");
        if (!open) break;
        const fenced = node.name === "FencedCode";
        const start = fenced ? state.doc.lineAt(open.from).to + 1 : open.to;
        const end =
          close && fenced ? state.doc.lineAt(close.from).from - 1 : (close?.from ?? node.to);
        if (from >= start && to <= end) return true;
      }
    }
    return false;
  };
}

export function pastePlainBody(view: EditorView, text: string): boolean {
  if (!text || view.state.readOnly || view.compositionStarted) return false;
  const { state } = view;
  const raw = state.toText(text);
  const inlineMode = state.facet(inlineClipboardMode);
  const inSource = inlineMode ? plainPasteSourceRanges(state) : null;
  const escaped = inlineMode ? state.toText(encodePlainMarkdownText(raw.toString())) : raw;
  const replacement = state.changeByRange((range) => {
    const insert = inSource?.(range) ? raw : escaped;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(range.from + insert.length),
    };
  });
  view.dispatch(replacement, {
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste",
    scrollIntoView: true,
  });
  return true;
}

export const clipboardShortcuts = Prec.highest(
  keymap.of([
    { key: "Mod-Shift-c", run: copyAsMarkdown },
    {
      key: "Mod-Shift-v",
      run(view) {
        if (!view.compositionStarted) plainPasteUntil.set(view, Date.now() + 1000);
        return false; // Let the WebView dispatch a trusted paste event.
      },
    },
    {
      key: "Mod-v",
      run(view) {
        plainPasteUntil.delete(view);
        return false;
      },
    },
  ]),
);

export const formattedPaste = Prec.highest(
  EditorView.domEventHandlers({
    paste(event, view) {
      const plain = (plainPasteUntil.get(view) ?? 0) >= Date.now();
      plainPasteUntil.delete(view);
      if (view.state.readOnly) {
        event.preventDefault();
        return true;
      }
      const data = event.clipboardData;
      if (!data || view.compositionStarted) return false;
      if (plain) {
        event.preventDefault();
        pastePlainBody(view, data.getData("text/plain"));
        return true;
      }
      if (!view.state.facet(inlineClipboardMode)) return false;
      let text: string;
      try {
        if (pasteStandaloneTable(view, data) === "inserted") {
          event.preventDefault();
          return true;
        }
        if (
          Array.from(data.items ?? []).some(
            (item) => item.kind === "file" && item.type.startsWith("image/"),
          )
        )
          return false;
        const rich = prepareRichClipboardBody(view, data.getData("text/html"));
        if (rich.footnotes) {
          event.preventDefault();
          applyClipboardFootnotes(view, rich.footnotes);
          return true;
        }
        text = rich.text;
      } catch {
        return false;
      }
      if (!text) return false;
      event.preventDefault();
      view.dispatch(view.state.replaceSelection(text), {
        userEvent: "input.paste",
        scrollIntoView: true,
      });
      return true;
    },
  }),
);

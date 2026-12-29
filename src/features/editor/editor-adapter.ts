import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type StateEffect,
} from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightSpecialChars,
  keymap,
  placeholder,
  rectangularSelection,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import type { SyntaxNode } from "@lezer/common";
import type { MarkdownParser } from "@lezer/markdown";
import {
  decodeDocumentFragment,
  documentAnchorPosition,
  documentHeadingAnchors,
} from "@/features/notes/document-outline";
import {
  planOutlineSectionMove,
  type OutlineSectionMove,
} from "@/features/notes/outline-section-move";
import type { SearchContentMatch } from "@/types/api";
import {
  editorFormatShortcutOverrides,
  matchEditorFormatShortcut,
  type EditorFormatShortcuts,
} from "./format-shortcuts";
import { quicknoteMarkdownExtensions } from "./markdown/markdown-extensions";
import { editorAutoPair, type EditorAutoPair } from "./markdown/auto-pair";
import { chineseTyping, type EditorChineseTyping } from "./markdown/chinese-typing";
import {
  clipboardShortcuts,
  copyAsHtmlCode,
  copyAsMarkdown,
  formattedPaste,
  inlineClipboard,
  inlineClipboardMode,
} from "./markdown/inline-clipboard";
import { clipboardDocument } from "./markdown/clipboard-origin";
import { createInlineRenderExtension } from "./markdown/inline-render";
import { inlineHeadingTextStart } from "./markdown/visible-search-text";
import { headingNumberingEnabled } from "./markdown/heading-numbering";
import { formatChineseTypography } from "./markdown/chinese-typography";
import type { ChineseTypographyAction } from "./markdown/chinese-typography-rules";
import {
  copyFencedCode,
  fencedCodeAt,
  keepFencedCodeContainerOnPaste,
  selectedFencedCodeText,
  selectFencedCodeBody,
} from "./markdown/code-fence-content";
import { codeFenceLanguage } from "./markdown/code-fence-languages";
import { prepareFencedCodeIndent } from "./markdown/code-fence-indent";
import {
  imageMetadataEvent,
  imageMetadataTarget,
  imageResizeEvent,
  imageResizeTarget,
  imageViewEvent,
  imageViewTarget,
  type ImageResizeTarget,
  type ImageViewTarget,
} from "./markdown/image-widget";
import {
  noteImageViewItem,
  noteImageViewerItems,
  type NoteImageViewItem,
} from "./markdown/note-image-viewer";
import {
  imageMetadataFields,
  planImageMetadataEdit,
  type ImageMetadataFields,
} from "./markdown/image-metadata";
import { buildAssetUrl } from "./markdown/asset-url";
import { formatNoteImage, NOTE_IMAGE_MAX_WIDTH, parseNoteImageTag } from "./markdown/note-image";
import { resolveEditorMarkdownImage } from "./markdown/markdown-image-reference";
import {
  findLinkAt,
  isExternalLocalLink,
  isExternalMarkdownLink,
  isNavigableEditorLink,
  isOutboundWorkspaceMarkdownLink,
  resolveWorkspaceDocumentLink,
  type LinkInfo,
} from "./markdown/link-utils";
import { prepareEditorLink, type EditorLinkRequest } from "./markdown/link-picker-edit";
import {
  referenceDefinitionByTableKey,
  referenceDefinitionForLink,
} from "./markdown/reference-link-target";
import {
  documentSearchExtensions,
  inlineTableSearchReplacement,
  openDocumentSearch,
} from "./markdown/document-search";
import {
  markdownEditingShortcuts,
  markdownEditorCommands,
  setHeading,
  toggleQuote,
} from "./markdown/editing-shortcuts";
import { createSlashInsert } from "./markdown/slash-insert";
import {
  captureLineEndings,
  preserveLineEndings,
  replaceLineEndings,
  sourceMarkdown,
  type LineEndingSnapshot,
} from "./markdown/line-endings";
import { builtinNoteSnippets, renderNoteSnippet, snippetNoteTitle } from "./note-snippets";
import {
  endSnippetFields,
  prepareSnippetInsertion,
  snippetFieldKeys,
  type SnippetInsertion,
} from "./snippet-insertion";
import { selectionShortcuts } from "./markdown/selection-commands";
import { deleteCurrentLine } from "./markdown/delete-current-line";
import { structuralEditorShortcut } from "./markdown/structural-shortcuts";
import { styleDeletionChanges, styleDeletionScopeAt, styleScopeAt } from "./markdown/style-scope";
import {
  continueChineseNumberOnEnter,
  indentEmptyChineseNumber,
  inlineParagraphKeys,
  sourceListParagraphBreak,
} from "./markdown/paragraph-break";
import { continueOrderedTask } from "./markdown/ordered-task-enter";
import { exitEmptyListOnEnter } from "./markdown/empty-list-enter";
import { markdownBlockDrag } from "./markdown/block-drag";
import {
  deleteMarkdownBlocks,
  insertParagraphBesideBlock,
  moveMarkdownBlock,
  selectMarkdownBlocks,
} from "./markdown/move-markdown-block";
import {
  captureTableTabPosition,
  clearTableTabCell,
  cutTableAxisAt,
  editingTableCellLink,
  flushActiveTableEdit,
  focusTableSourcePosition,
  openTableCellSearch,
  prepareBlurredTableCellLink,
  prepareBlurredTableReadingPosition,
  prepareTableCellLink,
  prepareTableCellResize,
  prepareTableReadingPosition,
  releaseTableEdits,
  restoreTableReadingPosition,
  restoreTableGridSelection,
  restoreTableTabPosition,
  runTableCellFormat,
  tableCellAt,
  tableCellLink,
  tableCellPreviewCaret,
  tableCellReferenceKey,
  tableContextActions,
  tableFocusHistory,
  tableLinkActivateEvent,
  tableLinkPickEvent,
  tableReadingSourceSelection,
  type TableTabPosition,
} from "./markdown/table-widget";
import type { EditorLineTarget } from "./editor-line-jump";
import { parseTableAt } from "./markdown/table-model";
import { insertTableOfContents } from "./markdown/table-of-contents";
import { prepareCalloutKind } from "./markdown/callout-editor";
import type { CalloutKind } from "./markdown/callouts";
import {
  canInsertCallout,
  insertCalloutBlock,
  insertFormulaBlock,
  insertInlineFormula,
  insertMermaidBlock,
  insertPrintPageBreak,
} from "./markdown/preview-insert";
import { trackDocumentStructure } from "./markdown/document-structure";
import { frontMatterSource, frontMatterSources, insertFrontMatter } from "./markdown/front-matter";
import { withFrontMatter } from "./markdown/front-matter-parser";
import { previewSources, structuredPreviewSources } from "./markdown/structured-preview";
import {
  footnoteEditorSupport,
  footnoteMarkerAt,
  insertFootnote,
  jumpFootnoteAt,
} from "./markdown/footnote-editor";
import {
  pasteFromEditorMenu,
  pasteTableFromEditorMenu,
  type TableMenuPasteResult,
} from "./editor-clipboard-actions";
import {
  captureEditorNavigationPosition,
  editorNavigationObserver,
  readingNavigation,
  editorPositionAtLine,
  jumpEditorToPosition,
  jumpEditorToRange,
  restoreEditorNavigationPosition,
  type EditorNavigationPosition,
} from "./navigation-position";
import {
  currentParagraphStyle,
  applyParagraphStyle,
  type ParagraphStyle,
} from "./markdown/paragraph-style";
import { outlinePositionTracking } from "./outline-position";
import type { EditorHelpTopic } from "./editor-help-topics";
import type { WritingStatisticsSnapshot } from "./writing-statistics";
import { writingStatisticsTracking } from "./writing-statistics-tracking";
import { writingViewExtensions, type EditorWritingView } from "./writing-view";

export const DEFAULT_HISTORY_DEPTH = 100;
export type { EditorLinkRequest } from "./markdown/link-picker-edit";
export type { EditorNavigationPosition } from "./navigation-position";

const modelReplacement = Annotation.define<true>();
const emptyEditorHistory = EditorState.create({ extensions: historyField }).field(historyField);

const markdownSupport = markdown({
  extensions: quicknoteMarkdownExtensions,
  codeLanguages: (tag) => codeFenceLanguage(tag, true),
});
markdownSupport.language.parser = withFrontMatter(
  markdownSupport.language.parser as MarkdownParser,
);

export type EditorRenderMode = "inline" | "source";

type EditorDisplaySettings = {
  codeLineNumbers: boolean;
  codeWrapLongLines: boolean;
  headingNumbering: boolean;
};

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--editor-font-size, 15px)",
    backgroundColor: "var(--color-surface)",
    color: "var(--color-text)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-ui)",
    lineHeight: "1.78",
    overflow: "auto",
  },
  ".cm-gutters": { display: "none" },
});

export interface EditorStateOptions {
  readOnly?: boolean;
  historyDepth?: number;
  onChange?: (value: string) => void;
  onLinkShortcut?: (view: EditorView) => boolean;
}

export interface InlineInteractionCallbacks {
  reading?: boolean;
  onOpenLink?: (url: string, origin?: EditorNavigationPosition) => void;
  onLinkError?: (message: string) => void;
  onLinkPicker?: (request: EditorLinkRequest) => void;
  onAnchorNavigated?: (origin: EditorNavigationPosition) => void;
  onEditorContextMenu?: (payload: EditorContextRequest) => void;
  onImageResize?: (request: ImageResizeRequest) => void;
  onImageView?: (request: NoteImageViewRequest) => void;
  onImageMetadata?: (request: ImageMetadataRequest) => void;
  onPasteImage?: () => Promise<string | null>;
  onInsertClipboardImage?: () => void;
  onPickLocalImages?: () => void;
  onSnippetPicker?: (request: SnippetInsertion) => void;
  onCalloutPicker?: (request: EditorCalloutRequest) => void;
}

type TableReadingOrigin = ReturnType<typeof prepareTableReadingPosition>;

export type EditorBlockAction = "select" | "delete" | "before" | "after";

type CodeFenceActions = {
  copy: () => Promise<boolean>;
  indentSelection: (() => Promise<boolean>) | null;
  indentBlock: (() => Promise<boolean>) | null;
};

export interface EditorCalloutRequest {
  action: "insert" | "convert" | "change";
  kind: CalloutKind | null;
  current(): boolean;
  apply(kind: CalloutKind): boolean;
}

export interface EditorContextRequest {
  x: number;
  y: number;
  cell: HTMLTextAreaElement | null;
  link: LinkInfo | { url: string } | null;
  linkAtSelection?: boolean;
  tableLinkOrigin?: TableReadingOrigin;
  tablePreviewCaret?: number | null;
  jumpToLinkDefinition?: () => boolean;
  headingLink?: string;
  image?: ImageResizeTarget;
  imageView?: ImageViewTarget;
  imageMetadata?: ImageViewTarget;
  helpTopic?: EditorHelpTopic;
  selectStyleScope?: () => boolean;
  deleteStyleScope?: () => boolean;
  deleteLine?: () => boolean;
  blockAction?: (action: EditorBlockAction) => boolean;
  formatTypography?: (action: ChineseTypographyAction) => boolean;
  codeActions?: CodeFenceActions;
  callout?: EditorCalloutRequest;
}

export interface EditorCommandContext {
  request: EditorContextRequest;
  tableActions?: ReturnType<typeof tableContextActions>;
  current: () => boolean;
  restoreFocus: (allowDeferred?: boolean) => { cell: HTMLTextAreaElement | null } | null;
  lineCount: number;
  previewLine: (target: EditorLineTarget | null) => void;
  cancelPreview: () => void;
  jumpToLine: (target: EditorLineTarget) => boolean;
}

export interface EditorHeadingNavigation {
  lineCount: number;
  jumpLine: (target: EditorLineTarget) => boolean;
  markdown: string;
  jump: (position: number) => boolean;
  restoreFocus: () => boolean;
}

export interface EditorHelpContext {
  topic: EditorHelpTopic;
  restoreFocus: () => boolean;
}

export interface ImageResizeRequest {
  naturalWidth: number;
  naturalHeight: number;
  width: number | null;
  apply: (width: number | null) => boolean;
}

export interface NoteImageViewRequest {
  items: readonly NoteImageViewItem[];
  initialIndex: number;
  restoreFocus: (dialog?: Element | null) => boolean;
}

type ImageMetadataStatus = "ok" | "invalid-path" | "invalid-text" | "missing-image" | "stale";

export interface ImageMetadataRequest {
  fields: ImageMetadataFields;
  apply: (fields: ImageMetadataFields, signal: AbortSignal) => Promise<ImageMetadataStatus>;
  restoreFocus: (dialog?: Element | null) => boolean;
}

function verifyLocalImage(url: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const image = new Image();
    const finish = (valid: boolean) => {
      signal.removeEventListener("abort", cancel);
      image.onload = null;
      image.onerror = null;
      resolve(valid);
    };
    const cancel = () => {
      finish(false);
      image.removeAttribute("src");
    };
    const hasSize = () => image.naturalWidth > 0 && image.naturalHeight > 0;
    signal.addEventListener("abort", cancel, { once: true });
    image.onerror = () => finish(false);
    try {
      if (typeof image.decode === "function") {
        image.src = url;
        void image.decode().then(
          () => finish(hasSize()),
          () => finish(false),
        );
      } else {
        image.onload = () => finish(hasSize());
        image.src = url;
      }
    } catch {
      finish(false);
    }
  });
}

export type EditorCommand =
  | keyof typeof markdownEditorCommands
  | "tableOfContents"
  | "inlineFormula"
  | "formulaBlock"
  | "mermaidBlock"
  | "pageBreak"
  | "footnote"
  | "frontMatter"
  | "callout"
  | "moveBlockUp"
  | "moveBlockDown"
  | "undo"
  | "redo"
  | "copy"
  | "copyHtmlCode"
  | "copyMarkdown"
  | "cut";

const editorSlashCommands = [
  { label: "代码块", keywords: ["code", "fence"], run: markdownEditorCommands.codeBlock },
  ...["一", "二", "三", "四", "五", "六"].map((name, index) => ({
    label: `${name}级标题`,
    keywords: [`h${index + 1}`, `heading ${index + 1}`],
    run: setHeading(index + 1),
  })),
  { label: "有序列表", keywords: ["ordered", "numbered"], run: markdownEditorCommands.orderedList },
  { label: "无序列表", keywords: ["bullet", "unordered"], run: markdownEditorCommands.bulletList },
  {
    label: "任务列表",
    keywords: ["task", "todo", "checklist"],
    run: markdownEditorCommands.taskList,
  },
  { label: "引用", keywords: ["quote", "blockquote"], run: toggleQuote },
  { label: "提示块", keywords: ["callout", "note", "alert"], run: insertCalloutBlock },
  { label: "行内公式", keywords: ["inline math"], run: insertInlineFormula },
  { label: "公式块", keywords: ["math", "latex"], run: insertFormulaBlock },
  { label: "Mermaid 图表", keywords: ["diagram", "流程图"], run: insertMermaidBlock },
  { label: "文档目录", keywords: ["toc", "contents"], run: insertTableOfContents },
  { label: "脚注", keywords: ["footnote"], run: insertFootnote },
  { label: "分页符", keywords: ["page break"], run: insertPrintPageBreak },
];

function moveInlineBlock(view: EditorView, delta: -1 | 1) {
  return (
    !view.state.readOnly &&
    !view.compositionStarted &&
    flushActiveTableEdit(view, false) &&
    moveMarkdownBlock(view, delta)
  );
}

const inlineBlockKeys = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (
        event.target === view.contentDOM &&
        event.key.toLowerCase() === "a" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !view.compositionStarted &&
        selectFencedCodeBody(view, event.repeat)
      ) {
        event.stopPropagation();
        return true;
      }
      if (
        event.target === view.contentDOM &&
        event.key === "Enter" &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey
      ) {
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.keyCode === 229 ||
          view.compositionStarted ||
          view.state.readOnly
        )
          return false;
        if (
          !event.repeat &&
          (!flushActiveTableEdit(view, false) || !insertParagraphBesideBlock(view, "after"))
        )
          return false;
        event.stopPropagation();
        return true;
      }
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown")
      )
        return false;
      if (!event.isComposing && event.keyCode !== 229) {
        moveInlineBlock(view, event.key === "ArrowUp" ? -1 : 1);
      }
      // Even when a block cannot move, do not fall through to a raw line swap.
      event.stopPropagation();
      return true;
    },
  }),
);

/**
 * 统一的 CodeMirror 扩展装配点。
 * 数据原则：EditorState.doc 是唯一正文来源，扩展只影响显示与交互。
 */
export function createEditorExtensions(options: EditorStateOptions = {}): Extension[] {
  const extensions: Extension[] = [
    highlightSpecialChars(),
    history({
      minDepth: options.historyDepth ?? DEFAULT_HISTORY_DEPTH,
      newGroupDelay: 500,
    }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    rectangularSelection(),
    ...documentSearchExtensions,
    clipboardShortcuts,
    formattedPaste,
    selectionShortcuts,
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, view) {
          if (event.target !== view.contentDOM) return false;
          const action = structuralEditorShortcut(event);
          if (!action) return false;
          const inline = view.state.facet(inlineClipboardMode);
          if (!inline && action !== "deleteLine") return false;
          event.stopPropagation();
          if (event.repeat || view.compositionStarted) return true;
          if (action === "selectStyleScope") {
            prepareStyleScope(view)?.();
            return true;
          }
          if (action !== "selectBlock" && !canEditStructure(view)) return true;
          if (inline && !flushActiveTableEdit(view, false)) return true;
          switch (action) {
            case "deleteStyleScope":
              prepareStyleScope(view, true)?.();
              break;
            case "selectBlock":
              selectMarkdownBlocks(view);
              break;
            case "deleteBlock":
              deleteMarkdownBlocks(view);
              break;
            case "deleteLine":
              deleteCurrentLine(view, !inline);
              break;
          }
          return true;
        },
      }),
    ),
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, view) {
          if (
            event.target !== view.contentDOM ||
            view.compositionStarted ||
            view.state.readOnly ||
            !view.state.facet(EditorView.editable)
          )
            return false;
          const action = matchEditorFormatShortcut(
            event,
            view.state.facet(editorFormatShortcutOverrides),
          );
          if (!action) return matchEditorFormatShortcut(event) !== null;
          if (!event.repeat) {
            if (action === "link" && options.onLinkShortcut) options.onLinkShortcut(view);
            else markdownEditorCommands[action](view);
          }
          return true;
        },
      }),
    ),
    Prec.highest(
      keymap.of([
        { any: continueChineseNumberOnEnter },
        { any: indentEmptyChineseNumber },
        { key: "Enter", run: continueOrderedTask },
        { any: exitEmptyListOnEnter },
      ]),
    ),
    keymap.of([
      ...markdownEditingShortcuts,
      { key: "Mod-Shift-m", run: insertFormulaBlock },
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    markdownSupport,
    trackDocumentStructure,
    frontMatterSources,
    footnoteEditorSupport,
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: "false" }),
    editorTheme,
  ];

  if (options.onChange) {
    extensions.push(
      EditorView.updateListener.of((update) => {
        if (
          update.transactions.some(
            (transaction) => transaction.docChanged && !transaction.annotation(modelReplacement),
          )
        ) {
          options.onChange?.(sourceMarkdown(update.state));
        }
      }),
    );
  }

  if (options.readOnly) {
    extensions.push(EditorState.readOnly.of(true));
  }

  return extensions;
}

export function createEditorState(doc: string, options: EditorStateOptions = {}): EditorState {
  return EditorState.create({
    doc,
    extensions: createEditorExtensions(options),
  });
}

export interface EditorSelectionRange {
  from: number;
  to: number;
}

/** Only restore these offsets and scroll target against the same Markdown content. */
export interface EditorPositionSnapshot {
  top?: number;
  selection: EditorSelection;
  scroll: StateEffect<unknown>;
  history?: unknown;
  lineEndings?: LineEndingSnapshot;
  table?: TableTabPosition;
}

export interface DeferredInsertion {
  current(): boolean;
  insert(text: string): boolean;
}

export interface EditorLinkPreviewRequest {
  href: string;
  current(): boolean;
  open(): void;
}

export type EditorOutlineMoveResult =
  | { status: "ok"; movedPosition: number }
  | { status: "stale" | "invalid" | "links-changed" | "would-change-markdown" };

export interface EditorAdapter {
  getValue(): string;
  getSourceValue(): string;
  captureMarkdown(): string | null;
  capturePosition(): EditorPositionSnapshot;
  captureNavigationPosition(): EditorNavigationPosition | null;
  restoreNavigationPosition(position: EditorNavigationPosition): boolean;
  setValue(value: string): void;
  focus(): void;
  prepareHelp(topic?: EditorHelpTopic): EditorHelpContext | null;
  prepareCommandContext(fromToolbar?: boolean): EditorCommandContext | null;
  prepareHeadingNavigation(deferReadingPosition?: boolean): EditorHeadingNavigation | null;
  moveOutlineSection(
    request: OutlineSectionMove,
    expectedMarkdown: string,
  ): EditorOutlineMoveResult;
  undo(): void;
  redo(): void;
  destroy(): void;
  setRenderMode(mode: EditorRenderMode): void;
  setAutoPair(settings: EditorAutoPair): void;
  setChineseTyping(settings: EditorChineseTyping): void;
  setFormatShortcuts(settings: EditorFormatShortcuts): void;
  setDisplaySettings(settings: EditorDisplaySettings): void;
  setWritingView(modes?: EditorWritingView): void;
  setOutlineTracking(enabled: boolean): void;
  setStatisticsTracking(enabled: boolean): void;
  setReadOnly(readOnly: boolean, reading?: boolean): void;
  insertText(text: string): void;
  prepareInsertion(point?: { x: number; y: number }): DeferredInsertion | null;
  prepareSnippetInsertion(): SnippetInsertion | null;
  getSelection(): EditorSelectionRange | null;
  setSelection(from: number, to?: number): void;
  openSearch(replace: boolean, cell?: HTMLTextAreaElement | null): void;
  revealSearchMatch(match: SearchContentMatch): boolean;
  prepareLinkPreview(target: HTMLElement): EditorLinkPreviewRequest | null;
  activateLink(url: string, tableOrigin?: TableReadingOrigin): void;
  rememberToolbarOrigin(previous: EventTarget | null): void;
  insertLinkFromToolbar(): void;
  insertTableFromToolbar(): boolean;
  setParagraphStyle(style: string): boolean;
  resizeImage(target: ImageResizeTarget): boolean;
  openImageViewer(target: ImageViewTarget): boolean;
  editImageMetadata(target: ImageViewTarget): boolean;
  jumpToAnchor(fragment: string): boolean;
  navigateToPosition(position: number): boolean;
  runCommand(command: EditorCommand, cell?: HTMLTextAreaElement | null): boolean;
  pasteFromClipboard(plain: boolean, cell?: HTMLTextAreaElement | null): Promise<boolean>;
  pasteTableFromClipboard(): Promise<TableMenuPasteResult>;
}

export interface CreateEditorAdapterOptions extends EditorStateOptions, InlineInteractionCallbacks {
  parent: HTMLElement;
  initial?: string;
  initialPosition?: EditorPositionSnapshot | null;
  notePath?: string;
  /** 笔记所属工作区；多工作区下用于解析附件。 */
  workspaceId?: string | null;
  externalDocumentId?: string | null;
  mode?: EditorRenderMode;
  autoPair?: EditorAutoPair;
  chineseTyping?: EditorChineseTyping;
  formatShortcuts?: EditorFormatShortcuts;
  displaySettings?: EditorDisplaySettings;
  writingView?: EditorWritingView;
  trackOutline?: boolean;
  onParagraphStyle?: (value: ParagraphStyle) => void;
  onOutlinePosition?: (position: number) => void;
  trackStatistics?: boolean;
  onStatistics?: (statistics: WritingStatisticsSnapshot) => void;
}

function interactionHandlers(options: CreateEditorAdapterOptions): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const { onInsertClipboardImage, onPasteImage } = options;
      if ((!onInsertClipboardImage && !onPasteImage) || view.state.readOnly) return false;
      const data = event.clipboardData;
      const items = Array.from(data?.items ?? []);
      const hasImage = items.some((item) => item.kind === "file" && item.type.startsWith("image/"));
      if (!hasImage) return false;
      if (onInsertClipboardImage) {
        if (
          view.compositionStarted ||
          (event.target instanceof Element && event.target.closest(".cm-table-cell")) ||
          data?.getData("text/plain") ||
          data?.getData("text/tab-separated-values")
        ) {
          return false;
        }
        event.preventDefault();
        onInsertClipboardImage();
        return true;
      }
      if (!onPasteImage) return false;
      event.preventDefault();
      const selection = view.state.selection.main;
      void onPasteImage().then((markdownText) => {
        if (!markdownText || !view.dom.isConnected || view.state.readOnly) return;
        view.dispatch({
          changes: { from: selection.from, to: selection.to, insert: markdownText },
          selection: { anchor: selection.from + markdownText.length },
          scrollIntoView: true,
        });
        view.focus();
      });
      return true;
    },
  });
}

function headingLinkAt(state: EditorState, position: number): string | undefined {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node = tree.resolveInner(position, side);
    while (node.parent && !/^(ATX|Setext)Heading[1-6]$/.test(node.name)) node = node.parent;
    if (/^(ATX|Setext)Heading[1-6]$/.test(node.name)) {
      return documentHeadingAnchors(state.doc.toString()).get(node.from);
    }
  }
  return undefined;
}

function helpTopicAt(
  state: EditorState,
  position: number,
  target: Element | null,
): EditorHelpTopic {
  if (target?.closest(".cm-image-widget")) return "images";
  if (target?.closest(".cm-md-link") || tableCellLink(target)) return "links";
  if (target?.closest(".cm-table-widget")) return "table";
  if (target?.closest("[data-preview-kind]")) return "formulas";
  if (target?.closest(".cm-md-page-break")) return "export";
  if (target?.closest(".qn-front-matter, .qn-callout, .qn-footnote-ref, .qn-footnote-definition"))
    return "structure";
  if (target?.closest(".cm-code-header, .cm-md-codeblock")) return "code";

  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolve(position, side); node; node = node.parent) {
      if (node.name === "Image" || node.name === "QuickNoteImage") return "images";
      if (node.name === "PrintPageBreak") return "export";
      if (
        ["Link", "Autolink", "URL"].includes(node.name) ||
        /^(ATX|Setext)Heading[1-6]$/.test(node.name)
      )
        return "links";
      if (node.name === "Table") return "table";
      if (node.name === "FencedCode") {
        const info = node.getChild("CodeInfo");
        return info && state.doc.sliceString(info.from, info.to).trim().toLowerCase() === "mermaid"
          ? "formulas"
          : "code";
      }
      if (node.name === "CodeBlock" || node.name === "InlineCode") return "code";
    }
  }
  const previews = state.field(structuredPreviewSources, false);
  const contains = (range: { from: number; to: number }) =>
    range.from <= position && position < range.to;
  if (previews?.inline.some(contains) || previews?.blocks.some(contains)) return "formulas";
  const frontMatter = frontMatterSource(state);
  if ((frontMatter && contains(frontMatter)) || footnoteMarkerAt(state, position))
    return "structure";
  return "editing";
}

const linkShortcutLiteralNodes = new Set([
  "CodeBlock",
  "FencedCode",
  "Image",
  "InlineCode",
  "LinkReference",
  "QuickNoteImage",
]);

function bodyLinkForSelection(state: EditorState, notePath: string): LinkInfo | null {
  const { ranges, main } = state.selection;
  if (ranges.length !== 1 || footnoteMarkerAt(state, main.from)) return null;
  const link = findLinkAt(state, main.from);
  if (!link || main.from < link.from || main.from >= link.to || main.to > link.to) return null;
  const from = main.from;
  const to = main.empty ? from + 1 : main.to;
  const overlaps = (area: { from: number; to: number }) => area.from < to && from < area.to;
  let literal = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (linkShortcutLiteralNodes.has(node.name) && overlaps(node)) literal = true;
      return !literal;
    },
  });
  const header = frontMatterSource(state);
  if (literal || (header && overlaps(header))) return null;
  const previews = previewSources(state);
  if (previews.inline.some(overlaps) || previews.blocks.some(overlaps)) return null;
  const url = link.url.trim();
  return isNavigableEditorLink(notePath, url) ? { ...link, url } : null;
}

function canEditStructure(view: EditorView) {
  return !view.state.readOnly && view.state.facet(EditorView.editable);
}

function prepareStyleScope(view: EditorView, deleting = false) {
  const { state } = view;
  const { doc, selection } = state;
  if (!state.facet(inlineClipboardMode) || selection.ranges.length !== 1) return undefined;
  const { main } = selection;
  if (
    footnoteMarkerAt(state, main.from) ||
    previewSources(state).inline.some(({ from, to }) => from <= main.from && main.from < to)
  )
    return undefined;
  const tree = syntaxTree(state);
  const scope = deleting ? styleDeletionScopeAt(doc, tree, main) : styleScopeAt(doc, tree, main);
  if (!scope) return undefined;
  const forward = main.head >= main.anchor;
  return () => {
    if (
      !view.dom.isConnected ||
      view.compositionStarted ||
      view.state.doc !== doc ||
      !view.state.selection.eq(selection) ||
      !view.state.facet(inlineClipboardMode)
    )
      return false;
    if (deleting) {
      if (!canEditStructure(view)) return false;
      const changes = styleDeletionChanges(doc, tree, scope);
      if (!changes) return false;
      view.dispatch({
        changes,
        selection: EditorSelection.cursor(scope.from),
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
        userEvent: "delete",
      });
    } else {
      view.dispatch({
        selection: EditorSelection.range(
          forward ? scope.from : scope.to,
          forward ? scope.to : scope.from,
        ),
        scrollIntoView: true,
        userEvent: "select",
      });
    }
    view.focus();
    return true;
  };
}

function captureInlineBodyActions(
  view: EditorView,
): Pick<EditorContextRequest, "blockAction" | "deleteLine" | "formatTypography"> {
  const { state } = view;
  const inline = state.facet(inlineClipboardMode);
  const { doc, selection } = state;
  const current = () =>
    view.dom.isConnected &&
    !view.compositionStarted &&
    view.state.doc === doc &&
    view.state.selection.eq(selection) &&
    view.state.facet(inlineClipboardMode) === inline;
  const ready = () => current() && (!inline || (flushActiveTableEdit(view, false) && current()));
  const deleteLine = () => ready() && canEditStructure(view) && deleteCurrentLine(view, !inline);
  if (!inline) return { deleteLine };

  return {
    deleteLine,
    blockAction(action) {
      if (!ready()) return false;
      if (action === "select") return selectMarkdownBlocks(view);
      if (action === "delete") return deleteMarkdownBlocks(view);
      return insertParagraphBesideBlock(view, action);
    },
    formatTypography(action) {
      return ready() && formatChineseTypography(view, action);
    },
  };
}

function captureCodeActions(view: EditorView, position: number): CodeFenceActions | undefined {
  const { state } = view;
  if (!state.facet(inlineClipboardMode) || state.selection.ranges.length !== 1) return undefined;
  const fence = fencedCodeAt(state, position);
  const { doc, selection } = state;
  if (!fence || selection.main.from < fence.from || selection.main.to > fence.to) return undefined;
  const current = () =>
    view.dom.isConnected &&
    !view.compositionStarted &&
    view.state.doc === doc &&
    view.state.selection.eq(selection) &&
    view.state.facet(inlineClipboardMode);

  const indent = (scope: "selection" | "block") => {
    const run = prepareFencedCodeIndent(view, scope);
    return run
      ? async () =>
          current() && flushActiveTableEdit(view, false) && current() && (await run(current))
      : null;
  };
  return {
    async copy() {
      if (!current()) return false;
      await copyFencedCode(view, fence);
      return true;
    },
    indentSelection: indent("selection"),
    indentBlock: indent("block"),
  };
}

function prepareReferenceJump(
  view: EditorView,
  definition: { from: number; to: number },
  table?: { key: string; href: string; origin: NonNullable<TableReadingOrigin> },
): () => boolean {
  const { doc, selection, readOnly } = view.state;
  const expected = doc.sliceString(definition.from, definition.to);
  const sameBody = () => view.state.doc === doc && view.state.selection.eq(selection);
  return () => {
    if (
      !view.dom.isConnected ||
      view.compositionStarted ||
      view.state.readOnly !== readOnly ||
      (!table && !sameBody()) ||
      !flushActiveTableEdit(view, false)
    )
      return false;
    if (!table) {
      return sameBody() && jumpEditorToRange(view, definition.from, definition.to, !readOnly);
    }
    const point = table.origin();
    const current = referenceDefinitionByTableKey(view.state, table.key, table.href);
    if (!point || !current || view.state.sliceDoc(current.from, current.to) !== expected)
      return false;
    return jumpEditorToRange(
      view,
      current.from,
      current.to,
      !readOnly,
      captureEditorNavigationPosition(view, point),
    );
  };
}

function prepareCalloutRequest(view: EditorView): EditorCalloutRequest | undefined {
  const { doc, selection } = view.state;
  const current = () =>
    view.dom.isConnected &&
    !view.state.readOnly &&
    !view.compositionStarted &&
    view.state.facet(inlineClipboardMode) &&
    view.state.doc === doc &&
    view.state.selection.eq(selection);
  if (!current()) return undefined;
  const existing = prepareCalloutKind(view);
  if (!existing && !canInsertCallout(view)) return undefined;
  return {
    action: existing ? (existing.kind ? "change" : "convert") : "insert",
    kind: existing?.kind ?? null,
    current,
    apply: (kind) =>
      current() && (existing ? existing.apply(kind) : insertCalloutBlock(view, kind)),
  };
}

function editorContextAt(
  view: EditorView,
  target: EventTarget | null,
  notePath: string,
  point?: { x: number; y: number },
): EditorContextRequest | null {
  if (!(target instanceof Element) || !view.contentDOM.contains(target) || view.compositionStarted)
    return null;
  const cell = tableCellAt(target);
  const image = !cell ? imageResizeTarget(target) : undefined;
  const imageView = !cell ? imageViewTarget(target) : undefined;
  const imageMetadata = !cell ? imageMetadataTarget(target) : undefined;
  const imageElement = imageMetadata?.element ?? imageView?.element ?? image?.element;
  const editingLink = cell ? editingTableCellLink(view, target) : null;
  const cellLink = editingLink ?? (cell ? tableCellLink(target) : null);
  if (!cell && !imageElement && target.closest("button, a, [role='button'], textarea, input"))
    return null;
  const domPosition = point && !cell && !imageElement ? view.posAtCoords(point) : null;
  const position =
    imageView?.from ??
    domPosition ??
    (point && !cell && !imageElement ? view.posAtDOM(target) : view.state.selection.main.head);
  if (
    domPosition !== null &&
    !view.state.selection.ranges.some((range) => position >= range.from && position <= range.to)
  ) {
    view.dispatch({ selection: { anchor: position } });
  }
  const caret = point
    ? null
    : ((cell ?? imageElement)?.getBoundingClientRect() ?? view.coordsAtPos(position));
  const bounds = view.contentDOM.getBoundingClientRect();
  const link = cellLink
    ? { url: cellLink }
    : cell || image || footnoteMarkerAt(view.state, position)
      ? null
      : findLinkAt(view.state, position);
  const keyboardLink =
    !cell && link && "from" in link && bodyLinkForSelection(view.state, notePath);
  const tableLinkOrigin = cellLink ? prepareTableReadingPosition(view, target) : null;
  const cellReference = tableLinkOrigin && tableCellReferenceKey(view, target);
  const definition =
    cellReference && cellLink
      ? referenceDefinitionByTableKey(view.state, cellReference, cellLink)
      : link && "from" in link
        ? referenceDefinitionForLink(view.state, link)
        : null;
  return {
    x: point?.x ?? caret?.left ?? bounds.left,
    y: point?.y ?? caret?.bottom ?? bounds.top,
    cell,
    image,
    imageView,
    imageMetadata,
    selectStyleScope: cell || imageElement ? undefined : prepareStyleScope(view),
    deleteStyleScope: cell || imageElement ? undefined : prepareStyleScope(view, true),
    ...(cell || imageElement ? {} : captureInlineBodyActions(view)),
    codeActions: cell || imageElement ? undefined : captureCodeActions(view, position),
    callout: cell || imageElement ? undefined : prepareCalloutRequest(view),
    helpTopic: cellLink ? "links" : helpTopicAt(view.state, position, target),
    link,
    tableLinkOrigin,
    tablePreviewCaret: cellLink ? tableCellPreviewCaret(view, target) : undefined,
    jumpToLinkDefinition: definition
      ? prepareReferenceJump(
          view,
          definition,
          cellReference && cellLink && tableLinkOrigin
            ? { key: cellReference, href: cellLink, origin: tableLinkOrigin }
            : undefined,
        )
      : undefined,
    linkAtSelection: Boolean(
      editingLink || (keyboardLink && link && "from" in link && keyboardLink.from === link.from),
    ),
    headingLink: cell || image ? undefined : headingLinkAt(view.state, position),
  };
}

function listenForEditorMenu(
  view: EditorView,
  notePath: string,
  open: InlineInteractionCallbacks["onEditorContextMenu"],
) {
  if (!open) return () => {};
  function openFrom(target: EventTarget | null, point?: { x: number; y: number }) {
    const request = editorContextAt(view, target, notePath, point);
    if (!request) return false;
    open?.(request);
    return true;
  }

  const context = (event: MouseEvent) => {
    if (!event.defaultPrevented && openFrom(event.target, { x: event.clientX, y: event.clientY }))
      event.preventDefault();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    if (!openFrom(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Capture here so table widgets retain their native textarea selection.
  view.dom.addEventListener("contextmenu", context, true);
  view.dom.addEventListener("keydown", keydown, true);
  return () => {
    view.dom.removeEventListener("contextmenu", context, true);
    view.dom.removeEventListener("keydown", keydown, true);
  };
}

/**
 * CodeMirror 6 适配器边界。
 * 业务组件只依赖该接口，不直接管理 EditorState / EditorView / 扩展。
 */
export function createCodeMirrorAdapter({
  initialPosition,
  ...options
}: CreateEditorAdapterOptions): EditorAdapter {
  const renderCompartment = new Compartment();
  const autoPairCompartment = new Compartment();
  const chineseTypingCompartment = new Compartment();
  const formatShortcutCompartment = new Compartment();
  const displayCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  const writingViewCompartment = new Compartment();
  const outlineCompartment = new Compartment();
  const statisticsCompartment = new Compartment();
  const historyStateCompartment = new Compartment();
  const outlineTracking = options.onOutlinePosition
    ? outlinePositionTracking(options.onOutlinePosition)
    : [];
  const statisticsTracking = options.onStatistics
    ? writingStatisticsTracking(options.onStatistics)
    : [];
  const notePath = options.notePath ?? "";
  let mode = options.mode ?? "inline";
  let autoPair = options.autoPair ?? { brackets: false, markdown: false };
  let chineseTypingSettings = options.chineseTyping ?? { spacing: false, cornerQuotes: false };
  let displaySettings = options.displaySettings ?? {
    codeLineNumbers: false,
    codeWrapLongLines: true,
    headingNumbering: false,
  };
  let preserveRestoredTypewriterPosition = Boolean(
    initialPosition && options.writingView?.typewriter,
  );
  const readOnlyExtensions = (readOnly: boolean, reading = false): Extension => [
    readingNavigation.of(readOnly && reading),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    // Reading history can move focus while editing is temporarily locked.
    readOnly ? EditorView.contentAttributes.of({ tabindex: "-1" }) : [],
  ];

  const pickLocalImages = options.onPickLocalImages;
  const pickSnippet = options.onSnippetPicker;
  const pickCallout = options.onCalloutPicker;
  const snippetTarget = (current: EditorView) => prepareSnippetInsertion(current, () => mode);
  const insertionMenu = createSlashInsert([
    { label: "插入表格", keywords: ["table"], run: markdownEditorCommands.table },
    ...(pickLocalImages
      ? [
          {
            label: "插入本地图片",
            keywords: ["image", "picture"],
            run: () => {
              pickLocalImages();
              return true;
            },
          },
        ]
      : []),
    {
      label: "插入链接",
      keywords: ["link", "url"],
      run: (current) =>
        options.onLinkPicker ? openLinkPicker(current) : markdownEditorCommands.link(current),
    },
    ...builtinNoteSnippets.map(({ title, keywords, markdown }) => ({
      label: title,
      keywords,
      run(current: EditorView) {
        const request = snippetTarget(current);
        return (
          request?.apply(
            renderNoteSnippet(markdown, {
              title: snippetNoteTitle(notePath),
              now: new Date(),
              selection: request.selection,
            }),
          ) ?? false
        );
      },
    })),
    ...(pickSnippet
      ? [
          {
            label: "插入片段…",
            keywords: ["snippet"],
            run(current: EditorView) {
              const request = snippetTarget(current);
              if (!request) return false;
              pickSnippet(request);
              return true;
            },
          },
        ]
      : []),
    ...editorSlashCommands.map((command) =>
      pickCallout && command.run === insertCalloutBlock
        ? {
            ...command,
            run(current: EditorView) {
              const request = prepareCalloutRequest(current);
              if (!request) return false;
              pickCallout(request);
              return true;
            },
          }
        : command,
    ),
  ]);

  const inlineExtensions = (nextMode: EditorRenderMode): Extension =>
    nextMode === "inline"
      ? [
          createInlineRenderExtension({
            notePath,
            workspaceId: options.workspaceId ?? null,
            externalDocumentId: options.externalDocumentId,
          }),
          inlineClipboard,
          inlineClipboardMode.of(true),
          keepFencedCodeContainerOnPaste,
          EditorView.clipboardOutputFilter.of(
            (text, state) => selectedFencedCodeText(state) ?? text,
          ),
          inlineTableSearchReplacement.of(true),
          insertionMenu,
          placeholder("开始记录，或输入 / 插入内容…"),
          Prec.highest(keymap.of(inlineParagraphKeys)),
          inlineBlockKeys,
          markdownBlockDrag,
        ]
      : [placeholder("开始记录…"), Prec.highest(keymap.of([sourceListParagraphBreak]))];

  const pairExtensions = () =>
    editorAutoPair({
      brackets: autoPair.brackets,
      markdown: mode === "inline" && autoPair.markdown,
    });

  const chineseTypingExtensions = () =>
    mode === "inline" ? chineseTyping(chineseTypingSettings) : [];

  const displayExtensions = (): Extension => {
    if (mode !== "inline") return [];
    const classes = [
      ...(displaySettings.codeLineNumbers ? ["qn-code-line-numbers"] : []),
      ...(!displaySettings.codeWrapLongLines ? ["qn-code-no-wrap"] : []),
    ];
    return [
      headingNumberingEnabled.of(displaySettings.headingNumbering),
      classes.length ? EditorView.editorAttributes.of({ class: classes.join(" ") }) : [],
    ];
  };

  const initialHistory = initialPosition?.history;
  let state = EditorState.create({
    doc: options.initial ?? "",
    selection: initialPosition?.selection,
    extensions: [
      preserveLineEndings(options.initial ?? "", initialPosition?.lineEndings),
      tableFocusHistory,
      snippetFieldKeys,
      ...createEditorExtensions({
        readOnly: false,
        historyDepth: options.historyDepth,
        onChange: options.onChange,
        onLinkShortcut: (current) =>
          mode === "inline" && options.onLinkPicker
            ? openLinkPicker(current)
            : markdownEditorCommands.link(current),
      }),
      historyStateCompartment.of(
        initialHistory === undefined ? [] : historyField.init(() => initialHistory),
      ),
      readOnlyCompartment.of(readOnlyExtensions(options.readOnly ?? false, options.reading)),
      interactionHandlers(options),
      options.onParagraphStyle
        ? EditorView.updateListener.of((update) => {
            if (
              update.selectionSet ||
              update.docChanged ||
              syntaxTree(update.startState) !== syntaxTree(update.state)
            )
              reportParagraphStyle(update.view);
          })
        : [],
      options.onAnchorNavigated ? editorNavigationObserver.of(options.onAnchorNavigated) : [],
      renderCompartment.of(inlineExtensions(mode)),
      options.workspaceId && !options.externalDocumentId
        ? clipboardDocument.of({ workspaceId: options.workspaceId, notePath })
        : [],
      autoPairCompartment.of(pairExtensions()),
      chineseTypingCompartment.of(chineseTypingExtensions()),
      formatShortcutCompartment.of(editorFormatShortcutOverrides.of(options.formatShortcuts ?? {})),
      displayCompartment.of(displayExtensions()),
      writingViewCompartment.of(
        writingViewExtensions(options.writingView, preserveRestoredTypewriterPosition),
      ),
      outlineCompartment.of(options.trackOutline ? outlineTracking : []),
      statisticsCompartment.of(options.trackStatistics ? statisticsTracking : []),
    ],
  });
  if (initialHistory !== undefined) {
    // Release the seed and prevent new typing from joining an edit made before switching.
    state = state.update({
      effects: historyStateCompartment.reconfigure([]),
      annotations: isolateHistory.of("full"),
    }).state;
  }
  let lastStyle: ParagraphStyle | undefined;
  function reportParagraphStyle(current: EditorView) {
    if (!options.onParagraphStyle) return;
    const cell = tableCellAt(current.root.activeElement);
    const style =
      cell && current.contentDOM.contains(cell)
        ? { id: "protected", label: "表格" }
        : currentParagraphStyle(current.state);
    if (style.id !== lastStyle?.id || style.label !== lastStyle.label) {
      lastStyle = style;
      options.onParagraphStyle(style);
    }
  }
  const view = new EditorView({
    state,
    parent: options.parent,
    scrollTo: initialPosition?.scroll,
  });
  if (mode === "inline" && initialPosition?.table) {
    restoreTableTabPosition(view, initialPosition.table);
  }
  const handleBodyFocus = (event: Event) => {
    if (event.target === view.contentDOM) clearTableTabCell(view);
    reportParagraphStyle(view);
  };
  reportParagraphStyle(view);
  view.contentDOM.addEventListener("focusin", handleBodyFocus);
  view.contentDOM.addEventListener("click", handleBodyFocus);
  type ToolbarCommand = "link" | "table";
  let toolbarOrigin: ((command: ToolbarCommand) => boolean) | null = null;
  let toolbarReadingOrigin: TableReadingOrigin = null;

  function openLinkPicker(current: EditorView): boolean {
    if (current.state.readOnly || current.compositionStarted || !flushActiveTableEdit(current))
      return false;
    const request = prepareEditorLink(current, notePath, () => mode === "inline");
    if (request && options.onLinkPicker) {
      options.onLinkPicker(request);
      return true;
    }
    options.onLinkError?.("请在正文单行内放置光标或选中文字，再插入链接");
    return false;
  }

  function openTableLinkPicker(cell: HTMLTextAreaElement): boolean {
    if (
      mode !== "inline" ||
      !options.onLinkPicker ||
      view.state.readOnly ||
      view.compositionStarted ||
      !view.contentDOM.contains(cell) ||
      cell.readOnly
    )
      return false;
    const request = prepareTableCellLink(cell);
    if (!request) {
      options.onLinkError?.("请完成当前输入，再在一个单元格内插入或编辑链接");
      return false;
    }
    options.onLinkPicker(request);
    return true;
  }

  function runBodyToolbarCommand(command: ToolbarCommand): boolean {
    view.focus();
    if (command === "table") return markdownEditorCommands.table(view);
    if (mode === "inline" && options.onLinkPicker) openLinkPicker(view);
    else markdownEditorCommands.link(view);
    return true;
  }

  function rememberToolbarOrigin(previous: EventTarget | null) {
    toolbarOrigin = null;
    toolbarReadingOrigin =
      mode === "inline" ? prepareBlurredTableReadingPosition(view, previous) : null;
    if (view.state.readOnly || view.compositionStarted) return;
    const isBody = previous === view.contentDOM;
    const cell = mode === "inline" ? tableCellAt(previous) : null;
    const link = cell && options.onLinkPicker ? prepareBlurredTableCellLink(view, cell) : null;
    const resize = cell ? prepareTableCellResize(view, cell, true) : null;
    if (!isBody && !link && !resize) return;
    const { doc, selection } = view.state;
    toolbarOrigin = (command) => {
      if (view.state.doc !== doc || !view.state.selection.eq(selection)) return false;
      if (isBody) return runBodyToolbarCommand(command);
      if (command === "table") return resize?.() ?? false;
      if (!link) return false;
      options.onLinkPicker?.(link);
      return true;
    };
  }

  function runToolbarCommand(command: ToolbarCommand): boolean {
    if (!view.dom.isConnected || view.state.readOnly || view.compositionStarted) return false;
    const active = view.root.activeElement;
    if (active === view.contentDOM) return runBodyToolbarCommand(command);
    const cell = tableCellAt(active);
    if (cell && view.contentDOM.contains(cell)) {
      if (command === "table") return prepareTableCellResize(view, cell)?.() ?? false;
      openTableLinkPicker(cell);
      return true;
    }
    return toolbarOrigin?.(command) ?? false;
  }

  function finishNavigationInput(): boolean {
    return view.dom.isConnected && !view.compositionStarted && flushActiveTableEdit(view, false);
  }

  let linePreview: {
    doc: EditorState["doc"];
    scroll: EditorNavigationPosition["scroll"];
    table?: TableTabPosition;
  } | null = null;
  const scrollWithoutPreview = () =>
    linePreview?.doc === view.state.doc ? linePreview.scroll : view.scrollSnapshot();
  const tableWithoutPreview = () =>
    linePreview?.doc === view.state.doc
      ? linePreview.table
      : mode === "inline"
        ? captureTableTabPosition(view)
        : undefined;

  function prepareCommandContext(fromToolbar = false): EditorCommandContext | null {
    const active = view.root.activeElement;
    const inEditor = active !== null && view.contentDOM.contains(active);
    if (!fromToolbar && !inEditor) return null;
    const locate = (start: number, row: number, col: number) =>
      view.contentDOM.querySelector<HTMLTextAreaElement>(
        `.cm-table-widget[data-table-start="${start}"] .cm-table-cell[data-row="${row}"][data-col="${col}"]`,
      );
    const previous = !inEditor ? toolbarReadingOrigin?.() : null;
    const target = inEditor
      ? active
      : previous
        ? locate(previous.tableStart, previous.row, previous.col)
        : view.contentDOM;
    const request = editorContextAt(view, target, notePath);
    if (!request) return null;
    const cell = request.cell;
    const origin = cell ? prepareTableReadingPosition(view, cell, Boolean(previous)) : null;
    const tableActions = cell ? tableContextActions(cell) : undefined;
    // Carry a row or multi-cell selection through a draft redraw. The palette owns focus.
    if (!view.dom.isConnected || view.compositionStarted || !flushActiveTableEdit(view))
      return null;
    const point = previous ?? origin?.();
    if (cell && point?.focus.kind !== "cell") return null;
    const { doc, selection, readOnly } = view.state;
    const renderMode = mode;
    const expected =
      point && parseTableAt(view.state, point.tableStart)?.rows[point.row]?.[point.col];
    const current = () =>
      view.dom.isConnected &&
      doc === view.state.doc &&
      view.state.selection.eq(selection) &&
      readOnly === view.state.readOnly &&
      mode === renderMode &&
      !view.compositionStarted;
    const navigationOrigin = captureEditorNavigationPosition(view, point, scrollWithoutPreview());
    const preview = { doc, scroll: navigationOrigin.scroll, table: tableWithoutPreview() };
    let previewed = false;
    const clearPreview = () => {
      if (!previewed) return;
      previewed = false;
      view.dispatch({ effects: navigationOrigin.scroll });
      // Persist the original scroll if a tab is saved or unmounted before the effect is painted.
      view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (linePreview === preview && !previewed) linePreview = null;
      });
    };
    return {
      request,
      tableActions,
      current,
      lineCount: doc.lines,
      previewLine(target) {
        if (!current()) return;
        const position = target && editorPositionAtLine(doc, target);
        if (position === null) {
          clearPreview();
          return;
        }
        previewed = true;
        linePreview = preview;
        view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
      },
      cancelPreview() {
        if (current()) clearPreview();
        else if (linePreview === preview) linePreview = null;
      },
      jumpToLine(target) {
        if (!current()) return false;
        const position = editorPositionAtLine(doc, target);
        if (position === null || !jumpEditorToPosition(view, position, !readOnly, navigationOrigin))
          return false;
        previewed = false;
        if (linePreview === preview) linePreview = null;
        if (mode === "inline") focusTableSourcePosition(view, position);
        return true;
      },
      restoreFocus(allowDeferred = false) {
        if (!current()) return null;
        clearPreview();
        if (!point || point.focus.kind !== "cell") {
          view.focus();
          return { cell: null };
        }
        const target = locate(point.tableStart, point.row, point.col);
        if (!target || target.value !== (expected ?? "")) {
          if (allowDeferred) {
            view.focus();
            restoreTableReadingPosition(view, point);
          }
          return null;
        }
        target.focus({ preventScroll: true });
        target.setSelectionRange(point.focus.from, point.focus.to, point.focus.direction);
        restoreTableGridSelection(target, point);
        return { cell: target };
      },
    };
  }

  function captureReadingNavigation(tableOrigin: TableReadingOrigin) {
    return finishNavigationInput()
      ? captureEditorNavigationPosition(view, tableOrigin?.(), scrollWithoutPreview())
      : null;
  }

  function restoreReadingPosition(position: EditorNavigationPosition): boolean {
    if (!finishNavigationInput()) return false;
    const intact = restoreEditorNavigationPosition(view, position);
    if (intact && mode === "inline" && position.tableCell) {
      restoreTableReadingPosition(view, position.tableCell);
    }
    return true;
  }

  function headingJumpPosition(position: number) {
    return mode === "inline"
      ? (inlineHeadingTextStart(view.state, position, true) ?? position)
      : position;
  }

  function prepareHeadingNavigation(deferReadingPosition = false): EditorHeadingNavigation | null {
    const active = view.root.activeElement;
    const wasEditing = active !== null && view.contentDOM.contains(active);
    const table = prepareTableReadingPosition(view, active) ?? toolbarReadingOrigin;
    const source = deferReadingPosition ? null : captureReadingNavigation(table);
    if (deferReadingPosition ? !finishNavigationInput() : !source) return null;
    const { doc, selection } = view.state;
    const renderMode = mode;
    const current = () =>
      view.dom.isConnected &&
      doc === view.state.doc &&
      view.state.selection.eq(selection) &&
      mode === renderMode &&
      !view.compositionStarted;
    return {
      markdown: doc.toString(),
      lineCount: doc.lines,
      jumpLine: (target) => {
        const pos = editorPositionAtLine(doc, target);
        return (
          pos !== null && current() && jumpEditorToPosition(view, pos, true, source ?? undefined)
        );
      },
      // Hidden compact panes report zero scroll. Take the reading position once revealed.
      jump: (position) =>
        current() &&
        jumpEditorToPosition(view, headingJumpPosition(position), true, source ?? undefined),
      restoreFocus: () => wasEditing && !!source && current() && restoreReadingPosition(source),
    };
  }

  function moveOutlineSection(
    request: OutlineSectionMove,
    expectedMarkdown: string,
  ): EditorOutlineMoveResult {
    if (view.state.readOnly || !finishNavigationInput()) return { status: "stale" };
    const { doc, selection, readOnly } = view.state;
    if (readOnly || !doc.eq(view.state.toText(expectedMarkdown))) return { status: "stale" };

    const plan = planOutlineSectionMove(doc.toString(), request);
    if (plan.status !== "ok") return plan;

    const length = doc.length - (plan.to - plan.from) + plan.insert.length;
    view.dispatch({
      changes: { from: plan.from, to: plan.to, insert: plan.insert },
      selection: EditorSelection.create(
        selection.ranges.map((range) => {
          if (range.from <= plan.from && range.to >= plan.to) return range;
          const from = plan.mapPosition(range.from);
          // A nonempty selection's end follows its last selected character.
          const to = range.empty ? from : Math.min(length, plan.mapPosition(range.to - 1) + 1);
          if (range.undirectional) {
            return EditorSelection.undirectionalRange(Math.min(from, to), Math.max(from, to));
          }
          const forward = range.anchor <= range.head;
          return EditorSelection.range(
            forward ? from : to,
            forward ? to : from,
            range.goalColumn,
            range.bidiLevel ?? undefined,
            range.assoc,
          );
        }),
        selection.mainIndex,
      ),
      annotations: isolateHistory.of("full"),
      userEvent: "move.section",
    });
    return { status: "ok", movedPosition: plan.movedPosition };
  }

  function prepareHelp(topic?: EditorHelpTopic): EditorHelpContext | null {
    if (!view.dom.isConnected || view.compositionStarted) return null;
    const previous = view.root.activeElement;
    const inEditor = previous !== null && view.contentDOM.contains(previous);
    const cell = inEditor ? tableCellAt(previous) : null;
    const tableStart = cell?.closest<HTMLElement>(".cm-table-widget")?.dataset.tableStart;
    const savedCell =
      cell && tableStart !== undefined
        ? {
            selector: `.cm-table-widget[data-table-start="${tableStart}"] .cm-table-cell[data-row="${cell.dataset.row}"][data-col="${cell.dataset.col}"]`,
            from: cell.selectionStart,
            to: cell.selectionEnd,
            direction: cell.selectionDirection,
          }
        : null;
    const initialTopic =
      topic ??
      (cell && editingTableCellLink(view, previous)
        ? "links"
        : helpTopicAt(view.state, view.state.selection.main.head, inEditor ? previous : null));
    // The dialog owns focus while open. Do not schedule a focus move for a rebuilt table widget.
    if (!flushActiveTableEdit(view, false)) return null;
    const doc = view.state.doc;
    const renderMode = mode;
    const body = view.dom.ownerDocument.body;
    function restoreFocus(checkAfterRender = false): boolean {
      if (
        !view.dom.isConnected ||
        view.state.doc !== doc ||
        mode !== renderMode ||
        view.compositionStarted
      )
        return false;
      const target = savedCell
        ? view.contentDOM.querySelector<HTMLTextAreaElement>(savedCell.selector)
        : previous instanceof HTMLElement && previous !== body
          ? previous
          : view.contentDOM;
      const active = view.root.activeElement;
      if (active && active !== target && active !== body) return false;
      if (savedCell && checkAfterRender) {
        // A queued table render can detach the textarea even after focus succeeds.
        requestAnimationFrame(() => {
          if (view.root.activeElement === body) restoreFocus();
        });
      }
      if (!target?.isConnected) return false;
      target.focus({ preventScroll: true });
      if (savedCell && target instanceof HTMLTextAreaElement) {
        target.setSelectionRange(savedCell.from, savedCell.to, savedCell.direction);
      }
      return view.root.activeElement === target;
    }
    return { topic: initialTopic, restoreFocus: () => restoreFocus(true) };
  }

  function jumpToAnchor(
    fragment: string,
    notify = false,
    tableOrigin?: TableReadingOrigin,
  ): boolean {
    if (!finishNavigationInput()) {
      options.onLinkError?.("请完成当前输入后再跳转");
      return false;
    }
    const name = fragment === "" ? "" : decodeDocumentFragment(fragment);
    if (name === null) {
      options.onLinkError?.("链接中的锚点编码无效");
      return false;
    }
    const position = name === "" ? 0 : documentAnchorPosition(view.state.doc.toString(), name);
    if (position === null) {
      options.onLinkError?.(`未找到标题或锚点：${name}`);
      return false;
    }
    const origin = notify ? captureEditorNavigationPosition(view, tableOrigin?.()) : undefined;
    return jumpEditorToPosition(
      view,
      name ? headingJumpPosition(position) : position,
      notify,
      origin,
    );
  }

  function activateLink(raw: string, tableOrigin: TableReadingOrigin = null): void {
    const url = raw.trim();
    if (url.startsWith("#")) {
      jumpToAnchor(url.slice(1), true, tableOrigin);
      return;
    }
    if (
      options.onAnchorNavigated &&
      notePath &&
      (resolveWorkspaceDocumentLink(notePath, url) ||
        isOutboundWorkspaceMarkdownLink(notePath, url) ||
        isExternalMarkdownLink(notePath, url))
    ) {
      const origin = captureReadingNavigation(tableOrigin);
      if (origin) options.onOpenLink?.(url, origin);
      else options.onLinkError?.("请完成当前输入后再跳转");
      return;
    }
    if (isExternalLocalLink(notePath, url) && !finishNavigationInput()) {
      options.onLinkError?.("请完成当前输入后再跳转");
      return;
    }
    options.onOpenLink?.(url);
  }

  function prepareLinkPreview(target: HTMLElement): EditorLinkPreviewRequest | null {
    const anchor = target.closest<HTMLElement>(
      ".cm-md-link:not(.cm-md-link-danger)[data-href], .cm-table-cell-preview a[data-href]",
    );
    const href = anchor?.dataset.href;
    if (
      !anchor ||
      !href ||
      (!href.startsWith("#") && !options.onOpenLink) ||
      !isNavigableEditorLink(notePath, href)
    )
      return null;
    const { doc } = view.state;
    const current = () =>
      mode === "inline" &&
      !view.state.readOnly &&
      !view.compositionStarted &&
      view.state.doc === doc &&
      anchor.isConnected &&
      view.contentDOM.contains(anchor) &&
      anchor.dataset.href === href;
    if (!current()) return null;
    return {
      href,
      current,
      open() {
        if (current()) activateLink(href, prepareTableReadingPosition(view, anchor));
      },
    };
  }
  const stopMenuListener = listenForEditorMenu(view, notePath, options.onEditorContextMenu);
  const handleBodyLinkShortcut = (event: KeyboardEvent) => {
    if (
      event.key !== "Enter" ||
      !event.altKey ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      view.compositionStarted ||
      view.root.activeElement !== view.contentDOM ||
      event.target !== view.contentDOM
    )
      return;
    const link = bodyLinkForSelection(view.state, notePath);
    if (!link || (!link.url.startsWith("#") && !options.onOpenLink)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) activateLink(link.url);
  };
  view.contentDOM.addEventListener("keydown", handleBodyLinkShortcut, true);
  function restoreImageDialogFocus(
    target: ImageViewTarget,
    doc: EditorState["doc"],
    selection: EditorSelection,
    previous: Element | null,
    dialog: Element | null | undefined,
  ): boolean {
    const active = view.root.activeElement;
    const currentSelection = view.state.selection;
    // Moving focus from a widget button into a modal can collapse the
    // browser selection at that widget's offset.
    const collapsedAtImage =
      previous instanceof Element &&
      target.element.contains(previous) &&
      currentSelection.ranges.length === 1 &&
      currentSelection.main.empty &&
      currentSelection.main.head === target.from;
    if (
      !view.dom.isConnected ||
      view.state.doc !== doc ||
      (!currentSelection.eq(selection) && !collapsedAtImage) ||
      view.compositionStarted ||
      mode !== "inline" ||
      (active &&
        active !== view.dom.ownerDocument.body &&
        active !== previous &&
        !dialog?.contains(active))
    )
      return false;
    // A non-editable widget may steal the DOM selection again on focus.
    // When restoring selected text, focus the document before restoring its range.
    if (view.state.readOnly && !selection.main.empty) {
      view.focus();
      view.dispatch({ selection });
      return true;
    }
    if (!currentSelection.eq(selection)) view.dispatch({ selection });
    if (previous instanceof HTMLElement && view.contentDOM.contains(previous)) {
      previous.focus({ preventScroll: true });
    } else {
      view.focus();
    }
    return true;
  }

  function openImageViewer(target: ImageViewTarget): boolean {
    if (mode !== "inline" || !options.onImageView || !view.contentDOM.contains(target.element))
      return false;
    const { doc, selection } = view.state;
    const previous = view.root.activeElement;
    if (
      !finishNavigationInput() ||
      view.state.doc !== doc ||
      !view.contentDOM.contains(target.element)
    )
      return false;

    const items = noteImageViewerItems(
      view.state,
      notePath,
      options.workspaceId ?? null,
      options.externalDocumentId ?? null,
    );
    const initialIndex = items.findIndex(
      ({ from, url }) => from === target.from && url === target.url,
    );
    if (initialIndex < 0) return false;
    options.onImageView({
      items,
      initialIndex,
      restoreFocus: (dialog) => restoreImageDialogFocus(target, doc, selection, previous, dialog),
    });
    return true;
  }

  function editImageMetadata(target: ImageViewTarget): boolean {
    const { workspaceId } = options;
    if (
      mode !== "inline" ||
      view.state.readOnly ||
      !workspaceId ||
      options.externalDocumentId != null ||
      !options.onImageMetadata ||
      !view.contentDOM.contains(target.element)
    )
      return false;
    const { doc, selection } = view.state;
    const previous = view.root.activeElement;
    const { from, to, url } = target;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      from >= to ||
      to > doc.length ||
      !finishNavigationInput() ||
      view.state.doc !== doc ||
      !view.contentDOM.contains(target.element)
    )
      return false;

    const source = doc.sliceString(from, to);
    const image = parseNoteImageTag(source) ?? resolveEditorMarkdownImage(view.state, source);
    if (!image || noteImageViewItem(image, from, notePath, workspaceId)?.url !== url) return false;

    let focusDocument = doc;
    let focusSelection = selection;
    const current = () =>
      view.dom.isConnected &&
      view.state.doc === doc &&
      !view.state.readOnly &&
      !view.compositionStarted &&
      mode === "inline";
    options.onImageMetadata({
      fields: imageMetadataFields(image),
      async apply(fields, signal) {
        if (signal.aborted || !current()) return "stale";
        const plan = planImageMetadataEdit(view.state, from, to, notePath, fields);
        if (plan.status !== "ok") return plan.status;
        if (plan.checkPath) {
          const loaded = await verifyLocalImage(
            buildAssetUrl(notePath, plan.src, workspaceId),
            signal,
          );
          if (signal.aborted || !current()) return "stale";
          if (!loaded) return "missing-image";
        }
        if (plan.insert !== source) {
          const changes = view.state.changes({ from, to, insert: plan.insert });
          focusSelection = selection.map(changes);
          view.dispatch({
            changes,
            selection: focusSelection,
            annotations: isolateHistory.of("full"),
            userEvent: "input.imageMetadata",
          });
          focusDocument = view.state.doc;
        }
        return "ok";
      },
      restoreFocus: (dialog) =>
        restoreImageDialogFocus(target, focusDocument, focusSelection, previous, dialog),
    });
    return true;
  }

  function resizeImage({ element, from, to, width, height }: ImageResizeTarget): boolean {
    if (
      mode !== "inline" ||
      view.state.readOnly ||
      view.compositionStarted ||
      !view.contentDOM.contains(element)
    )
      return false;
    const doc = view.state.doc;
    if (!flushActiveTableEdit() || view.state.doc !== doc) return false;
    const source = doc.sliceString(from, to);
    const tagged = parseNoteImageTag(source);
    const image = tagged ?? resolveEditorMarkdownImage(view.state, source);
    if (!image || !options.onImageResize) return false;
    const firstLine = doc.lineAt(from);
    const lastLine = doc.lineAt(to);
    const containerPrefix = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]+))*[ \t]*$/;
    // A lone HTML tag can absorb the following lines as a raw CommonMark block.
    const keepInline =
      Boolean(tagged?.inlineBoundary) ||
      (containerPrefix.test(doc.sliceString(firstLine.from, from)) &&
        !doc.sliceString(to, lastLine.to).trim() &&
        lastLine.number < doc.lines &&
        Boolean(doc.line(lastLine.number + 1).text.trim()));

    options.onImageResize({
      width: image.width,
      naturalWidth: width,
      naturalHeight: height,
      apply(nextWidth) {
        if (
          !view.dom.isConnected ||
          view.state.doc !== doc ||
          view.state.readOnly ||
          mode !== "inline" ||
          view.compositionStarted ||
          (nextWidth !== null &&
            (!Number.isInteger(nextWidth) || nextWidth < 1 || nextWidth > NOTE_IMAGE_MAX_WIDTH))
        )
          return false;
        if (nextWidth !== image.width) {
          view.dispatch({
            changes: { from, to, insert: formatNoteImage(image, nextWidth, keepInline) },
            annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.imageResize")],
          });
        }
        return true;
      },
    });
    return true;
  }

  const handleImageResize = (event: Event) => {
    const target = event.target instanceof Element ? imageResizeTarget(event.target) : undefined;
    if (target) resizeImage(target);
  };
  view.dom.addEventListener(imageResizeEvent, handleImageResize);
  const handleImageView = (event: Event) => {
    const target = event.target instanceof Element ? imageViewTarget(event.target) : undefined;
    if (target) openImageViewer(target);
  };
  view.dom.addEventListener(imageViewEvent, handleImageView);
  const handleImageMetadata = (event: Event) => {
    const target = event.target instanceof Element ? imageMetadataTarget(event.target) : undefined;
    if (target) editImageMetadata(target);
  };
  view.dom.addEventListener(imageMetadataEvent, handleImageMetadata);
  const handleTableLink = (event: Event) => {
    if (
      event instanceof CustomEvent &&
      typeof event.detail === "string" &&
      event.target instanceof Element &&
      view.contentDOM.contains(event.target)
    ) {
      activateLink(event.detail, prepareTableReadingPosition(view, event.target));
    }
  };
  view.dom.addEventListener(tableLinkActivateEvent, handleTableLink);
  const handleTableLinkPick = (event: Event) => {
    if (mode !== "inline" || !options.onLinkPicker) return;
    const cell = tableCellAt(event.target);
    if (!cell || !view.contentDOM.contains(cell)) return;
    event.preventDefault();
    openTableLinkPicker(cell);
  };
  view.dom.addEventListener(tableLinkPickEvent, handleTableLinkPick);

  // 捕获阶段处理 Ctrl+点击，避免 CodeMirror 的多光标快捷键抢先处理事件。
  const handleMouseDown = (event: MouseEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Node) || !view.dom.contains(target)) return;

    // 优先从 link mark 的 data-href 读取；posAtCoords 在滚动边缘可能返回 null。
    if (target instanceof Element) {
      if (target.closest(".cm-image-view, .cm-image-details")) return;
      const anchor = target.closest<HTMLElement>("[data-href]");
      const href = anchor?.dataset.href;
      if (href) {
        event.preventDefault();
        event.stopPropagation();
        activateLink(href, prepareTableReadingPosition(view, anchor));
        return;
      }
    }
    if (tableCellAt(target)) return;

    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (position === null) return;
    if (jumpFootnoteAt(view, position)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const link = findLinkAt(view.state, position);
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    activateLink(link.url);
  };
  // 在 document 捕获阶段拦截，避免 CodeMirror 的多光标 mousedown 处理抢先执行。
  document.addEventListener("mousedown", handleMouseDown, true);

  return {
    getValue: () => view.state.doc.toString(),
    getSourceValue: () => sourceMarkdown(view.state),
    captureMarkdown: () => (view.compositionStarted ? null : view.state.doc.toString()),
    capturePosition: () => ({
      top: view.lineBlockAtHeight(view.scrollDOM.scrollTop).from,
      selection: view.state.selection,
      scroll: scrollWithoutPreview(),
      history: view.state.field(historyField),
      lineEndings: captureLineEndings(view.state),
      table: tableWithoutPreview(),
    }),
    captureNavigationPosition: () =>
      captureReadingNavigation(
        prepareTableReadingPosition(view, view.root.activeElement) ?? toolbarReadingOrigin,
      ),
    restoreNavigationPosition: restoreReadingPosition,
    setValue: (value: string) => {
      if (sourceMarkdown(view.state) === value) return;
      const incoming = view.state.toText(value);
      const changes = view.state.doc.eq(incoming)
        ? undefined
        : view.state.changes({ from: 0, to: view.state.doc.length, insert: incoming });
      // In CM6, mapping both ends inside a full replacement can produce from > to.
      // Keep the same selected text when it survives; otherwise leave a valid caret.
      const selected = view.state.selection;
      const selection =
        changes &&
        EditorSelection.create(
          selected.ranges.map((old) => {
            if (
              !old.empty &&
              old.to <= incoming.length &&
              view.state.sliceDoc(old.from, old.to) === incoming.sliceString(old.from, old.to)
            )
              return old;
            const mapped = old.map(changes);
            return mapped.from <= mapped.to
              ? mapped
              : EditorSelection.cursor(Math.min(old.head, incoming.length));
          }),
          selected.mainIndex,
        );
      view.dispatch({
        changes,
        selection,
        // A replaced document is the new authority. Undo must not recreate the obsolete buffer.
        effects: [
          replaceLineEndings(value),
          historyStateCompartment.reconfigure(historyField.init(() => emptyEditorHistory)),
        ],
        annotations: [Transaction.addToHistory.of(false), modelReplacement.of(true)],
      });
    },
    focus: () => view.focus(),
    prepareHelp,
    prepareCommandContext,
    prepareHeadingNavigation,
    moveOutlineSection,
    undo: () => {
      undo(view);
    },
    redo: () => {
      redo(view);
    },
    destroy: () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      view.dom.removeEventListener(tableLinkActivateEvent, handleTableLink);
      view.dom.removeEventListener(tableLinkPickEvent, handleTableLinkPick);
      view.dom.removeEventListener(imageResizeEvent, handleImageResize);
      view.dom.removeEventListener(imageViewEvent, handleImageView);
      view.dom.removeEventListener(imageMetadataEvent, handleImageMetadata);
      view.contentDOM.removeEventListener("focusin", handleBodyFocus);
      view.contentDOM.removeEventListener("click", handleBodyFocus);
      view.contentDOM.removeEventListener("keydown", handleBodyLinkShortcut, true);
      stopMenuListener();
      releaseTableEdits(view);
      view.destroy();
    },
    resizeImage,
    openImageViewer,
    editImageMetadata,
    setRenderMode: (nextMode: EditorRenderMode) => {
      if (mode === nextMode || view.compositionStarted || !flushActiveTableEdit(view, false))
        return;
      const active = view.root.activeElement;
      const editing = view.contentDOM.contains(active);
      const table = nextMode === "source" ? captureTableTabPosition(view)?.cell : null;
      const selection = table ? tableReadingSourceSelection(view, table) : null;
      endSnippetFields(view);
      toolbarOrigin = null;
      toolbarReadingOrigin = null;
      clearTableTabCell(view);
      mode = nextMode;
      view.dispatch({
        ...(selection ? { selection } : {}),
        effects: [
          renderCompartment.reconfigure(inlineExtensions(mode)),
          autoPairCompartment.reconfigure(pairExtensions()),
          chineseTypingCompartment.reconfigure(chineseTypingExtensions()),
          displayCompartment.reconfigure(displayExtensions()),
          selection ? EditorView.scrollIntoView(selection.head) : view.scrollSnapshot(),
        ],
      });
      if (mode === "source") {
        // A parent flush may have replaced the active textarea before this watcher ran.
        if (selection && (editing || active === view.dom.ownerDocument.body)) view.focus();
      } else if (editing && view.state.selection.ranges.length === 1) {
        const { from, to, anchor, head } = view.state.selection.main;
        focusTableSourcePosition(view, from, to, anchor > head ? "backward" : "forward");
      }
    },
    setAutoPair: (settings) => {
      autoPair = settings;
      view.dispatch({ effects: autoPairCompartment.reconfigure(pairExtensions()) });
    },
    setChineseTyping: (settings) => {
      if (
        settings.spacing === chineseTypingSettings.spacing &&
        settings.cornerQuotes === chineseTypingSettings.cornerQuotes
      )
        return;
      chineseTypingSettings = settings;
      if (mode === "inline") {
        view.dispatch({ effects: chineseTypingCompartment.reconfigure(chineseTypingExtensions()) });
      }
    },
    setFormatShortcuts: (settings) => {
      view.dispatch({
        effects: formatShortcutCompartment.reconfigure(editorFormatShortcutOverrides.of(settings)),
      });
    },
    setDisplaySettings: (settings) => {
      if (
        displaySettings.codeLineNumbers === settings.codeLineNumbers &&
        displaySettings.codeWrapLongLines === settings.codeWrapLongLines &&
        displaySettings.headingNumbering === settings.headingNumbering
      )
        return;
      displaySettings = settings;
      if (mode !== "inline") return;
      view.dispatch({
        effects: [displayCompartment.reconfigure(displayExtensions()), view.scrollSnapshot()],
      });
    },
    setWritingView: (modes) => {
      // Keep the same plugin while only focus mode toggles. A new F9 activation centers normally.
      if (!modes?.typewriter) preserveRestoredTypewriterPosition = false;
      view.dispatch({
        effects: writingViewCompartment.reconfigure(
          writingViewExtensions(modes, preserveRestoredTypewriterPosition),
        ),
      });
    },
    setOutlineTracking: (enabled) => {
      view.dispatch({ effects: outlineCompartment.reconfigure(enabled ? outlineTracking : []) });
    },
    setStatisticsTracking: (enabled) => {
      view.dispatch({
        effects: statisticsCompartment.reconfigure(enabled ? statisticsTracking : []),
      });
    },
    setReadOnly: (readOnly: boolean, reading = false) => {
      if (readOnly) {
        toolbarOrigin = null;
        endSnippetFields(view);
      }
      view.dispatch({
        effects: [
          readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly, reading)),
          view.scrollSnapshot(),
        ],
      });
    },
    insertText: (text: string) => {
      if (view.state.readOnly) return;
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },
    prepareInsertion: (point) => {
      const canEdit = () =>
        view.dom.isConnected && !view.state.readOnly && !view.compositionStarted;
      if (!canEdit() || view.root.activeElement?.closest(".cm-table-cell")) return null;
      const { doc, selection } = view.state;
      let range = selection.main;
      if (point) {
        const target = view.dom.ownerDocument.elementFromPoint(point.x, point.y);
        if (!target || !view.contentDOM.contains(target) || target.closest(".cm-table-widget")) {
          return null;
        }
        const position = view.posAtCoords(point);
        if (position === null) return null;
        range = EditorSelection.cursor(position);
      }
      const current = () =>
        canEdit() && view.state.doc === doc && view.state.selection.eq(selection);
      return {
        current,
        insert: (text) => {
          if (!current()) return false;
          const { from, to } = range;
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + view.state.toText(text).length },
            annotations: isolateHistory.of("full"),
            scrollIntoView: true,
            userEvent: "input",
          });
          view.focus();
          return true;
        },
      };
    },
    prepareSnippetInsertion: () => snippetTarget(view),
    getSelection: () => {
      const range = view.state.selection.main;
      return { from: range.from, to: range.to };
    },
    setSelection: (from: number, to = from) => {
      view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
      view.focus();
    },
    openSearch: (replace, cell) => {
      if (cell) openTableCellSearch(view, cell, replace);
      else openDocumentSearch(view, replace);
    },
    revealSearchMatch({ from, to, text }) {
      if (!text || !finishNavigationInput()) return false;
      const doc = view.state.doc;
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to > doc.length ||
        to - from !== text.length ||
        doc.sliceString(from, to) !== text
      ) {
        // An unsaved tab may differ from the indexed file. Relocate only a unique match.
        const current = doc.toString();
        from = current.indexOf(text);
        if (from < 0 || current.lastIndexOf(text) !== from) return false;
        to = from + text.length;
      }
      if (!jumpEditorToRange(view, from, to, false)) return false;
      if (mode === "inline") focusTableSourcePosition(view, from, to);
      return true;
    },
    prepareLinkPreview,
    activateLink,
    rememberToolbarOrigin,
    insertLinkFromToolbar: () => {
      if (!runToolbarCommand("link")) {
        options.onLinkError?.("请先在正文或一个表格单元格内放置光标，再插入链接");
      }
    },
    insertTableFromToolbar: () => runToolbarCommand("table"),
    setParagraphStyle(style) {
      if (!view.dom.isConnected || tableCellAt(view.root.activeElement) || toolbarReadingOrigin?.())
        return false;
      return applyParagraphStyle(view, style);
    },
    jumpToAnchor,
    navigateToPosition: (position) =>
      finishNavigationInput() && jumpEditorToPosition(view, position, true),
    runCommand(command, cell) {
      if (!view.dom.isConnected || view.compositionStarted) return false;
      if (command === "copy" || command === "cut") {
        if (command === "cut" && (view.state.readOnly || cell?.readOnly)) return false;
        if (cell) {
          if (!view.contentDOM.contains(cell)) return false;
          cell.focus();
          if (command === "cut") {
            if (view.root.activeElement !== cell || tableCellAt(cell) !== cell) return false;
            if (cutTableAxisAt(cell)) return true;
          }
        } else {
          view.focus();
        }
        return view.dom.ownerDocument.execCommand?.(command) ?? false;
      }
      if (cell) {
        if (!view.contentDOM.contains(cell) || view.state.readOnly || cell.readOnly) return false;
        if (command === "link" && mode === "inline" && options.onLinkPicker)
          return openTableLinkPicker(cell);
        return (
          (command === "bold" ||
            command === "italic" ||
            command === "strike" ||
            command === "highlight" ||
            command === "subscript" ||
            command === "superscript" ||
            command === "underline" ||
            command === "clearFormat" ||
            command === "code" ||
            command === "link") &&
          runTableCellFormat(cell, command)
        );
      }
      if (command === "pageBreak") {
        const inserted = insertPrintPageBreak(view);
        if (inserted) view.focus();
        return inserted;
      }
      view.focus();
      if (command === "copyMarkdown") return copyAsMarkdown(view);
      if (command === "copyHtmlCode") return copyAsHtmlCode(view);
      if (view.state.readOnly) return false;
      if (command === "link" && mode === "inline" && options.onLinkPicker)
        return openLinkPicker(view);
      if (command === "undo") return undo(view);
      if (command === "redo") return redo(view);
      if (command === "tableOfContents") return insertTableOfContents(view);
      if (command === "inlineFormula") return insertInlineFormula(view);
      if (command === "formulaBlock") return insertFormulaBlock(view);
      if (command === "mermaidBlock") return insertMermaidBlock(view);
      if (command === "footnote") return insertFootnote(view);
      if (command === "frontMatter") return insertFrontMatter(view);
      if (command === "callout") return insertCalloutBlock(view);
      if (command === "moveBlockUp" || command === "moveBlockDown")
        return mode === "inline" && moveInlineBlock(view, command === "moveBlockUp" ? -1 : 1);
      return markdownEditorCommands[command](view);
    },
    pasteFromClipboard: (plain, cell = null) =>
      pasteFromEditorMenu(view, plain, cell, options.onPasteImage, options.onInsertClipboardImage),
    pasteTableFromClipboard: () => pasteTableFromEditorMenu(view),
  };
}

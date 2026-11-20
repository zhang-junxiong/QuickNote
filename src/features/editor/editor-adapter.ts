import { Compartment, EditorState, type Extension } from "@codemirror/state";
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
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { GFM } from "@lezer/markdown";
import { createInlineRenderExtension } from "./markdown/inline-render";
import { findLinkAt } from "./markdown/link-utils";

export const DEFAULT_HISTORY_DEPTH = 100;

export type EditorRenderMode = "inline" | "source";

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
  ".cm-content": {
    padding: "28px 48px 120px",
  },
  ".cm-gutters": { display: "none" },
});

export interface EditorStateOptions {
  readOnly?: boolean;
  historyDepth?: number;
  onChange?: (value: string) => void;
}

export interface InlineInteractionCallbacks {
  onOpenLink?: (url: string) => void;
  onLinkContextMenu?: (payload: {
    url: string;
    x: number;
    y: number;
    from: number;
    to: number;
  }) => void;
  onPasteImage?: () => Promise<string | null>;
}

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
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    markdown({ extensions: [GFM], codeLanguages: languages }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: "false" }),
    editorTheme,
  ];

  if (options.onChange) {
    extensions.push(
      EditorView.updateListener.of((update) => {
        if (update.docChanged) options.onChange?.(update.state.doc.toString());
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

export interface EditorAdapter {
  getValue(): string;
  setValue(value: string): void;
  focus(): void;
  undo(): void;
  redo(): void;
  destroy(): void;
  setRenderMode(mode: EditorRenderMode): void;
  insertText(text: string): void;
  getSelection(): EditorSelectionRange | null;
  setSelection(from: number, to?: number): void;
}

export interface CreateEditorAdapterOptions extends EditorStateOptions, InlineInteractionCallbacks {
  parent: HTMLElement;
  initial?: string;
  notePath?: string;
  mode?: EditorRenderMode;
}

function interactionHandlers(options: CreateEditorAdapterOptions): Extension {
  return EditorView.domEventHandlers({
    contextmenu(event, view) {
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (position === null) return false;
      const link = findLinkAt(view.state, position);
      if (!link) return false;
      event.preventDefault();
      options.onLinkContextMenu?.({
        url: link.url,
        x: event.clientX,
        y: event.clientY,
        from: link.from,
        to: link.to,
      });
      return true;
    },
    paste(event, view) {
      if (!options.onPasteImage) return false;
      const items = Array.from(event.clipboardData?.items ?? []);
      const hasImage = items.some((item) => item.kind === "file" && item.type.startsWith("image/"));
      if (!hasImage) return false;
      event.preventDefault();
      const selection = view.state.selection.main;
      void options.onPasteImage().then((markdownText) => {
        if (!markdownText || !view.dom.isConnected) return;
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

/**
 * CodeMirror 6 适配器边界。
 * 业务组件只依赖该接口，不直接管理 EditorState / EditorView / 扩展。
 */
export function createCodeMirrorAdapter(options: CreateEditorAdapterOptions): EditorAdapter {
  const renderCompartment = new Compartment();
  const notePath = options.notePath ?? "";
  const mode = options.mode ?? "inline";

  const inlineExtensions = (nextMode: EditorRenderMode): Extension =>
    nextMode === "inline" ? createInlineRenderExtension({ notePath }) : [];

  const state = EditorState.create({
    doc: options.initial ?? "",
    extensions: [
      ...createEditorExtensions({
        readOnly: options.readOnly,
        historyDepth: options.historyDepth,
        onChange: options.onChange,
      }),
      interactionHandlers(options),
      placeholder("开始记录…"),
      renderCompartment.of(inlineExtensions(mode)),
    ],
  });
  const view = new EditorView({ state, parent: options.parent });

  // 捕获阶段处理 Ctrl+点击，避免 CodeMirror 的多光标快捷键抢先处理事件。
  const handleMouseDown = (event: MouseEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Node) || !view.dom.contains(target)) return;

    // 优先从 link mark 的 data-href 读取；posAtCoords 在滚动边缘可能返回 null。
    if (target instanceof Element) {
      const anchor = target.closest<HTMLElement>("[data-href]");
      const href = anchor?.dataset.href;
      if (href) {
        event.preventDefault();
        event.stopPropagation();
        options.onOpenLink?.(href);
        return;
      }
    }

    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (position === null) return;
    const link = findLinkAt(view.state, position);
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    options.onOpenLink?.(link.url);
  };
  // 在 document 捕获阶段拦截，避免 CodeMirror 的多光标 mousedown 处理抢先执行。
  document.addEventListener("mousedown", handleMouseDown, true);

  return {
    getValue: () => view.state.doc.toString(),
    setValue: (value: string) => {
      if (view.state.doc.toString() === value) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    },
    focus: () => view.focus(),
    undo: () => {
      undo(view);
    },
    redo: () => {
      redo(view);
    },
    destroy: () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      view.destroy();
    },
    setRenderMode: (nextMode: EditorRenderMode) => {
      view.dispatch({
        effects: renderCompartment.reconfigure(inlineExtensions(nextMode)),
      });
    },
    insertText: (text: string) => {
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },
    getSelection: () => {
      const range = view.state.selection.main;
      return { from: range.from, to: range.to };
    },
    setSelection: (from: number, to = from) => {
      view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
      view.focus();
    },
  };
}

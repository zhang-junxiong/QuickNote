import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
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

export const DEFAULT_HISTORY_DEPTH = 100;

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--editor-font-size, 15px)",
    backgroundColor: "var(--color-surface)",
    color: "var(--color-text)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.75",
    overflow: "auto",
  },
  ".cm-content": { padding: "18px 24px" },
  ".cm-gutters": {
    backgroundColor: "var(--color-surface-muted)",
    borderRight: "1px solid var(--color-border)",
    color: "var(--color-text-muted)",
  },
  ".cm-activeLine": { backgroundColor: "var(--color-accent-soft)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--color-accent-soft)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--color-selection) !important",
  },
});

export interface EditorStateOptions {
  readOnly?: boolean;
  historyDepth?: number;
  onChange?: (value: string) => void;
}

/**
 * 统一的 CodeMirror 扩展装配点。
 * 数据原则：EditorState.doc 是唯一正文来源，扩展只影响显示与交互。
 */
export function createEditorExtensions(options: EditorStateOptions = {}): Extension[] {
  const extensions: Extension[] = [
    lineNumbers(),
    highlightActiveLineGutter(),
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
    crosshairCursor(),
    highlightActiveLine(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    markdown(),
    EditorView.lineWrapping,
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

export interface EditorAdapter {
  getValue(): string;
  setValue(value: string): void;
  focus(): void;
  undo(): void;
  redo(): void;
  destroy(): void;
}

export interface CreateEditorAdapterOptions extends EditorStateOptions {
  parent: HTMLElement;
  initial?: string;
}

/**
 * CodeMirror 6 适配器边界。
 * 业务组件只依赖该接口，不直接管理 EditorState / EditorView / 扩展。
 */
export function createCodeMirrorAdapter(options: CreateEditorAdapterOptions): EditorAdapter {
  const state = createEditorState(options.initial ?? "", {
    readOnly: options.readOnly,
    historyDepth: options.historyDepth,
    onChange: options.onChange,
  });
  const view = new EditorView({ state, parent: options.parent });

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
    destroy: () => view.destroy(),
  };
}

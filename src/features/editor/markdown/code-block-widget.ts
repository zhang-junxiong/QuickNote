import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorView, WidgetType } from "@codemirror/view";
import { showCodeFenceLanguagePicker } from "./code-fence-language-picker";
import { copyFencedCode } from "./code-fence-content";
import { isPlainCodeFenceLanguage } from "./code-fence-languages";
import { flushActiveTableEdit } from "./table-widget";

const closePickerByHeader = new WeakMap<HTMLElement, (restoreFocus?: boolean) => void>();

export class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly fenceStart: number,
    readonly readOnly = false,
  ) {
    super();
  }

  eq(other: CodeHeaderWidget): boolean {
    return (
      other.fenceStart === this.fenceStart &&
      other.lang === this.lang &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const header = document.createElement("div");
    header.className = "cm-code-header";
    header.dataset.fenceStart = String(this.fenceStart);

    const attached = () => header.isConnected && view.contentDOM.contains(header);
    const openingFence = () => {
      const { state } = view;
      if (!attached() || this.fenceStart > state.doc.length) return null;
      const line = state.doc.lineAt(view.posAtDOM(header));
      if (this.fenceStart < line.from || this.fenceStart > line.to) return null;
      let fence = syntaxTree(state).resolveInner(this.fenceStart, 1);
      while (fence.parent && fence.name !== "FencedCode") fence = fence.parent;
      const mark = fence.getChild("CodeMark");
      if (fence.name !== "FencedCode" || mark?.from !== this.fenceStart) return null;
      return { fence, mark };
    };

    const label = document.createElement("button");
    label.type = "button";
    label.className = "cm-code-lang";
    const tag = this.lang.split(/\s+/, 1)[0]!;
    const language = isPlainCodeFenceLanguage(tag) ? "纯文本" : tag;
    label.textContent = language;
    label.title = "编辑代码块语言标记";
    label.setAttribute(
      "aria-label",
      `${this.readOnly ? "代码块语言" : label.title}（${language}）`,
    );
    label.setAttribute("aria-haspopup", "listbox");
    label.setAttribute("aria-expanded", "false");
    label.disabled = this.readOnly;
    label.addEventListener("mousedown", (event) => event.preventDefault());
    label.addEventListener("click", (event) => {
      event.preventDefault();
      const canEdit = () =>
        attached() && !view.state.readOnly && view.state.facet(EditorView.editable);
      if (!canEdit()) return;
      if (label.getAttribute("aria-expanded") === "true") {
        closePickerByHeader.get(header)?.(true);
        return;
      }
      if (view.compositionStarted || !flushActiveTableEdit()) {
        view.dispatch({ effects: EditorView.announce.of("请完成当前输入后再编辑代码块语言") });
        return;
      }
      const opening = openingFence();
      if (!opening) return;
      const { state } = view;
      const { fence, mark } = opening;
      const info = fence.getChild("CodeInfo");
      const lineEnd = state.doc.lineAt(mark.to).to;
      const from = info?.from ?? lineEnd;
      const current = info ? state.sliceDoc(info.from, info.to).split(/\s+/, 1)[0]! : "";
      const to = from + current.length;
      const suffix = state.sliceDoc(to, lineEnd);
      const previousFocus = document.activeElement;
      const restoreFocus = () => {
        if (!attached()) return;
        if (previousFocus === label) label.focus({ preventScroll: true });
        else view.focus();
      };
      const close = showCodeFenceLanguagePicker(
        label,
        view.scrollDOM,
        current,
        (choice) => {
          const now = view.state;
          if (
            !canEdit() ||
            view.compositionStarted ||
            now.doc !== state.doc ||
            !now.selection.eq(state.selection) ||
            !openingFence()
          )
            return;
          // An info string has no empty first token. Keep suffixes inert with a
          // plain-text marker rather than promoting the first option to a language.
          const insert = choice || (suffix.trim() ? "text" : "");
          if (insert !== current) {
            const changes = now.changes({ from, to, insert });
            const transaction = now.update({
              changes,
              annotations: isolateHistory.of("full"),
              userEvent: "input.code-language",
            });
            if (view.state !== now || !transaction.newDoc.eq(changes.apply(now.doc))) return;
            view.dispatch(transaction);
          }
          view.focus();
        },
        restoreFocus,
        () => closePickerByHeader.delete(header),
      );
      if (label.getAttribute("aria-expanded") === "true") closePickerByHeader.set(header, close);
    });

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "cm-code-copy";
    copy.textContent = "复制代码";
    let feedbackTimer: number | undefined;
    const feedback = (text: string, message: string) => {
      if (!attached()) return;
      const window = document.defaultView;
      if (feedbackTimer !== undefined) window?.clearTimeout(feedbackTimer);
      copy.textContent = text;
      view.dispatch({ effects: EditorView.announce.of(message) });
      feedbackTimer = window?.setTimeout(() => {
        copy.textContent = "复制代码";
      }, 1200);
    };
    copy.addEventListener("mousedown", (event) => event.preventDefault());
    copy.addEventListener("click", async (event) => {
      event.preventDefault();
      const opening = openingFence();
      if (!opening) return;
      try {
        await copyFencedCode(view, opening.fence);
        feedback("已复制", "代码已复制");
      } catch {
        feedback("复制失败", "无法复制代码，请检查剪贴板权限");
      }
    });

    header.appendChild(label);
    header.appendChild(copy);
    return header;
  }

  destroy(dom: HTMLElement): void {
    closePickerByHeader.get(dom)?.();
    closePickerByHeader.delete(dom);
  }
}

export class EmptyFenceWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-code-fence-hidden";
    return span;
  }
}

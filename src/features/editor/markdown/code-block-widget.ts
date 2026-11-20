import { WidgetType, type EditorView } from "@codemirror/view";

export class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly fenceStart: number,
  ) {
    super();
  }

  eq(other: CodeHeaderWidget): boolean {
    return (
      other.fenceStart === this.fenceStart && other.lang === this.lang && other.code === this.code
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const header = document.createElement("div");
    header.className = "cm-code-header";
    header.dataset.fenceStart = String(this.fenceStart);

    const label = document.createElement("button");
    label.type = "button";
    label.className = "cm-code-lang";
    label.textContent = this.lang || "text";
    label.title = "编辑代码块语言标记";
    label.addEventListener("mousedown", (event) => event.preventDefault());
    label.addEventListener("click", (event) => {
      event.preventDefault();
      view.dispatch({
        selection: { anchor: this.fenceStart },
        scrollIntoView: true,
      });
      view.focus();
    });

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "cm-code-copy";
    copy.textContent = "复制代码";
    copy.addEventListener("mousedown", (event) => event.preventDefault());
    copy.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        await navigator.clipboard.writeText(this.code);
        copy.textContent = "已复制";
        window.setTimeout(() => {
          copy.textContent = "复制代码";
        }, 1200);
      } catch {
        copy.textContent = "复制失败";
      }
    });

    header.appendChild(label);
    header.appendChild(copy);
    return header;
  }

  ignoreEvent(): boolean {
    return false;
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

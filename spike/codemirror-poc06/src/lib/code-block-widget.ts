import { WidgetType, type EditorView } from "@codemirror/view";

export function parseFence(text: string): { lang: string; code: string } {
  const lines = text.split("\n");
  const first = lines[0] ?? "";
  const lang = first.replace(/^\s*(```|~~~)/, "").trim();
  const last = lines[lines.length - 1] ?? "";
  const hasClosing = /^\s*(```|~~~)\s*$/.test(last);
  const body = lines.slice(1, hasClosing ? -1 : undefined).join("\n");
  return { lang, code: body };
}

export class CodeBlockWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly start: number,
  ) {
    super();
  }

  eq(other: CodeBlockWidget): boolean {
    return other.start === this.start && other.lang === this.lang && other.code === this.code;
  }

  toDOM(_view: EditorView): HTMLElement {
    const header = document.createElement("div");
    header.className = "cm-code-header";
    const label = document.createElement("span");
    label.className = "cm-code-lang";
    label.textContent = this.lang || "text";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "复制代码";
    copy.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        await navigator.clipboard.writeText(this.code);
        copy.textContent = "已复制";
        setTimeout(() => {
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

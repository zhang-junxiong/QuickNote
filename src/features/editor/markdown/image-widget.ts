import { WidgetType, type EditorView } from "@codemirror/view";
import { buildAssetUrl, isRelativeAssetReference } from "./asset-url";

export class ImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly src: string,
    readonly title: string,
    readonly notePath: string,
    readonly from: number,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.alt === this.alt &&
      other.src === this.src &&
      other.title === this.title &&
      other.notePath === this.notePath &&
      other.from === this.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-image-widget";
    wrap.dataset.src = this.src;

    if (!isRelativeAssetReference(this.src)) {
      wrap.classList.add("cm-image-error");
      wrap.textContent = `图片路径被拒绝：${this.src}`;
      return wrap;
    }

    const meta = document.createElement("span");
    meta.className = "cm-image-meta";
    meta.textContent = this.alt || this.src;

    const img = document.createElement("img");
    img.alt = this.alt;
    img.title = this.title || this.src;
    img.loading = "lazy";
    img.src = buildAssetUrl(this.notePath, this.src);
    img.addEventListener("load", () => {
      meta.textContent = `${img.naturalWidth}×${img.naturalHeight} · ${
        this.alt || "图片"
      }${this.title ? ` · ${this.title}` : ""}`;
    });
    img.addEventListener("error", () => {
      wrap.classList.add("cm-image-error");
      meta.textContent = `图片无法加载：${this.src}`;
    });

    wrap.appendChild(img);
    wrap.appendChild(meta);
    wrap.title = "点击编辑图片 Markdown";
    wrap.addEventListener("click", (event) => {
      event.preventDefault();
      view.dispatch({
        selection: { anchor: this.from },
        scrollIntoView: true,
      });
      view.focus();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

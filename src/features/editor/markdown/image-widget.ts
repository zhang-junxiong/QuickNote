import { WidgetType, type EditorView } from "@codemirror/view";
import { buildAssetUrl, isRelativeAssetReference } from "./asset-url";
import type { NoteImage } from "./note-image";

export const imageResizeEvent = "quicknote-image-resize";
export const imageViewEvent = "quicknote-image-view";
export const imageMetadataEvent = "quicknote-image-metadata";

export interface ImageViewTarget {
  element: HTMLElement;
  from: number;
  to: number;
  url: string;
}

function renderedImageTarget(target: Element, selector: string): ImageViewTarget | undefined {
  const element = target.closest<HTMLElement>(selector);
  const img = element?.querySelector("img");
  if (!element || !img) return;
  return {
    element,
    from: Number(element.dataset.imageFrom),
    to: Number(element.dataset.imageTo),
    url: img.src,
  };
}

export function imageViewTarget(target: Element): ImageViewTarget | undefined {
  return renderedImageTarget(target, ".cm-image-widget[data-viewable]");
}

export function imageMetadataTarget(target: Element): ImageViewTarget | undefined {
  return renderedImageTarget(target, ".cm-image-widget[data-details-editable]");
}

export interface ImageResizeTarget {
  element: HTMLElement;
  from: number;
  to: number;
  width: number;
  height: number;
}

export function imageResizeTarget(target: Element): ImageResizeTarget | undefined {
  const element = target.closest<HTMLElement>(".cm-image-widget[data-resizable]");
  const img = element?.querySelector("img");
  if (!element || !img?.naturalWidth || !img.naturalHeight) return;
  return {
    element,
    from: Number(element.dataset.imageFrom),
    to: Number(element.dataset.imageTo),
    width: img.naturalWidth,
    height: img.naturalHeight,
  };
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly image: NoteImage,
    readonly notePath: string,
    readonly from: number,
    readonly to: number,
    readonly resizable: boolean,
    readonly workspaceId: string | null = null,
    readonly viewable: boolean = false,
    readonly detailsEditable: boolean = false,
    readonly externalAssetUrl?: string | null,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.image.alt === this.image.alt &&
      other.image.src === this.image.src &&
      other.image.title === this.image.title &&
      other.image.width === this.image.width &&
      other.notePath === this.notePath &&
      other.from === this.from &&
      other.to === this.to &&
      other.resizable === this.resizable &&
      other.workspaceId === this.workspaceId &&
      other.viewable === this.viewable &&
      other.detailsEditable === this.detailsEditable &&
      other.externalAssetUrl === this.externalAssetUrl
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const { alt, src, title, width } = this.image;
    const wrap = doc.createElement("span");
    wrap.className = "cm-image-widget";
    wrap.dataset.src = src;

    const url =
      this.externalAssetUrl === undefined
        ? isRelativeAssetReference(src) && buildAssetUrl(this.notePath, src, this.workspaceId)
        : this.externalAssetUrl;
    if (!url) {
      wrap.classList.add("cm-image-error");
      wrap.textContent = `图片路径被拒绝：${src}`;
      return wrap;
    }

    const meta = doc.createElement("span");
    meta.className = "cm-image-meta";
    meta.textContent = alt || src;

    const img = doc.createElement("img");
    img.alt = alt;
    img.title = title || src;
    img.loading = "lazy";
    if (width !== null) img.width = width;
    img.addEventListener("load", () => {
      const size = width === null ? `${img.naturalWidth}×${img.naturalHeight}` : `宽 ${width} px`;
      meta.textContent = `${size} · ${alt || "图片"}${title ? ` · ${title}` : ""}`;
    });
    img.addEventListener("error", () => {
      wrap.classList.add("cm-image-error");
      meta.textContent = `图片无法加载：${src}`;
    });
    wrap.append(img, meta);
    const controls = doc.createElement("span");
    controls.className = "cm-image-controls";
    wrap.dataset.imageFrom = String(this.from);
    wrap.dataset.imageTo = String(this.to);
    if (this.viewable) {
      wrap.dataset.viewable = "";
      const preview = doc.createElement("button");
      preview.type = "button";
      preview.className = "cm-image-view";
      preview.textContent = "查看大图";
      preview.title = "查看大图";
      preview.addEventListener("mousedown", (event) => event.preventDefault());
      preview.addEventListener("click", (event) => {
        event.stopPropagation();
        preview.dispatchEvent(new Event(imageViewEvent, { bubbles: true }));
      });
      controls.append(preview);
    }
    if (this.detailsEditable) {
      wrap.dataset.detailsEditable = "";
      const details = doc.createElement("button");
      details.type = "button";
      details.className = "cm-image-details";
      details.textContent = "编辑";
      details.title = "编辑图片信息";
      details.setAttribute("aria-label", details.title);
      details.addEventListener("mousedown", (event) => event.preventDefault());
      details.addEventListener("click", (event) => {
        event.stopPropagation();
        details.dispatchEvent(new Event(imageMetadataEvent, { bubbles: true }));
      });
      controls.append(details);
    }
    if (this.resizable) {
      wrap.dataset.resizable = "";
      const resize = doc.createElement("button");
      resize.type = "button";
      resize.className = "cm-image-resize";
      resize.setAttribute("aria-label", "调整图片大小");
      resize.title = "调整图片大小";
      resize.textContent = "⤢";
      resize.hidden = true;
      img.addEventListener("load", () => {
        resize.hidden = false;
      });
      img.addEventListener("error", () => {
        resize.hidden = true;
      });
      resize.addEventListener("click", (event) => {
        event.stopPropagation();
        resize.dispatchEvent(new Event(imageResizeEvent, { bubbles: true }));
      });
      controls.append(resize);
    }
    if (controls.childElementCount) wrap.append(controls);
    img.src = url;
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

  ignoreEvent(event: Event): boolean {
    return event.target instanceof Element && Boolean(event.target.closest(".cm-image-controls"));
  }
}

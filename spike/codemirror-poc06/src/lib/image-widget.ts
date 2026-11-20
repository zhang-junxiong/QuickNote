import { WidgetType } from "@codemirror/view";

export function isSafeRelativePath(path: string): boolean {
  if (!path) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return false; // 协议/盘符
  if (path.startsWith("/") || path.startsWith("\\")) return false;
  if (path.includes("\\")) return false;
  const segments = path.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function assetUrl(path: string): string {
  const encoded = path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `http://qnasset.localhost/${encoded}`;
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly path: string,
    readonly title: string,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return other.alt === this.alt && other.path === this.path && other.title === this.title;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-image-widget";
    const meta = document.createElement("span");
    meta.className = "cm-image-meta";

    if (!isSafeRelativePath(this.path)) {
      wrap.classList.add("cm-image-error");
      wrap.textContent = `图片路径被拒绝：${this.path}`;
      return wrap;
    }

    const img = document.createElement("img");
    img.alt = this.alt;
    img.loading = "lazy";
    img.src = assetUrl(this.path);
    img.addEventListener("load", () => {
      meta.textContent = `${img.naturalWidth}×${img.naturalHeight} · ${this.alt || "图片"}${
        this.title ? ` · ${this.title}` : ""
      }`;
    });
    img.addEventListener("error", () => {
      wrap.classList.add("cm-image-error");
      meta.textContent = `图片无法加载：${this.path}`;
    });
    wrap.appendChild(img);
    wrap.appendChild(meta);
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

import { formatLinkPickerTarget } from "@/features/editor/link-picker-target";
import { useToastStore } from "@/stores/toast";

export function parentOf(relative: string) {
  return relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
}

export function menuPoint(event: MouseEvent | KeyboardEvent) {
  if (event instanceof MouseEvent && (event.clientX || event.clientY)) {
    return { x: event.clientX, y: event.clientY };
  }
  const target = event.target instanceof Element ? event.target : null;
  const rect = target?.getBoundingClientRect();
  return { x: (rect?.left ?? 0) + 12, y: rect?.bottom ?? 0 };
}

export function diskPath(root: string, relative: string) {
  const separator = root.includes("\\") ? "\\" : "/";
  return root.replace(/[\\/]+$/, "") + separator + relative.replaceAll("/", separator);
}

export function markdownLink(source: string | null, relative: string) {
  const href = formatLinkPickerTarget(
    source && source !== relative
      ? source
      : [source ? parentOf(source) : "", "__link_origin__.md"].filter(Boolean).join("/"),
    relative,
    null,
  );
  if (!href) throw new Error("无法生成相对链接");
  const label = (relative.split("/").at(-1) ?? relative)
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[\\[\]]/g, "\\$&");
  return (
    "[" +
    label +
    "](" +
    (href === "#" ? encodeURIComponent(relative.split("/").at(-1)!) : href) +
    ")"
  );
}

export async function copyLocation(text: string, label: string) {
  const toast = useToastStore();
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制" + label);
  } catch {
    toast.error("无法访问剪贴板，请重试");
  }
}

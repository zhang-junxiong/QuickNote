import { onBeforeUnmount } from "vue";
import { useWorkspaceStore } from "@/stores/workspace";
import { parentOf } from "./file-actions";
import type { OrganizeRequest } from "./organization";

export type TreeDrop = { path: string; x: number; y: number };

// WebView2 reserves native file drops for documents arriving from Explorer.
// Internal drags never create an OS file payload or expose disk paths.
export function useTreeDrag(
  move: (request: OrganizeRequest) => void,
  link: (drop: TreeDrop) => void,
) {
  const workspace = useWorkspaceStore();
  let clear: (() => void) | undefined;
  onBeforeUnmount(() => clear?.());
  return (start: PointerEvent) => {
    if (start.button !== 0 || start.pointerType === "touch" || !(start.target instanceof Element))
      return;
    const source = start.target.closest<HTMLButtonElement>(".tree-note,.folder-select");
    if (!source) return;
    const folder = source.classList.contains("folder-select");
    const path = source.title;
    const { currentWorkspaceId: id, root } = workspace;
    clear?.();
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let dragging = false;
    let over: Element | null = null;
    const target = (e: PointerEvent) =>
      document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest(".folder-row,.folder-picker,#note-editor .cm-content") ?? null;
    const cleanup = () => {
      controller.abort();
      source.classList.remove("tree-dragging");
      over?.classList.remove("tree-drop");
      if (dragging) {
        const stop = (e: MouseEvent) => {
          e.preventDefault();
          e.stopImmediatePropagation();
        };
        window.addEventListener("click", stop, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", stop, true), 0);
      }
      clear = undefined;
    };
    clear = cleanup;
    window.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== start.pointerId) return;
        if (!dragging && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6)
          return;
        dragging = true;
        e.preventDefault();
        source.classList.add("tree-dragging");
        over?.classList.remove("tree-drop");
        over = target(e);
        if (over && !(folder && over.matches(".cm-content"))) over.classList.add("tree-drop");
        const panel = source.closest(".folder-list");
        if (panel) {
          const rect = panel.getBoundingClientRect();
          if (e.clientX >= rect.left && e.clientX <= rect.right) {
            if (e.clientY < rect.top + 20) panel.scrollTop -= 10;
            if (e.clientY > rect.bottom - 20) panel.scrollTop += 10;
          }
        }
      },
      options,
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== start.pointerId) return;
        const drop = target(e);
        cleanup();
        if (
          !dragging ||
          !source.isConnected ||
          !drop ||
          workspace.currentWorkspaceId !== id ||
          workspace.root !== root
        )
          return;
        if (drop.matches(".cm-content")) {
          if (!folder) link({ path, x: e.clientX, y: e.clientY });
          return;
        }
        const dest = drop.matches(".folder-picker")
          ? ""
          : drop.querySelector<HTMLButtonElement>(".folder-select")?.title;
        if (dest === undefined || dest === parentOf(path) || dest === path) return;
        move({ mode: folder ? "moveFolder" : "move", paths: [path], target: dest });
      },
      options,
    );
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") cleanup();
      },
      options,
    );
    window.addEventListener("pointercancel", cleanup, options);
    window.addEventListener("blur", cleanup, options);
  };
}

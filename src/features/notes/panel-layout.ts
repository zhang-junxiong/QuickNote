import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef } from "vue";

type Panel = "sidebar" | "list";
export type PanelSizes = Partial<Record<Panel, number>>;
const key = "quicknote.layout.panels.v1";

function storedPanels(): PanelSizes {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    return { sidebar: saved.sidebar, list: saved.list };
  } catch {
    return {};
  }
}

export function panelLayout(
  width: number,
  sizes: PanelSizes,
  collapsed: boolean,
  hidden: boolean,
  outline: boolean,
) {
  const narrow = width <= 1024;
  const iconWidth = narrow ? 60 : 64;
  const sidebarMin = collapsed ? iconWidth : 180;
  const listMin = hidden ? 0 : 222;
  // Keep a usable page alongside the outline. On smaller screens it shares the navigation pane.
  const dock = outline && width >= 1024 && width - sidebarMin - listMin >= 600;
  const right = dock ? Math.min(300, Math.round(width * 0.21)) : 0;
  const available = Math.max(sidebarMin + listMin, width - right - (width >= 1024 ? 380 : 320));
  const sidebarMax = Math.min(460, available - listMin);
  const clamp = (value: number | undefined, min: number, max: number, fallback: number) =>
    Math.round(
      Math.max(
        min,
        Math.min(max, typeof value === "number" && Number.isFinite(value) ? value : fallback),
      ),
    );
  const sidebar = collapsed
    ? iconWidth
    : clamp(sizes.sidebar, sidebarMin, sidebarMax, narrow ? 180 : 208);
  const listMax = Math.min(560, available - sidebar);
  const list = hidden ? 0 : clamp(sizes.list, listMin, listMax, narrow ? 252 : 286);
  return {
    sidebar,
    list,
    sidebarMax,
    listMax,
    dock,
    style: {
      "--sidebar-width": sidebar + "px",
      "--list-width": list + "px",
      "--outline-width": right + "px",
    },
  };
}

export function usePanelLayout(
  collapsed: ComputedRef<boolean>,
  hidden: ComputedRef<boolean>,
  outline: ComputedRef<boolean>,
) {
  const sizes = ref(storedPanels());
  const width = ref(window.innerWidth);
  const onResize = () => {
    width.value = window.innerWidth;
  };
  onMounted(() => window.addEventListener("resize", onResize));
  onBeforeUnmount(() => window.removeEventListener("resize", onResize));
  const panels = computed(() =>
    panelLayout(width.value, sizes.value, collapsed.value, hidden.value, outline.value),
  );
  function resize(panel: Panel, size?: number) {
    sizes.value[panel] = size;
    // Persist the requested width only on direct interaction. Narrowing the window must not replace it.
    try {
      localStorage.setItem(key, JSON.stringify(sizes.value));
    } catch {
      /* 撤销本机存储权限时本次会话仍可调整。 */
    }
  }
  return { panels, resize };
}

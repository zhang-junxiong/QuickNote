import { computed, nextTick, ref, watch, type Ref } from "vue";

// Render the viewport plus a small buffer. A focused or dragged row outside
// the viewport must survive scrolling until the interaction has finished.
export function rowIndices(
  count: number,
  top: number,
  height: number,
  step: number,
  pinned: number[] = [],
) {
  const start = Math.max(0, Math.min(Math.max(0, count - 1), Math.floor(top / step)) - 8);
  const end = Math.min(count, Math.ceil((top + height) / step) + 8);
  const rows = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
  for (const n of pinned) if (n >= 0 && n < count && !rows.includes(n)) rows.push(n);
  return rows.sort((a, b) => a - b);
}

export function useRowWindow(
  host: Ref<HTMLElement | null>,
  count: () => number,
  step: number,
  selector: string,
) {
  const top = ref(0),
    height = ref(580);
  const pinned = ref<number[]>([]);
  function update() {
    const el = host.value;
    if (!el) return;
    top.value = el.scrollTop;
    if (el.clientHeight) height.value = Math.min(el.clientHeight, window.innerHeight);
    pinned.value = Array.from(
      el.querySelectorAll<HTMLElement>(
        "[data-index]:focus-within,[data-index]:has(.tree-dragging)",
      ),
      (node) => Number(node.dataset.index),
    );
  }
  watch(
    host,
    (el, _, cleanup) => {
      if (!el) return;
      update();
      el.addEventListener("scroll", update, { passive: true });
      const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
      resize?.observe(el);
      cleanup(() => {
        el.removeEventListener("scroll", update);
        resize?.disconnect();
      });
    },
    { flush: "post" },
  );
  const indices = computed(() => rowIndices(count(), top.value, height.value, step, pinned.value));
  const extent = computed(() => ({
    height: count() * step + "px",
    position: "relative" as const,
    flexShrink: 0,
  }));
  function style(i: number) {
    return {
      position: "absolute" as const,
      top: i * step + "px",
      width: "100%",
      height: step + "px",
    };
  }
  async function reveal(i: number, focus = false) {
    if (i < 0 || i >= count()) return;
    const el = host.value;
    if (!el) return;
    const size = el.clientHeight || height.value;
    if (i * step < el.scrollTop || (i + 1) * step > el.scrollTop + size) {
      el.scrollTop = Math.max(0, i * step - Math.floor(size / 2));
    }
    update();
    await nextTick();
    if (focus && host.value === el)
      el.querySelector<HTMLElement>('[data-index="' + i + '"] ' + selector)?.focus({
        preventScroll: true,
      });
  }
  function onKey(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.isComposing ||
      !(event.target instanceof Element)
    )
      return;
    const row = event.target.closest<HTMLElement>("[data-index]");
    if (!row) return;
    const i = Number(row.dataset.index);
    const page = Math.max(1, Math.floor(height.value / step) - 1);
    const next: Record<string, number> = {
      ArrowUp: i - 1,
      ArrowDown: i + 1,
      PageUp: i - page,
      PageDown: i + page,
      Home: 0,
      End: count() - 1,
    };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    void reveal(Math.min(count() - 1, Math.max(0, next[event.key]!)), true);
  }
  return { indices, extent, style, reveal, onKey };
}

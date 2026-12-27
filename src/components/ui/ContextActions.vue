<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps<{ point: { x: number; y: number }; label: string }>();
const emit = defineEmits<{ close: [] }>();
const menu = ref<HTMLElement>();
const previous = document.activeElement;
const abort = new AbortController();

function buttons() {
  return [...(menu.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
}
function place() {
  const el = menu.value;
  if (!el) return;
  el.style.left = Math.max(6, Math.min(props.point.x, innerWidth - el.offsetWidth - 6)) + "px";
  el.style.top = Math.max(6, Math.min(props.point.y, innerHeight - el.offsetHeight - 6)) + "px";
  buttons()[0]?.focus({ preventScroll: true });
}
function outside(event: Event) {
  if (event.target instanceof Node && !menu.value?.contains(event.target)) emit("close");
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  const options = buttons();
  const index = options.indexOf(document.activeElement as HTMLButtonElement);
  const key = event.key;
  if (key === "Escape" || key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    emit("close");
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
  } else if (["Home", "End", "ArrowUp", "ArrowDown"].includes(key)) {
    event.preventDefault();
    event.stopPropagation();
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? options.length - 1
          : (index + (key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  }
}
watch(() => props.point, place, { flush: "post" });
onMounted(() => {
  place();
  const opt = { capture: true, signal: abort.signal };
  window.addEventListener("keydown", keydown, opt);
  window.addEventListener("pointerdown", outside, opt);
  window.addEventListener("focusin", outside, opt);
  window.addEventListener("resize", () => emit("close"), opt);
  // Only an actual window blur closes the menu. Descendant blur fires on
  // every keyboard or pointer change from one menu item to another.
  window.addEventListener("blur", () => emit("close"), { signal: abort.signal });
});
onBeforeUnmount(() => abort.abort());
</script>
<template>
  <Teleport to="body">
    <div
      class="context-menu"
      role="menu"
      :aria-label="label"
      ref="menu"
      @contextmenu.prevent
      @click.stop
    >
      <slot />
    </div>
  </Teleport>
</template>
<style scoped>
.context-menu {
  position: fixed;
  z-index: 75;
  width: max-content;
  min-width: min(196px, calc(100vw - 12px));
  max-width: calc(100vw - 12px);
  max-height: calc(100vh - 12px);
  overflow: auto;
  overscroll-behavior: contain;
  scroll-padding-block: var(--space-1);
  padding: var(--space-1);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
  font: 400 13px / 1.45 var(--font-ui);
}
.context-menu :deep(button) {
  display: flex;
  width: 100%;
  min-height: 32px;
  justify-content: flex-start;
  align-items: center;
  gap: var(--space-2);
  border: 0;
  background: transparent;
  border-radius: var(--radius-sm);
  padding: var(--space-1) var(--space-2);
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}
.context-menu :deep(button:disabled) {
  opacity: 0.48;
  cursor: default;
}
.context-menu :deep(button:enabled:hover) {
  background: var(--color-surface-muted);
}
.context-menu :deep(button:focus-visible) {
  background: var(--color-accent-soft);
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.context-menu :deep(kbd) {
  margin-inline-start: auto;
  padding-inline-start: var(--space-2);
  white-space: nowrap;
  font: 12px var(--font-ui);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}
.context-menu :deep(.danger) {
  color: var(--color-danger);
}
.context-menu :deep(button.danger:enabled:is(:hover, :focus-visible)) {
  background: var(--color-danger-soft);
  outline-color: var(--color-danger);
}
.context-menu :deep(hr) {
  margin: var(--space-1) var(--space-2);
  height: 1px;
  background: var(--color-border);
  border: 0;
}
</style>

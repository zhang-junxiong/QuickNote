<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    iconOnly?: boolean;
    disabled?: boolean;
    active?: boolean;
    align?: "start" | "end";
  }>(),
  { align: "end" },
);

const id = useId();
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const popup = ref<HTMLElement>();
const opened = ref(false);
let listeners: AbortController | undefined;

function actions() {
  return [...(popup.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
}

function position() {
  const panel = popup.value;
  const button = trigger.value;
  if (!opened.value || !panel || !button) return;
  const rect = button.getBoundingClientRect();
  const gap = 5;
  const margin = 8;
  const below = innerHeight - rect.bottom - gap - margin;
  const above = rect.top - margin - gap;
  const upward = below < panel.scrollHeight + 2 && above > below;
  panel.style.maxHeight = Math.max(0, upward ? above : below) + "px";
  const left = props.align === "start" ? rect.left : rect.right - panel.offsetWidth;
  panel.style.left =
    Math.max(margin, Math.min(left, innerWidth - panel.offsetWidth - margin)) + "px";
  panel.style.top = (upward ? rect.top - gap - panel.offsetHeight : rect.bottom + gap) + "px";
}

function close(restore = false) {
  if (!opened.value) return;
  opened.value = false;
  listeners?.abort();
  const panel = popup.value;
  // Some commands check for an open menu synchronously before they open a dialog.
  panel?.removeAttribute("role");
  if (restore && panel?.contains(document.activeElement))
    trigger.value?.focus({ preventScroll: true });
  panel?.hidePopover?.();
}

function outside(event: Event) {
  if (event.target instanceof Node && !root.value?.contains(event.target)) close();
}

function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const key = event.key;
  if (key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (key === "Tab") {
    close(true);
    return;
  }
  const items = actions();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    ["ArrowDown", "ArrowUp", "Home", "End"].includes(key)
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (!items.length) return;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : key === "ArrowDown"
            ? (index + 1) % items.length
            : index <= 0
              ? items.length - 1
              : index - 1;
    items[next]?.focus();
  } else if (
    (key === "Enter" || key === " ") &&
    index < 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) items[0]?.click();
  } else if (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(key)) {
    close(true);
  }
}

async function open(focus: "first" | "last" | null) {
  if (props.disabled || opened.value) return;
  opened.value = true;
  await nextTick();
  if (!opened.value || !popup.value) return;
  const panel = popup.value;
  panel.showPopover?.();
  panel.scrollTop = 0;
  position();
  const items = actions();
  for (const item of items) item.tabIndex = -1;
  if (focus) (focus === "first" ? items[0] : items.at(-1))?.focus();
  listeners = new AbortController();
  const { signal } = listeners;
  document.addEventListener("pointerdown", outside, { capture: true, signal });
  document.addEventListener("focusin", outside, { capture: true, signal });
  document.addEventListener("click", outside, { capture: true, signal });
  window.addEventListener("keydown", onKey, { capture: true, signal });
  window.addEventListener("blur", () => close(), { signal });
  window.addEventListener("resize", () => close(true), { signal });
  document.addEventListener(
    "scroll",
    (event) => {
      if (event.target instanceof Element && event.target.contains(trigger.value ?? null))
        position();
    },
    { capture: true, signal },
  );
}

function choose(event: MouseEvent) {
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  if (button && !button.disabled) close(true);
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close();
  },
);
onBeforeUnmount(() => close());
</script>

<template>
  <div ref="root" class="action-menu">
    <button
      ref="trigger"
      type="button"
      class="action-menu-trigger"
      :class="{ 'icon-only': iconOnly, active }"
      :aria-label="label"
      :title="iconOnly ? label : undefined"
      :disabled="disabled"
      aria-haspopup="menu"
      :aria-expanded="opened"
      :aria-controls="id"
      @mousedown.left.prevent
      @click="opened ? close(true) : open($event.detail === 0 ? 'first' : null)"
      @keydown.down.prevent="open('first')"
      @keydown.up.prevent="open('last')"
    >
      <slot name="trigger">
        <AppIcon v-if="iconOnly" name="more" :size="18" />
        <template v-else>
          {{ label }}
          <AppIcon class="menu-caret" name="chevron" :size="12" />
        </template>
      </slot>
    </button>
    <div
      v-show="opened"
      :id="id"
      ref="popup"
      class="action-menu-popup"
      popover="manual"
      :role="opened ? 'menu' : undefined"
      :aria-label="label"
      @mousedown.left.prevent
      @click.capture="choose"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
.action-menu {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}

.action-menu-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: 29px;
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}

.action-menu-trigger.icon-only {
  width: 30px;
  padding: 0;
}

.menu-caret {
  transform: rotate(90deg);
  opacity: 0.8;
}

.action-menu-trigger:enabled:is(:hover, :focus-visible) {
  color: var(--color-text);
  background: var(--color-surface-muted);
}

.action-menu-trigger[aria-expanded="true"],
.action-menu-trigger.active {
  color: var(--color-accent);
  background: var(--color-accent-soft);
}

.action-menu-popup {
  position: fixed;
  z-index: 70;
  inset: auto;
  margin: 0;
  padding: var(--space-1);
  width: max-content;
  min-width: min(196px, calc(100vw - 16px));
  max-width: calc(100vw - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  scroll-padding-block: var(--space-1);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
  font: 400 13px / 1.45 var(--font-ui);
  text-align: left;
  white-space: normal;
}

.action-menu-popup :deep(button) {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
  width: 100%;
  min-height: 32px;
  padding: var(--space-1) var(--space-2);
  font: inherit;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}

.action-menu-popup :deep(button:disabled) {
  opacity: 0.48;
  cursor: default;
}

.action-menu-popup :deep(button:enabled:hover) {
  background: var(--color-surface-muted);
}

.action-menu-popup :deep(button:focus-visible) {
  background: var(--color-accent-soft);
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

.action-menu-popup :deep(button[aria-checked="true"]) {
  color: var(--color-accent);
  font-weight: 600;
}

.action-menu-popup :deep(button[role="menuitemcheckbox"])::before {
  content: "";
  flex: 0 0 10px;
}

.action-menu-popup :deep(button[aria-checked="true"])::before {
  height: 6px;
  border: solid currentColor;
  border-width: 0 0 2px 2px;
  transform: translateY(-2px) rotate(-45deg);
}

.action-menu-popup :deep(kbd) {
  margin-inline-start: auto;
  padding-inline-start: var(--space-2);
  white-space: nowrap;
  font: 12px var(--font-ui);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}

.action-menu-popup :deep(hr) {
  margin: var(--space-1) var(--space-2);
  height: 1px;
  border: none;
  background: var(--color-border);
}
</style>

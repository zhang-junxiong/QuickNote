<script lang="ts">
export interface EditorMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
  children?: never;
}

export interface EditorMenuBranch {
  id: string;
  label: string;
  children: EditorMenuItem[];
  disabled?: boolean;
  shortcut?: never;
}

export type EditorMenuNode = EditorMenuItem | EditorMenuBranch;
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";

const props = defineProps<{
  x: number;
  y: number;
  groups: EditorMenuNode[][];
  linkUrl?: string;
}>();
const emit = defineEmits<{ dismiss: [restoreFocus: boolean] }>();
const panel = ref<HTMLElement | null>(null);
const submenu = ref<HTMLElement | null>(null);
const activeId = ref<string>();
const active = computed(() => {
  if (!activeId.value) return;
  const row = props.groups.flat().find((item) => item.id === activeId.value);
  return row?.children ? row : undefined;
});
const submenuId = useId();
const margin = 8;
type Point = { left: string; top: string };
const placement = ref<Point>();
const flyout = ref<Point>();
const stacked = ref(false);
let trigger: HTMLButtonElement | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let finished = false;

function position(left: number, top: number, rect: DOMRect): Point {
  return {
    left: Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin)) + "px",
    top: Math.max(margin, Math.min(top, window.innerHeight - rect.height - margin)) + "px",
  };
}

function buttons(container: HTMLElement | null) {
  return [
    ...(container?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled') ?? []),
  ];
}

function cancelHover() {
  clearTimeout(hoverTimer);
}

function closeSubmenu(restoreTrigger: boolean) {
  cancelHover();
  if (!activeId.value) return;
  const lastTrigger = trigger;
  activeId.value = undefined;
  trigger = null;
  stacked.value = false;
  flyout.value = undefined;
  if (restoreTrigger)
    void nextTick(() => {
      if (!finished && !active.value) lastTrigger?.focus({ preventScroll: true });
    });
}

function placeSubmenu() {
  if (!submenu.value || !panel.value || !trigger) return;
  const rootRect = panel.value.getBoundingClientRect();
  const row = trigger.getBoundingClientRect();
  const size = submenu.value.getBoundingClientRect();
  const fitsRight = rootRect.right + size.width <= window.innerWidth - margin;
  const fitsLeft = rootRect.left - size.width >= margin;
  stacked.value = !fitsRight && !fitsLeft;
  const x = fitsRight
    ? rootRect.right - 1
    : fitsLeft
      ? rootRect.left - size.width + 1
      : rootRect.left;
  flyout.value = position(x, stacked.value ? rootRect.top : row.top - 5, size);
}

async function openSubmenu(
  branch: EditorMenuBranch,
  button: HTMLButtonElement,
  moveFocus: boolean,
) {
  cancelHover();
  const changed = active.value?.id !== branch.id;
  trigger = button;
  if (changed) flyout.value = undefined;
  activeId.value = branch.id;
  await nextTick();
  if (finished || active.value?.id !== branch.id || trigger !== button) return;
  placeSubmenu();
  if (stacked.value && !moveFocus) {
    // When replacing the root panel, wait for a click or an explicit keypress.
    closeSubmenu(false);
    return;
  }
  await nextTick();
  if (finished || active.value?.id !== branch.id || trigger !== button) return;
  if (stacked.value) placeSubmenu();
  if (changed && submenu.value) submenu.value.scrollTop = 0;
  if (moveFocus) {
    const first = submenu.value?.querySelector<HTMLButtonElement>(".command-group button:enabled");
    (first ?? buttons(submenu.value)[0] ?? submenu.value)?.focus({ preventScroll: true });
  }
}

function activate(item: EditorMenuNode, event: Event) {
  if (finished || item.disabled) return;
  if (item.children) void openSubmenu(item, event.currentTarget as HTMLButtonElement, true);
  else {
    finished = true;
    closeSubmenu(false);
    item.run();
  }
}

function hover(item: EditorMenuNode, event: PointerEvent) {
  if (event.pointerType === "touch" || stacked.value) return;
  cancelHover();
  const button = event.currentTarget as HTMLButtonElement;
  if (active.value?.id === item.id) return;
  // Allow the pointer to cross adjacent rows on the way into the flyout.
  hoverTimer = setTimeout(
    () => {
      if (item.children && !item.disabled) void openSubmenu(item, button, false);
      else closeSubmenu(false);
      if (!item.disabled && !stacked.value) button.focus({ preventScroll: true });
    },
    active.value ? 220 : 120,
  );
}

function outside(event: PointerEvent) {
  if (
    event.target instanceof Node &&
    !panel.value?.contains(event.target) &&
    !submenu.value?.contains(event.target)
  ) {
    dismiss(false);
  }
}

function dismiss(restoreFocus: boolean) {
  finished = true;
  cancelHover();
  emit("dismiss", restoreFocus);
}

function resize() {
  dismiss(true);
}

function onRootScroll() {
  closeSubmenu(submenu.value?.contains(document.activeElement) === true);
}

watch(active, (item) => {
  if (!item && activeId.value) closeSubmenu(true);
});

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const key = event.key;
  if (
    !["Escape", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(
      key,
    )
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  cancelHover();
  const inChild = event.currentTarget === submenu.value;
  if (key === "Tab" || (key === "Escape" && !active.value)) {
    dismiss(true);
  } else if (key === "Escape" || key === "ArrowLeft") {
    closeSubmenu(true);
  } else if (key === "ArrowRight") {
    const button = document.activeElement;
    if (!inChild && button instanceof HTMLButtonElement && button.hasAttribute("aria-haspopup"))
      button.click();
  } else {
    if (!inChild) closeSubmenu(false);
    const items = buttons(inChild ? submenu.value : panel.value);
    if (!items.length) return;
    const index = items.findIndex((button) => button === document.activeElement);
    const direction = key === "ArrowUp" ? -1 : 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : (index + direction + items.length) % items.length;
    items[next]?.focus();
  }
}

onMounted(async () => {
  window.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", resize);
  await nextTick();
  if (!panel.value) return;
  placement.value = position(props.x, props.y, panel.value.getBoundingClientRect());
  await nextTick();
  if (!finished && !active.value && panel.value && !panel.value.contains(document.activeElement)) {
    buttons(panel.value)[0]?.focus({ preventScroll: true });
  }
});

onBeforeUnmount(() => {
  finished = true;
  trigger = null;
  cancelHover();
  window.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("resize", resize);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="panel"
      class="editor-context-menu"
      role="menu"
      aria-label="文档编辑菜单"
      :inert="stacked || undefined"
      :style="placement && !stacked ? placement : { ...placement, visibility: 'hidden' }"
      @contextmenu.prevent
      @pointerleave="cancelHover"
      @scroll="onRootScroll"
      @keydown="onKeydown"
    >
      <p v-if="linkUrl" class="link-address" :title="linkUrl">{{ linkUrl }}</p>
      <div v-for="(group, index) in groups" :key="index" role="group" class="command-group">
        <button
          v-for="item in group"
          :key="item.id"
          role="menuitem"
          type="button"
          tabindex="-1"
          :aria-label="item.label"
          :aria-haspopup="item.children ? 'menu' : undefined"
          :aria-expanded="item.children ? active?.id === item.id : undefined"
          :aria-controls="active?.id === item.id ? submenuId : undefined"
          :disabled="item.disabled"
          @pointerenter="hover(item, $event)"
          @click="activate(item, $event)"
        >
          <span>{{ item.label }}</span>
          <span v-if="item.children" class="chevron" aria-hidden="true"></span>
          <kbd v-else-if="item.shortcut">{{ item.shortcut }}</kbd>
        </button>
      </div>
    </div>
    <div
      v-if="active"
      :id="submenuId"
      ref="submenu"
      class="editor-context-menu submenu"
      role="menu"
      tabindex="-1"
      :aria-label="active.label"
      :style="flyout || { visibility: 'hidden' }"
      @pointerenter="cancelHover"
      @contextmenu.prevent
      @keydown="onKeydown"
    >
      <button
        v-if="stacked"
        class="back"
        type="button"
        role="menuitem"
        tabindex="-1"
        @click="closeSubmenu(true)"
      >
        <span class="chevron" aria-hidden="true"></span>返回主菜单
      </button>
      <div role="group" class="command-group">
        <button
          v-for="item in active.children"
          :key="item.id"
          role="menuitem"
          type="button"
          tabindex="-1"
          :aria-label="item.label"
          :disabled="item.disabled"
          @click="activate(item, $event)"
        >
          <span>{{ item.label }}</span>
          <kbd v-if="item.shortcut">{{ item.shortcut }}</kbd>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.editor-context-menu {
  position: fixed;
  z-index: 75;
  width: min(208px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.submenu {
  width: max-content;
  min-width: min(212px, calc(100vw - 16px));
  max-width: min(320px, calc(100vw - 16px));
}

.command-group + .command-group {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--color-border);
}

.link-address {
  overflow: hidden;
  margin: 0 0 4px;
  padding: 3px 8px 6px;
  border-bottom: 1px solid var(--color-border);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-context-menu button {
  display: flex;
  width: 100%;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.editor-context-menu button:disabled {
  opacity: 0.5;
  cursor: default;
}

.editor-context-menu button:not(:disabled):is(:hover, :focus-visible, [aria-expanded="true"]) {
  outline: none;
  background: var(--color-surface-muted);
}

.chevron {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin-inline: 3px;
  border: solid currentColor;
  border-width: 1.5px 1.5px 0 0;
  transform: rotate(45deg);
  color: var(--color-text-muted);
}

.editor-context-menu .back {
  justify-content: flex-start;
  margin-bottom: 4px;
}

.back .chevron {
  transform: rotate(-135deg);
}

.editor-context-menu kbd {
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: nowrap;
}
</style>

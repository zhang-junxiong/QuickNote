<script lang="ts">
export interface EditorMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

const props = defineProps<{
  x: number;
  y: number;
  groups: EditorMenuItem[][];
  linkUrl?: string;
}>();
const emit = defineEmits<{ dismiss: [restoreFocus: boolean] }>();
const panel = ref<HTMLElement | null>(null);
const placement = shallowRef<{ left: string; top: string }>();

function focusable() {
  return [...(panel.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
}

function outside(event: PointerEvent) {
  if (event.target instanceof Node && !panel.value?.contains(event.target)) emit("dismiss", false);
}

function resize() {
  emit("dismiss", true);
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    emit("dismiss", true);
    return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const buttons = focusable();
  if (!buttons.length) return;
  const direction = event.key === "ArrowUp" ? -1 : 1;
  const index = buttons.findIndex((button) => button === document.activeElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (index + direction + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

onMounted(async () => {
  window.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", resize);
  await nextTick();
  const size = panel.value?.getBoundingClientRect();
  if (!size) return;
  const margin = 8;
  placement.value = {
    left: Math.max(margin, Math.min(props.x, window.innerWidth - size.width - margin)) + "px",
    top: Math.max(margin, Math.min(props.y, window.innerHeight - size.height - margin)) + "px",
  };
  await nextTick();
  focusable()[0]?.focus({ preventScroll: true });
});

onBeforeUnmount(() => {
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
      :style="placement || { visibility: 'hidden' }"
      @contextmenu.prevent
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
          :disabled="item.disabled"
          @click="item.run"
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
  width: min(248px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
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
  align-items: baseline;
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

.editor-context-menu button:not(:disabled):is(:hover, :focus-visible) {
  outline: none;
  background: var(--color-surface-muted);
}

.editor-context-menu kbd {
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: nowrap;
}
</style>

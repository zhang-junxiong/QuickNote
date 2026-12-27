<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    width?: string;
    dismissible?: boolean;
  }>(),
  { width: "440px", dismissible: true },
);

const emit = defineEmits<{ (event: "close"): void }>();

// The fade-out is visual only. A closed dialog must no longer intercept
// shortcuts or receive focus while the next action is being opened.
function deactivate(overlay: Element) {
  overlay.setAttribute("inert", "");
  overlay.querySelector('[role="dialog"]')?.removeAttribute("aria-modal");
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open && props.dismissible) emit("close");
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog" @before-leave="deactivate">
      <div v-if="open" class="dialog-overlay" @mousedown.self="dismissible && emit('close')">
        <section
          class="dialog"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          :style="{ width }"
          @mousedown.stop
        >
          <header class="dialog-header">
            <h2>{{ title }}</h2>
            <button
              class="icon-btn"
              type="button"
              aria-label="关闭"
              :disabled="!dismissible"
              @click="emit('close')"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
          <div class="dialog-body">
            <slot />
          </div>
          <footer v-if="$slots.footer" class="dialog-footer">
            <slot name="footer" />
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dialog-overlay {
  --dialog-gutter: var(--space-4);
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: var(--dialog-gutter);
  background: rgb(15 23 42 / 38%);
  backdrop-filter: blur(1.5px);
}

.dialog {
  max-width: calc(100vw - 2 * var(--dialog-gutter));
  max-height: calc(100vh - 2 * var(--dialog-gutter));
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
  overflow: hidden;
}

.dialog-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3) var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}

.dialog-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.dialog-header .icon-btn {
  flex-shrink: 0;
  padding: 0;
}

.dialog-body {
  min-height: 0;
  padding: var(--space-4);
  overflow: auto;
  overscroll-behavior: contain;
}

.dialog-footer {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

@media (max-width: 480px), (max-height: 420px) {
  .dialog-overlay {
    --dialog-gutter: var(--space-2);
  }

  .dialog-header,
  .dialog-footer {
    padding: var(--space-2) var(--space-3);
  }

  .dialog-body {
    padding: var(--space-3);
  }

  .dialog-footer :deep(.btn) {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}

.dialog-enter-active,
.dialog-leave-active {
  transition: opacity var(--motion-panel) ease;
}

.dialog-enter-active .dialog,
.dialog-leave-active .dialog {
  transition: transform var(--motion-panel) ease;
}

.dialog-enter-from,
.dialog-leave-to {
  opacity: 0;
}

.dialog-enter-from .dialog,
.dialog-leave-to .dialog {
  transform: translateY(3px);
}
</style>

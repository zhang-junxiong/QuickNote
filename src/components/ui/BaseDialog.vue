<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";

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
              ×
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
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: rgb(15 23 42 / 38%);
  backdrop-filter: blur(1.5px);
}

.dialog {
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 64px);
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
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}

.dialog-header h2 {
  margin: 0;
  font-size: 15px;
}

.dialog-body {
  padding: var(--space-4);
  overflow-y: auto;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.dialog-enter-active,
.dialog-leave-active {
  transition: opacity 140ms ease;
}

.dialog-enter-active .dialog,
.dialog-leave-active .dialog {
  transition: transform 140ms ease;
}

.dialog-enter-from,
.dialog-leave-to {
  opacity: 0;
}

.dialog-enter-from .dialog,
.dialog-leave-to .dialog {
  transform: translateY(6px) scale(0.99);
}
</style>

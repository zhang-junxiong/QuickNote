<script setup lang="ts">
import { useToastStore } from "@/stores/toast";

const toast = useToastStore();
</script>

<template>
  <div class="toast-host" aria-live="polite" aria-atomic="false">
    <TransitionGroup name="toast">
      <div v-for="item in toast.items" :key="item.id" class="toast" :class="item.kind">
        <span class="toast-dot" />
        <span class="toast-message">{{ item.message }}</span>
        <button
          class="toast-close"
          type="button"
          aria-label="关闭提示"
          @click="toast.remove(item.id)"
        >
          ×
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-host {
  position: fixed;
  right: 16px;
  bottom: 40px;
  z-index: 50;
  display: flex;
  width: min(360px, calc(100vw - 32px));
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
  color: var(--color-text);
  font-size: 12px;
  line-height: 1.5;
  pointer-events: auto;
}

.toast-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--color-accent);
}

.toast.success .toast-dot {
  background: var(--color-success);
}

.toast.error .toast-dot {
  background: var(--color-danger);
}

.toast-message {
  flex: 1;
  overflow-wrap: anywhere;
}

.toast-close {
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity var(--motion-panel) ease,
    transform var(--motion-panel) ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(3px);
}
</style>

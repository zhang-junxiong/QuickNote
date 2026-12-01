<script setup lang="ts">
import { useAppStore } from "@/stores/app";
import { WINDOW_ZOOM_DEFAULT } from "./window-zoom";

const app = useAppStore();
</script>

<template>
  <button
    class="window-zoom-indicator"
    type="button"
    :aria-label="`界面缩放 ${app.windowZoom}%，恢复 100%`"
    :disabled="!app.initialized || app.windowZoom === WINDOW_ZOOM_DEFAULT"
    title="点击恢复 100%（Ctrl+Shift+0）"
    @click="app.setWindowZoom(WINDOW_ZOOM_DEFAULT)"
  >
    {{ app.windowZoom }}%
  </button>
</template>

<style scoped>
.window-zoom-indicator {
  flex: 0 0 auto;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-variant-numeric: tabular-nums;
}

.window-zoom-indicator:enabled {
  cursor: pointer;
  color: var(--color-accent);
}

.window-zoom-indicator:enabled:hover,
.window-zoom-indicator:focus-visible {
  border-color: currentColor;
}
</style>

<script setup lang="ts">
const props = defineProps<{
  label: string;
  size: number;
  min: number;
  max: number;
  offset: number;
}>();
const emit = defineEmits<{ resize: [width?: number] }>();
let origin = 0;
function resize(width: number) {
  emit("resize", Math.min(props.max, Math.max(props.min, Math.round(width))));
}
function start(event: PointerEvent) {
  if (event.button || !event.isPrimary) return;
  origin = event.clientX - props.size;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function drag(event: PointerEvent) {
  if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId))
    resize(event.clientX - origin);
}
</script>

<template>
  <div
    class="panel-divider"
    tabindex="0"
    role="separator"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="size"
    :title="label + '，拖动或按方向键调整，双击恢复默认'"
    :style="{ left: offset + 'px' }"
    @dblclick="emit('resize')"
    @pointerdown="start"
    @pointermove="drag"
    @keydown.left.prevent="resize(size - 12)"
    @keydown.right.prevent="resize(size + 12)"
    @keydown.home.prevent="emit('resize')"
  />
</template>

<style scoped>
.panel-divider {
  position: absolute;
  z-index: 3;
  inset-block: 0;
  width: 6px;
  margin-left: -3px;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}
.panel-divider:is(:hover, :focus-visible, :active)::after {
  content: "";
  display: block;
  width: 2px;
  margin-inline: auto;
  height: 100%;
  background: var(--color-accent);
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import type { NoteImageViewItem } from "./markdown/note-image-viewer";

const props = defineProps<{ items: readonly NoteImageViewItem[]; initialIndex: number }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const closeButton = ref<HTMLButtonElement | null>(null);
const viewport = ref<HTMLDivElement | null>(null);
const image = ref<HTMLImageElement | null>(null);
const index = ref(Math.min(Math.max(0, props.initialIndex), props.items.length - 1));
const stage = shallowRef({ width: 0, height: 0 });
const natural = shallowRef({ width: 0, height: 0 });
const zoom = ref<number | null>(null);
const offset = shallowRef({ x: 0, y: 0 });
const failed = ref(false);
const drag = shallowRef<{
  id: number;
  clientX: number;
  clientY: number;
  x: number;
  y: number;
} | null>(null);
let resizeObserver: ResizeObserver | undefined;

const item = computed(() => props.items[index.value]);
const loaded = computed(() => natural.value.width > 0 && natural.value.height > 0);
const fit = computed(() =>
  loaded.value && stage.value.width && stage.value.height
    ? Math.min(
        1,
        stage.value.width / natural.value.width,
        stage.value.height / natural.value.height,
      )
    : 1,
);
const scale = computed(() => zoom.value ?? fit.value);
const minZoom = computed(() => Math.min(0.1, fit.value));
const maxZoom = 8;
const canZoomIn = computed(() => loaded.value && scale.value < maxZoom);
const canZoomOut = computed(() => loaded.value && scale.value > minZoom.value);
const percentage = computed(() => Math.max(1, Math.round(scale.value * 100)));
const canPan = computed(() => {
  const bounds = panBounds(scale.value);
  return bounds.x > 0 || bounds.y > 0;
});

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function panBounds(scale: number) {
  return {
    x: Math.max(0, (natural.value.width * scale - stage.value.width) / 2),
    y: Math.max(0, (natural.value.height * scale - stage.value.height) / 2),
  };
}

function panTo(x: number, y: number, scale: number) {
  const bounds = panBounds(scale);
  offset.value = { x: clamp(x, -bounds.x, bounds.x), y: clamp(y, -bounds.y, bounds.y) };
}

function measureViewport() {
  if (!viewport.value) return;
  const bounds = viewport.value.getBoundingClientRect();
  stage.value = { width: bounds.width, height: bounds.height };
  panTo(offset.value.x, offset.value.y, scale.value);
}

function stopPan() {
  const id = drag.value?.id;
  drag.value = null;
  if (id !== undefined && viewport.value?.hasPointerCapture?.(id)) {
    viewport.value.releasePointerCapture(id);
  }
}

function fitImage() {
  stopPan();
  zoom.value = null;
  offset.value = { x: 0, y: 0 };
}

function showAt(nextIndex: number) {
  if (nextIndex < 0 || nextIndex >= props.items.length || nextIndex === index.value) return;
  fitImage();
  natural.value = { width: 0, height: 0 };
  failed.value = false;
  index.value = nextIndex;
}

function onImageLoad(event: Event) {
  const target = image.value;
  if (!target || event.currentTarget !== target) return;
  if (!target.naturalWidth || !target.naturalHeight) {
    failed.value = true;
    return;
  }
  natural.value = { width: target.naturalWidth, height: target.naturalHeight };
  measureViewport();
}

function onImageError(event: Event) {
  if (event.currentTarget === image.value) failed.value = true;
}

function zoomTo(target: number, x = 0, y = 0) {
  if (!loaded.value) return;
  const next = clamp(target, minZoom.value, maxZoom);
  const ratio = next / scale.value;
  zoom.value = next;
  panTo(x - (x - offset.value.x) * ratio, y - (y - offset.value.y) * ratio, next);
}

function originalSize() {
  stopPan();
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
}

function onWheel(event: WheelEvent) {
  const bounds = viewport.value?.getBoundingClientRect();
  if (!bounds || !loaded.value || !event.deltaY) return;
  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
  const factor = Math.pow(2, clamp((-event.deltaY * units) / 240, -1, 1));
  zoomTo(
    scale.value * factor,
    event.clientX - bounds.left - bounds.width / 2,
    event.clientY - bounds.top - bounds.height / 2,
  );
}

function startPan(event: PointerEvent) {
  if (!canPan.value || event.button !== 0 || drag.value) return;
  event.preventDefault();
  drag.value = {
    id: event.pointerId,
    clientX: event.clientX,
    clientY: event.clientY,
    ...offset.value,
  };
  viewport.value?.setPointerCapture?.(event.pointerId);
}

function movePan(event: PointerEvent) {
  const start = drag.value;
  if (!start || start.id !== event.pointerId) return;
  panTo(
    start.x + event.clientX - start.clientX,
    start.y + event.clientY - start.clientY,
    scale.value,
  );
}

function endPan(event: PointerEvent) {
  if (drag.value?.id === event.pointerId) stopPan();
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  switch (event.key) {
    case "ArrowLeft":
      showAt(index.value - 1);
      break;
    case "ArrowRight":
      showAt(index.value + 1);
      break;
    case "Home":
      showAt(0);
      break;
    case "End":
      showAt(props.items.length - 1);
      break;
    case "+":
    case "=":
      zoomTo(scale.value * 1.25);
      break;
    case "-":
      zoomTo(scale.value / 1.25);
      break;
    case "0":
      fitImage();
      break;
    case "Escape":
      emit("close");
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

watch(
  [index, loaded, canZoomIn, canZoomOut],
  () => {
    const viewer = dialog.value;
    if (!viewer?.open) return;
    const doc = viewer.ownerDocument;
    const active = doc.activeElement;
    // Chromium can drop focus when a toolbar button is disabled during image loading.
    if (
      active === doc.body ||
      (active instanceof HTMLButtonElement && active.disabled && viewer.contains(active))
    ) {
      closeButton.value?.focus({ preventScroll: true });
    }
  },
  { flush: "post" },
);

onMounted(() => {
  dialog.value?.showModal();
  measureViewport();
  if (viewport.value && typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(measureViewport);
    resizeObserver.observe(viewport.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  stopPan();
});
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="note-image-viewer"
      aria-labelledby="note-image-viewer-title"
      aria-modal="true"
      @keydown="onKeydown"
      @cancel.prevent="emit('close')"
    >
      <header class="viewer-header">
        <h2 id="note-image-viewer-title" :title="item?.label">{{ item?.label ?? "查看图片" }}</h2>
        <span v-if="items.length > 1" class="viewer-index" aria-live="polite">
          {{ index + 1 }} / {{ items.length }}
        </span>
        <button
          ref="closeButton"
          type="button"
          class="btn btn-ghost"
          autofocus
          @click="emit('close')"
        >
          关闭
        </button>
      </header>

      <div
        ref="viewport"
        class="viewer-stage"
        :class="{ 'can-pan': canPan, 'is-panning': drag }"
        @wheel.prevent="onWheel"
        @pointerdown="startPan"
        @pointermove="movePan"
        @pointerup="endPan"
        @pointercancel="endPan"
        @lostpointercapture="endPan"
      >
        <img
          v-if="item && !failed"
          :key="index"
          ref="image"
          :src="item.url"
          :alt="item.alt || item.label"
          :style="
            loaded
              ? {
                  width: `${natural.width * scale}px`,
                  height: `${natural.height * scale}px`,
                  left: `calc(50% + ${offset.x}px)`,
                  top: `calc(50% + ${offset.y}px)`,
                }
              : { visibility: 'hidden' }
          "
          draggable="false"
          @load="onImageLoad"
          @error="onImageError"
        />
        <span v-if="failed" class="viewer-status" role="status">无法加载本地图片</span>
        <span v-else-if="!loaded" class="viewer-status" role="status">正在加载图片…</span>
      </div>

      <footer class="viewer-footer">
        <div v-if="items.length > 1" class="viewer-controls" aria-label="浏览图片" role="group">
          <button
            type="button"
            class="btn"
            title="上一张（←）"
            :disabled="index <= 0"
            @click="showAt(index - 1)"
          >
            <AppIcon name="back" :size="13" />上一张
          </button>
          <button
            type="button"
            class="btn"
            title="下一张（→）"
            :disabled="index >= items.length - 1"
            @click="showAt(index + 1)"
          >
            下一张<AppIcon name="chevron" :size="13" />
          </button>
        </div>
        <div class="viewer-controls" aria-label="图片缩放" role="group">
          <button
            type="button"
            class="btn"
            aria-label="缩小"
            title="缩小（-）"
            :disabled="!canZoomOut"
            @click="zoomTo(scale / 1.25)"
          >
            −
          </button>
          <output class="viewer-percentage" aria-label="缩放比例">{{
            loaded ? `${percentage}%` : "—"
          }}</output>
          <button
            type="button"
            class="btn"
            aria-label="放大"
            title="放大（+）"
            :disabled="!canZoomIn"
            @click="zoomTo(scale * 1.25)"
          >
            +
          </button>
          <button
            type="button"
            class="btn"
            title="适应窗口（0）"
            :disabled="!loaded"
            @click="fitImage"
          >
            适应窗口
          </button>
          <button type="button" class="btn" :disabled="!loaded" @click="originalSize">
            原始大小
          </button>
        </div>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.note-image-viewer {
  width: calc(100% - 24px);
  height: calc(100% - 24px);
  max-width: none;
  max-height: none;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
}

.note-image-viewer[open] {
  display: flex;
  flex-direction: column;
}

.note-image-viewer::backdrop {
  background: rgb(15 23 42 / 58%);
}

.viewer-header,
.viewer-footer,
.viewer-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.viewer-header,
.viewer-footer {
  padding: 8px 12px;
}

.viewer-header h2 {
  overflow: hidden;
  margin: 0;
  flex: 1;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.viewer-index,
.viewer-percentage {
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.viewer-stage {
  position: relative;
  display: grid;
  overflow: hidden;
  flex: 1;
  min-height: 0;
  place-items: center;
  border-block: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  touch-action: none;
}

.viewer-stage.can-pan {
  cursor: grab;
}
.viewer-stage.is-panning {
  cursor: grabbing;
}

.viewer-stage img {
  position: absolute;
  max-width: none;
  user-select: none;
  transform: translate(-50%, -50%);
}

.viewer-status {
  color: var(--color-text-muted);
}

.viewer-footer {
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 16px;
}

.viewer-controls {
  gap: 4px;
}
.viewer-percentage {
  min-width: 48px;
  text-align: center;
}
</style>

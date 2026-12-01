<script setup lang="ts">
import { nextTick, ref, shallowRef, watch } from "vue";
import { useToastStore } from "@/stores/toast";
import { writePlainTextClipboard } from "./markdown/clipboard-text";

interface LinkPreview {
  href: string;
  current(): boolean;
  open(): void;
}

interface Point {
  x: number;
  y: number;
}

const props = defineProps<{
  host: HTMLElement | null;
  enabled: boolean;
  documentKey?: string;
  revision?: string;
  resolveLink(target: HTMLElement): LinkPreview | null;
}>();

const toast = useToastStore();
const panel = ref<HTMLElement | null>(null);
const openButton = ref<HTMLButtonElement | null>(null);
const active = shallowRef<{ target: HTMLElement; link: LinkPreview } | null>(null);
const position = shallowRef<{ left: string; top: string } | null>(null);
let pending: { target: HTMLElement; point: Point } | null = null;
let showTimer: number | undefined;
let leaveTimer: number | undefined;
let pointerTarget: HTMLElement | null = null;
let focusTarget: HTMLElement | null = null;
let overPanel = false;
let restoringFocus = false;
let observer: MutationObserver | undefined;

const hoverDelay = 250;
const leaveDelay = 180;
const viewportPadding = 8;
const anchorGap = 6;

function linkTarget(target: EventTarget | null): HTMLElement | null {
  const host = props.host;
  if (!(target instanceof Element) || !host?.contains(target)) return null;
  const link = target.closest("[data-href]");
  return link instanceof HTMLElement && host.contains(link) ? link : null;
}

function current(value: NonNullable<typeof active.value>): boolean {
  return (
    props.enabled &&
    value.target.isConnected &&
    props.host?.contains(value.target) === true &&
    value.link.current()
  );
}

function clearPending() {
  window.clearTimeout(showTimer);
  showTimer = undefined;
  pending = null;
}

function clearLeave() {
  window.clearTimeout(leaveTimer);
  leaveTimer = undefined;
}

function closePreview() {
  observer?.disconnect();
  observer = undefined;
  active.value = null;
  position.value = null;
}

function dismiss() {
  clearPending();
  clearLeave();
  closePreview();
  pointerTarget = null;
  focusTarget = null;
  overPanel = false;
}

function containsPanel(target: EventTarget | null): boolean {
  return target instanceof Node && panel.value?.contains(target) === true;
}

function leaveLater() {
  if (!active.value || leaveTimer !== undefined) return;
  leaveTimer = window.setTimeout(() => {
    leaveTimer = undefined;
    const value = active.value;
    if (
      value &&
      (!current(value) ||
        (!overPanel &&
          pointerTarget !== value.target &&
          focusTarget !== value.target &&
          !containsPanel(value.target.ownerDocument.activeElement)))
    ) {
      // A hover already scheduled for another link should still be able to open.
      closePreview();
    }
  }, leaveDelay);
}

function place(target: HTMLElement, point: Point | undefined) {
  const page = target.ownerDocument;
  const viewportWidth = page.documentElement.clientWidth || page.defaultView?.innerWidth || 0;
  const viewportHeight = page.documentElement.clientHeight || page.defaultView?.innerHeight || 0;
  const box = panel.value?.getBoundingClientRect();
  if (!box) return;
  const fragment = point
    ? Array.from(target.getClientRects()).find(
        (rect) =>
          point.x >= rect.left &&
          point.x <= rect.right &&
          point.y >= rect.top &&
          point.y <= rect.bottom,
      )
    : undefined;
  const anchor = fragment ?? target.getBoundingClientRect();
  if (!anchor.width || !anchor.height) {
    dismiss();
    return;
  }
  const below = anchor.bottom + anchorGap;
  const above = anchor.top - box.height - anchorGap;
  const top = below + box.height <= viewportHeight - viewportPadding ? below : above;
  position.value = {
    left: `${Math.max(viewportPadding, Math.min(anchor.left, viewportWidth - box.width - viewportPadding))}px`,
    top: `${Math.max(viewportPadding, Math.min(top, viewportHeight - box.height - viewportPadding))}px`,
  };
}

function reveal(target: HTMLElement, point?: Point) {
  const host = props.host;
  if (!props.enabled || !target.isConnected || !host?.contains(target)) return;
  if (active.value?.target === target && current(active.value)) {
    clearLeave();
    return;
  }
  const link = props.resolveLink(target);
  if (!link?.current()) return;
  const value = { target, link };
  clearLeave();
  closePreview();
  active.value = value;
  observer = new MutationObserver(() => {
    if (active.value === value && !current(value)) dismiss();
  });
  observer.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-href"],
  });
  void nextTick(() => {
    if (active.value !== value) return;
    if (current(value)) place(target, point);
    else dismiss();
  });
}

function onPointerOver(event: PointerEvent) {
  if (event.pointerType !== "mouse" || event.buttons !== 0) return;
  const target = linkTarget(event.target);
  if (target === pointerTarget) return;
  pointerTarget = target;
  clearPending();
  if (!target || containsPanel(target.ownerDocument.activeElement)) {
    leaveLater();
    return;
  }
  if (active.value?.target === target && current(active.value)) {
    clearLeave();
    return;
  }
  leaveLater();
  pending = { target, point: { x: event.clientX, y: event.clientY } };
  showTimer = window.setTimeout(() => {
    const candidate = pending;
    clearPending();
    if (candidate && candidate.target === pointerTarget) reveal(candidate.target, candidate.point);
  }, hoverDelay);
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerType === "mouse" && pending && pending.target === linkTarget(event.target)) {
    pending.point = { x: event.clientX, y: event.clientY };
  }
}

function onPointerOut(event: PointerEvent) {
  if (
    event.pointerType !== "mouse" ||
    !pointerTarget ||
    pointerTarget === linkTarget(event.relatedTarget)
  )
    return;
  pointerTarget = null;
  clearPending();
  leaveLater();
}

function onFocusIn(event: FocusEvent) {
  if (restoringFocus) return;
  const target = linkTarget(event.target);
  focusTarget = target;
  if (target) {
    clearPending();
    reveal(target);
  }
}

function onFocusOut(event: FocusEvent) {
  focusTarget = linkTarget(event.relatedTarget);
  if (!focusTarget && !containsPanel(event.relatedTarget)) leaveLater();
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const value = active.value;
  if (event.key === "Escape") {
    const insidePanel = containsPanel(event.target);
    const atLink = value && linkTarget(event.target) === value.target;
    const returnFocus = value && insidePanel && value.target.tabIndex >= 0 && current(value);
    dismiss();
    if (insidePanel || atLink) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (returnFocus) {
      restoringFocus = true;
      value.target.focus({ preventScroll: true });
      restoringFocus = false;
    }
  } else if (
    event.key === "Tab" &&
    !event.shiftKey &&
    value &&
    current(value) &&
    linkTarget(event.target) === value.target &&
    openButton.value
  ) {
    event.preventDefault();
    event.stopPropagation();
    openButton.value.focus({ preventScroll: true });
  }
}

function enterPanel(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  overPanel = true;
  clearPending();
  clearLeave();
}

function exitPanel(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  overPanel = false;
  leaveLater();
}

function openLink() {
  const value = active.value;
  const canOpen = value && current(value);
  dismiss();
  if (canOpen) value.link.open();
}

async function copyLink() {
  const value = active.value;
  if (!value || !current(value)) {
    dismiss();
    return;
  }
  try {
    await writePlainTextClipboard(value.target.ownerDocument, value.link.href);
    toast.success("已复制链接地址");
  } catch {
    toast.error("无法复制链接地址，请检查剪贴板权限");
  }
}

watch(() => [props.documentKey, props.revision], dismiss, { flush: "sync" });

watch(
  () => [props.host, props.enabled] as const,
  ([host, enabled], _previous, onCleanup) => {
    dismiss();
    if (!host || !enabled) return;
    const page = host.ownerDocument;
    const view = page.defaultView;
    const listeners = new AbortController();
    const { signal } = listeners;
    const capture = { capture: true, signal };
    const outside = (event: PointerEvent) => {
      if (!containsPanel(event.target)) dismiss();
    };
    host.addEventListener("pointerover", onPointerOver, capture);
    host.addEventListener("pointermove", onPointerMove, capture);
    host.addEventListener("pointerout", onPointerOut, capture);
    host.addEventListener("focusin", onFocusIn, { signal });
    host.addEventListener("focusout", onFocusOut, { signal });
    page.addEventListener("keydown", onKeydown, capture);
    page.addEventListener("pointerdown", outside, capture);
    page.addEventListener("scroll", dismiss, capture);
    page.addEventListener("visibilitychange", dismiss, { signal });
    view?.addEventListener("resize", dismiss, { signal });
    view?.addEventListener("blur", dismiss, { signal });

    onCleanup(() => {
      listeners.abort();
      dismiss();
    });
  },
  { immediate: true, flush: "sync" },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="active"
      ref="panel"
      class="editor-link-preview"
      :style="position ?? { visibility: 'hidden' }"
      role="group"
      aria-label="链接预览"
      @pointerenter="enterPanel"
      @pointerleave="exitPanel"
      @focusin="clearLeave"
      @focusout="leaveLater"
      @mousedown.left.prevent
    >
      <div class="editor-link-preview-address">{{ active.link.href }}</div>
      <div class="editor-link-preview-actions">
        <button ref="openButton" type="button" class="btn btn-primary" @click="openLink">
          打开链接
        </button>
        <button type="button" class="btn" @click="copyLink">复制链接地址</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.editor-link-preview {
  position: fixed;
  z-index: 65;
  display: grid;
  width: max-content;
  max-width: min(24rem, calc(100vw - 16px));
  gap: var(--space-2);
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.editor-link-preview-address {
  overflow: hidden;
  color: var(--color-text-muted);
  font: 12px var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-link-preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.editor-link-preview-actions .btn {
  min-height: 28px;
  padding: 3px var(--space-2);
  font-size: 12px;
}
</style>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tabContexts, tabWorkspaceLabels } from "./tab-labels";
import AppIcon from "@/components/ui/AppIcon.vue";
import ContextActions from "@/components/ui/ContextActions.vue";
import { menuPoint } from "@/features/notes/file-actions";
import type { TabAction, EditorTab } from "./use-editor-document-tabs";

const props = defineProps<{
  workspaceId?: string | null;
  tabs: readonly EditorTab[];
  canReopen: boolean;
  locked: boolean;
}>();
const mixedSources = computed(() => new Set(props.tabs.map((tab) => tab.workspaceId)).size > 1);
const contexts = computed(() => tabContexts(props.tabs));
const workspaceLabels = computed(() => tabWorkspaceLabels(props.tabs));
function tabDescription(tab: EditorTab) {
  return [
    tab.workspaceName,
    tab.relativePath ?? tab.absolutePath ?? tab.label,
    tab.tabPinned && "已固定",
    tab.dirty && "未保存",
  ]
    .filter(Boolean)
    .join(" · ");
}
function closeLabel(tab: EditorTab) {
  if (tab.workspaceName || mixedSources.value || tab.kind === "external")
    return `关闭 ${tabDescription(tab)}`;
  const context = contexts.value.get(tab.key);
  return `关闭 ${context ? context + "/" : ""}${tab.label}`;
}
const strip = ref<HTMLElement>();
watch(
  () => props.tabs.find((tab) => tab.active)?.key,
  () => {
    strip.value
      ?.querySelector(".doc-tab-item.active")
      ?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  },
  { flush: "post" },
);
const emit = defineEmits<{
  activate: [tab: EditorTab];
  close: [tab: EditorTab];
  reopen: [];
  reorder: [from: string, to: string];
  action: [tab: EditorTab, action: TabAction];
}>();
const menu = ref<{ key: string; x: number; y: number }>();
const target = computed(() => props.tabs.find((t) => t.key === menu.value?.key));
const current = computed(() => target.value?.workspaceId === props.workspaceId);
const targets = computed(() => props.tabs.filter((t) => t.kind === "workspace" && !t.tabPinned));
const hasRight = computed(() =>
  targets.value.some(
    (t) => props.tabs.indexOf(t) > props.tabs.findIndex((v) => v.key === menu.value?.key),
  ),
);
function showMenu(event: MouseEvent | KeyboardEvent, tab: EditorTab) {
  if (!props.locked) menu.value = { ...menuPoint(event), key: tab.key };
}
function act(action: TabAction | "close" | "reopen") {
  const tab = target.value;
  menu.value = undefined;
  if (!tab || props.locked) return;
  if (action === "close") emit("close", tab);
  else if (action === "reopen") emit("reopen");
  else emit("action", tab, action);
}
const over = ref("");
let dragging: { id: number; left: number; key: string } | null = null;
let suppressClick = false;
function start(event: PointerEvent, tab: EditorTab) {
  suppressClick = false;
  if (props.locked || event.button || !event.isPrimary || tab.kind !== "workspace") return;
  dragging = { id: event.pointerId, left: event.clientX, key: tab.key };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function move(event: PointerEvent) {
  if (
    !dragging ||
    event.pointerId !== dragging.id ||
    (!suppressClick && Math.abs(event.clientX - dragging.left) < 6)
  )
    return;
  suppressClick = true;
  const el = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>(".doc-tab-item");
  const key = el?.dataset.key;
  const tab = props.tabs.find((t) => t.key === key);
  const source = props.tabs.find((t) => t.key === dragging?.key);
  over.value =
    source &&
    tab?.kind === "workspace" &&
    !!tab.tabPinned === !!source.tabPinned &&
    tab.key !== source.key
      ? tab.key
      : "";
  const list = strip.value;
  if (list) {
    const bounds = list.getBoundingClientRect();
    if (event.clientX < bounds.left + 16) list.scrollLeft -= 16;
    else if (event.clientX > bounds.right - 16) list.scrollLeft += 16;
  }
}
function end(event: PointerEvent) {
  if (!dragging || event.pointerId !== dragging.id) return;
  if (event.type === "pointerup" && !props.locked && over.value)
    emit("reorder", dragging.key, over.value);
  dragging = null;
  over.value = "";
}
function activate(event: MouseEvent, tab: EditorTab) {
  if (!props.locked && (!event.detail || !suppressClick)) emit("activate", tab);
  suppressClick = false;
}
</script>

<template>
  <div v-if="tabs.length || canReopen" class="doc-tab-strip">
    <div ref="strip" class="doc-tabs" role="tablist" aria-label="已打开文档">
      <div
        v-for="tab in tabs"
        :key="tab.key"
        :data-key="tab.key"
        class="doc-tab-item"
        :class="{ active: tab.active, 'drag-target': over === tab.key }"
        @mousedown.middle.prevent
        @auxclick.middle.prevent="!locked && emit('close', tab)"
        @contextmenu.prevent="showMenu($event, tab)"
        @keydown.shift.f10.prevent="showMenu($event, tab)"
      >
        <button
          type="button"
          role="tab"
          class="doc-tab"
          :class="{ active: tab.active }"
          :aria-selected="tab.active"
          :aria-label="tabDescription(tab)"
          :title="tabDescription(tab)"
          @pointerdown="start($event, tab)"
          @pointermove="move"
          @pointerup="end"
          @lostpointercapture="end"
          @pointercancel="end"
          @click="activate($event, tab)"
        >
          <AppIcon v-if="tab.tabPinned" name="pin" :size="12" aria-label="已固定" />
          <span v-if="tab.dirty" class="doc-tab-dot" />
          <span v-if="contexts.has(tab.key)" class="doc-tab-context"
            >{{ contexts.get(tab.key) }} /</span
          >
          <span class="doc-tab-label">{{ tab.label }}</span>
          <span
            v-if="tab.workspaceName && (mixedSources || tab.kind === 'external')"
            class="doc-tab-ws"
            >{{ workspaceLabels.get(tab.workspaceName) }}</span
          >
        </button>
        <button
          type="button"
          class="doc-tab-close"
          :aria-label="closeLabel(tab)"
          :title="`关闭 ${tabDescription(tab)}`"
          :disabled="locked"
          @click="emit('close', tab)"
        >
          <AppIcon name="x" :size="14" />
        </button>
      </div>
    </div>
    <button
      v-if="canReopen"
      class="icon-btn doc-tab-reopen"
      type="button"
      aria-label="重开标签"
      title="重新打开关闭的标签（Ctrl+Shift+T）"
      :disabled="!canReopen || locked"
      @click="emit('reopen')"
    >
      <AppIcon name="reopen" :size="15" />
    </button>
    <slot />
    <ContextActions
      v-if="menu && target && !locked"
      :point="menu"
      label="标签操作"
      @close="menu = undefined"
    >
      <template v-if="target.kind === 'workspace'">
        <button role="menuitem" @click="act('pin')">
          {{ target.tabPinned ? "取消固定标签" : "固定标签" }}
        </button>
        <button role="menuitem" :disabled="!current" @click="act('locate')">在文件树中定位</button>
        <button role="menuitem" :disabled="!current" @click="act('reveal')">
          在资源管理器中显示
        </button>
        <button role="menuitem" :disabled="!current" @click="act('reader')">在独立窗口查看</button>
        <button
          role="menuitem"
          :disabled="!current || target.active || !tabs.some((t) => t.active)"
          @click="act('compare')"
        >
          与当前笔记对照阅读
        </button>
        <hr />
        <button
          role="menuitem"
          :disabled="!targets.some((t) => t.key !== target?.key)"
          @click="act('closeOthers')"
        >
          关闭其他未固定标签
        </button>
        <button role="menuitem" :disabled="!hasRight" @click="act('closeRight')">
          关闭右侧未固定标签
        </button>
        <button role="menuitem" :disabled="!targets.length" @click="act('closeAll')">
          关闭全部未固定标签
        </button>
      </template>
      <button role="menuitem" @click="act('close')">关闭标签</button>
      <button role="menuitem" :disabled="!canReopen" @click="act('reopen')">
        重开已关闭的标签
      </button>
    </ContextActions>
  </div>
</template>

<style scoped>
.doc-tab-strip {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  padding: 0 9px 0 12px;
  min-width: 0;
  min-height: 39px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.doc-tabs {
  display: flex;
  align-self: stretch;
  padding-top: 5px;
  flex: 1;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}

.doc-tab-reopen {
  flex-shrink: 0;
  align-self: center;
  white-space: nowrap;
}

.doc-tab {
  touch-action: pan-y;
}
.doc-tab-item {
  display: inline-flex;
  align-items: center;
  max-width: 220px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 7px 7px 0 0;
  background: transparent;
  color: var(--color-text-muted);
}

.doc-tab,
.doc-tab-close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.doc-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  padding: 5px 5px 5px 10px;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
}

.doc-tab-close {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  margin-right: 3px;
  padding: 0;
  border-radius: 4px;
}

.doc-tab-close:hover:not(:disabled) {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.doc-tab-close:disabled {
  opacity: 0.5;
  cursor: default;
}

.doc-tab-item.active {
  border-color: var(--color-border);
  background: var(--color-surface);
  box-shadow: inset 0 2px var(--color-accent);
  color: var(--color-text);
}

.doc-tab-item.drag-target {
  box-shadow: inset 0 -3px var(--color-accent);
}

.doc-tab-item:has(.doc-tab-context):has(.doc-tab-ws) {
  max-width: 288px;
}

.doc-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.doc-tab-context {
  color: var(--color-text-muted);
  font-size: 11px;
  max-width: min(50%, 88px);
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
}

.doc-tab-ws {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 999px;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  background: var(--color-accent-soft);
  font-size: 11px;
}

.doc-tab-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-warning);
}
</style>

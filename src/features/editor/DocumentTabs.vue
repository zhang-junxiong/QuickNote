<script setup lang="ts">
import { computed } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import type { EditorTab } from "./use-editor-document-tabs";

const props = defineProps<{ tabs: readonly EditorTab[]; canReopen: boolean; locked: boolean }>();
const mixedSources = computed(() => new Set(props.tabs.map((tab) => tab.workspaceId)).size > 1);
const emit = defineEmits<{
  activate: [tab: EditorTab];
  close: [tab: EditorTab];
  reopen: [];
}>();
</script>

<template>
  <div v-if="tabs.length || canReopen" class="doc-tab-strip">
    <div class="doc-tabs" role="tablist" aria-label="已打开文档">
      <div v-for="tab in tabs" :key="tab.key" class="doc-tab-item" :class="{ active: tab.active }">
        <button
          type="button"
          role="tab"
          class="doc-tab"
          :class="{ active: tab.active }"
          :aria-selected="tab.active"
          :title="
            [tab.workspaceName, tab.relativePath ?? tab.absolutePath ?? tab.label]
              .filter(Boolean)
              .join(' · ')
          "
          @click="emit('activate', tab)"
        >
          <span v-if="tab.dirty" class="doc-tab-dot" />
          <span class="doc-tab-label">{{ tab.label }}</span>
          <span
            v-if="tab.workspaceName && (mixedSources || tab.kind === 'external')"
            class="doc-tab-ws"
            >{{ tab.workspaceName }}</span
          >
        </button>
        <button
          type="button"
          class="doc-tab-close"
          :aria-label="`关闭 ${tab.label}`"
          :title="`关闭 ${tab.label}`"
          :disabled="locked"
          @click="emit('close', tab)"
        >
          <span aria-hidden="true">×</span>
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
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  margin-right: 3px;
  padding: 0;
  border-radius: 4px;
  font: 16px / 1 sans-serif;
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
  color: var(--color-text);
}

.doc-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.doc-tab-ws {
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

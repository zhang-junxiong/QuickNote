<script setup lang="ts">
import { computed } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteSummary } from "@/types/api";

const props = withDefaults(defineProps<{ note: NoteSummary; depth?: number }>(), { depth: 0 });
const emit = defineEmits<{ "open-note": [path: string] }>();
const workspace = useWorkspaceStore();
const active = computed(() => workspace.selectedPath === props.note.relativePath);
const name = computed(() => props.note.relativePath.split("/").pop() ?? props.note.relativePath);
</script>

<template>
  <button
    class="tree-note"
    aria-keyshortcuts="F2 Shift+F10 Delete"
    draggable="false"
    type="button"
    :class="{ active }"
    :style="{ '--tree-depth': depth }"
    :title="note.relativePath"
    :aria-pressed="active"
    :aria-current="active ? 'true' : undefined"
    @click="emit('open-note', note.relativePath)"
  >
    <AppIcon name="file" :size="15" />
    <span class="tree-note-name">{{ name }}</span>
  </button>
</template>

<style scoped>
.tree-note {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  padding: 6px 5px;
  padding-left: clamp(29px, 29px + var(--tree-depth) * 12px, 100% - 80px);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.tree-note:hover {
  background: var(--color-surface);
  color: var(--color-text);
}

.tree-note.active {
  background: var(--color-accent-soft);
  box-shadow: inset 3px 0 var(--color-accent);
  color: var(--color-accent);
  font-weight: 600;
}

.tree-note:focus-visible {
  outline-offset: -2px;
}

.tree-note :deep(svg) {
  flex-shrink: 0;
}

.tree-note-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

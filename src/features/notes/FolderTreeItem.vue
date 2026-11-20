<script setup lang="ts">
import { computed, ref } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";

const props = withDefaults(defineProps<{ node: FolderNode; depth?: number }>(), {
  depth: 0,
});

const workspace = useWorkspaceStore();
const expanded = ref(props.depth < 1);

const active = computed(
  () => workspace.viewMode === "folder" && workspace.selectedFolder === props.node.path,
);
const hasChildren = computed(() => props.node.children.length > 0);
const indent = computed(() => `${10 + props.depth * 12}px`);

function toggle(event: MouseEvent) {
  event.stopPropagation();
  expanded.value = !expanded.value;
}

function select() {
  workspace.selectFolder(props.node.path);
  if (hasChildren.value) expanded.value = true;
}
</script>

<template>
  <div class="folder-node">
    <div class="folder-row" :class="{ active }" :style="{ paddingLeft: indent }" @click="select">
      <button
        v-if="hasChildren"
        class="chevron"
        type="button"
        :aria-label="expanded ? '收起文件夹' : '展开文件夹'"
        :class="{ expanded }"
        @click="toggle"
      >
        <AppIcon name="chevron" :size="12" />
      </button>
      <span v-else class="chevron-placeholder" />
      <AppIcon name="folder" :size="15" />
      <span class="folder-name" :title="node.path">{{ node.name }}</span>
    </div>
    <div v-if="hasChildren && expanded" class="folder-children">
      <FolderTreeItem
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
      />
    </div>
  </div>
</template>

<style scoped>
.folder-node {
  min-width: 0;
}

.folder-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px 6px 10px;
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font-size: 12px;
  cursor: pointer;
}

.folder-row:hover {
  background: var(--color-surface);
  color: var(--color-text);
}

.folder-row.active {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.folder-row :deep(svg) {
  flex-shrink: 0;
}

.chevron,
.chevron-placeholder {
  display: inline-grid;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  place-items: center;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.chevron {
  padding: 0;
}

.chevron.expanded :deep(svg) {
  transform: rotate(90deg);
}

.folder-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

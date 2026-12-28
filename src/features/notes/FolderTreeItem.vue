<script setup lang="ts">
import { computed, ref, watch } from "vue";
import OrganizeDialog from "./OrganizeDialog.vue";
import NoteTreeItem from "./NoteTreeItem.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";
import type { NoteSummary } from "@/types/api";

const props = withDefaults(
  defineProps<{
    node: FolderNode;
    revealRequest: number;
    depth?: number;
    flatExpanded?: boolean;
    expansion?: { all: boolean };
    revealPath?: string;
    notesByFolder?: ReadonlyMap<string, readonly NoteSummary[]>;
  }>(),
  {
    depth: 0,
    flatExpanded: undefined,
    notesByFolder: () => new Map(),
  },
);
const emit = defineEmits<{
  toggle: [expanded: boolean];
  rename: [];
  "create-child": [parent: string];
  "select-folder": [];
  "open-note": [path: string];
}>();

const workspace = useWorkspaceStore();
const renaming = ref(false);
const localExpanded = ref(props.expansion?.all ?? props.depth < 1);
const expanded = computed({
  get: () => props.flatExpanded ?? localExpanded.value,
  set: (value: boolean) => {
    if (props.flatExpanded === undefined) localExpanded.value = value;
    else emit("toggle", value);
  },
});

const active = computed(
  () => workspace.viewMode === "folder" && workspace.selectedFolder === props.node.path,
);
const notes = computed(() => props.notesByFolder.get(props.node.path) ?? []);
const hasChildren = computed(() => props.node.children.length > 0 || notes.value.length > 0);

watch(
  () => props.expansion,
  (request) => {
    if (request && props.flatExpanded === undefined) expanded.value = request.all;
  },
);
watch(
  [() => workspace.selectedFolder, () => workspace.selectedPath, () => props.revealRequest],
  ([folder, path]) => {
    if (props.flatExpanded !== undefined) return;
    const prefix = props.node.path + "/";
    if (
      folder?.startsWith(prefix) ||
      path?.startsWith(prefix) ||
      props.revealPath?.startsWith(prefix)
    )
      expanded.value = true;
  },
  { immediate: true },
);

function select() {
  workspace.selectFolder(props.node.path);
  if (hasChildren.value) expanded.value = true;
  emit("select-folder");
}
</script>

<template>
  <div class="folder-node">
    <div class="folder-row" :class="{ active }" :style="{ '--tree-depth': depth }">
      <button
        v-if="hasChildren"
        class="chevron"
        type="button"
        :aria-label="expanded ? '收起文件夹' : '展开文件夹'"
        :aria-description="node.path"
        :class="{ expanded }"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <AppIcon name="chevron" :size="14" />
      </button>
      <span v-else class="chevron-placeholder" />
      <button
        class="folder-select"
        draggable="false"
        aria-keyshortcuts="F2 Shift+F10 Delete"
        type="button"
        :title="node.path"
        :aria-pressed="active"
        @click="select"
      >
        <AppIcon :name="hasChildren && expanded ? 'folder-open' : 'folder'" :size="15" />
        <span class="folder-name">{{ node.name }}</span>
      </button>
      <button
        class="folder-add"
        type="button"
        :title="'重命名文件夹 ' + node.path"
        :aria-label="'重命名文件夹 ' + node.path"
        @click="flatExpanded === undefined ? (renaming = true) : emit('rename')"
      >
        <AppIcon name="edit" :size="14" />
      </button>
      <button
        class="folder-add"
        type="button"
        title="新建子文件夹"
        :aria-label="`在 ${node.path} 下新建子文件夹`"
        @click="emit('create-child', node.path)"
      >
        <AppIcon name="folder-plus" :size="15" />
      </button>
    </div>
    <OrganizeDialog
      v-if="renaming"
      :request="{ mode: 'folder', paths: [node.path] }"
      @close="renaming = false"
    />
    <div v-if="flatExpanded === undefined && hasChildren && expanded" class="folder-children">
      <FolderTreeItem
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :reveal-request="revealRequest"
        :reveal-path="revealPath"
        :expansion="expansion"
        :depth="depth + 1"
        :notes-by-folder="notesByFolder"
        @create-child="emit('create-child', $event)"
        @select-folder="emit('select-folder')"
        @open-note="emit('open-note', $event)"
      />
      <NoteTreeItem
        v-for="note in notes"
        :key="note.relativePath"
        :note="note"
        :depth="depth + 1"
        @open-note="emit('open-note', $event)"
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
  gap: 1px;
  /* Keep room for the three 24px controls, icon and name in a narrow tree. */
  padding: 1px 1px 1px clamp(0px, 4px + var(--tree-depth) * 12px, 100% - 126px);
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font-size: 13px;
}

.folder-row:hover,
.folder-row.active {
  background: var(--color-surface);
  color: var(--color-text);
}

.folder-row.active {
  font-weight: 600;
}

.folder-row button:focus-visible {
  outline-offset: -2px;
}

.folder-row :deep(svg) {
  flex-shrink: 0;
}

.folder-select,
.folder-add {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.folder-select {
  flex: 1;
  padding: 5px 0;
  text-align: left;
}

.folder-add {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  justify-content: center;
  padding: 0;
  opacity: 0;
}

.folder-row:hover .folder-add,
.folder-row:focus-within .folder-add,
.folder-row.active .folder-add {
  opacity: 1;
}

.folder-add:hover,
.chevron:hover {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.chevron,
.chevron-placeholder {
  display: inline-grid;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  place-items: center;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
}

.chevron {
  padding: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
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

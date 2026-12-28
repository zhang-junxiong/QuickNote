<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import type { FolderNode } from "@/stores/workspace";
import { useWorkspaceStore } from "@/stores/workspace";
import type { NoteSummary } from "@/types/api";
import FolderTreeItem from "./FolderTreeItem.vue";
import NoteTreeItem from "./NoteTreeItem.vue";
import { useRowWindow } from "./row-window";

const props = defineProps<{
  host: HTMLElement | null;
  hidden: boolean;
  groups: ReadonlyMap<string, readonly NoteSummary[]>;
  expansion?: { all: boolean };
}>();
const emit = defineEmits<{
  "open-note": [path: string];
  "select-folder": [];
  "create-child": [path: string];
  rename: [path: string];
}>();
const workspace = useWorkspaceStore();
const toggles = reactive(new Map<string, boolean>());
const userDefault = ref<boolean>();
watch(
  () => props.expansion,
  (request) => {
    toggles.clear();
    userDefault.value = request?.all;
  },
  { immediate: true },
);
type Row =
  | { key: string; depth: number; folder: FolderNode; expanded: boolean }
  | { key: string; depth: number; note: NoteSummary };
const tree = computed(() => {
  const rows: Row[] = [];
  const byPath = new Map<string, number>();
  const add = (row: Row) => {
    byPath.set(row.key, rows.length);
    rows.push(row);
  };
  const walk = (nodes: readonly FolderNode[], parent: string, depth: number) => {
    for (const node of nodes) {
      const expanded = toggles.get(node.path) ?? userDefault.value ?? depth === 0;
      add({ key: node.path, folder: node, depth, expanded });
      if (expanded) walk(node.children, node.path, depth + 1);
    }
    for (const note of props.groups.get(parent) ?? []) add({ key: note.relativePath, note, depth });
  };
  if (!props.hidden) walk(workspace.folderTree, "", 0);
  return { rows, byPath };
});
const { indices, extent, style, reveal, onKey } = useRowWindow(
  computed(() => props.host),
  () => tree.value.rows.length,
  34,
  ":is(.folder-select,.tree-note)",
);
const visible = computed(() =>
  indices.value.map((index) => ({ index, row: tree.value.rows[index]! })),
);
function expandAncestors(path: string) {
  let prefix = "";
  for (const part of path.split("/").slice(0, -1)) {
    prefix = prefix ? prefix + "/" + part : part;
    toggles.set(prefix, true);
  }
}
watch(
  () => workspace.selectedFolder,
  (path) => {
    if (path) expandAncestors(path);
  },
  { immediate: true },
);
async function locate(path: string) {
  expandAncestors(path);
  await nextTick();
  const index = tree.value.byPath.get(path);
  if (index !== undefined) await reveal(index);
}
defineExpose({ locate });
</script>
<template>
  <div role="list" aria-label="文件夹和笔记" :style="extent" @keydown="onKey">
    <div
      v-for="{ row, index } in visible"
      :key="row.key"
      :data-index="index"
      :style="style(index)"
      role="listitem"
      :aria-setsize="tree.rows.length"
      :aria-posinset="index + 1"
    >
      <FolderTreeItem
        v-if="'folder' in row"
        :node="row.folder"
        :depth="row.depth"
        :flat-expanded="row.expanded"
        :notes-by-folder="groups"
        :reveal-request="0"
        @toggle="toggles.set(row.key, $event)"
        @rename="emit('rename', row.key)"
        @create-child="emit('create-child', $event)"
        @select-folder="emit('select-folder')"
      />
      <NoteTreeItem
        v-else
        :note="row.note"
        :depth="row.depth"
        @open-note="emit('open-note', $event)"
      />
    </div>
  </div>
</template>

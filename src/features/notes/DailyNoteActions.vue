<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { normalizeApiError } from "@/services/ipc";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import {
  dailyPreferences,
  dailyTarget,
  defaultDailyPreferences,
  openDaily,
  saveDailyPreferences,
} from "./daily-note";
const props = defineProps<{ finishEditing: () => boolean }>();
const emit = defineEmits<{ reveal: [path: string] }>();
const workspace = useWorkspaceStore(),
  session = useNoteSessionStore(),
  toast = useToastStore();
const pref = ref({ ...defaultDailyPreferences });
const setup = ref(false);
const busy = ref(false);
const previewDate = ref("");
const folders = computed(() =>
  (workspace.scan?.entries ?? []).filter((item) => item.isDir).map((item) => item.relativePath),
);
const dailyPath = computed(() =>
  [workspace.root?.replace(/[\\/]+$/, ""), pref.value.folder, `${previewDate.value}.md`]
    .filter(Boolean)
    .join("\\")
    .replaceAll("/", "\\"),
);
watch(
  () => [workspace.currentWorkspaceId, workspace.root],
  () => {
    setup.value = false;
  },
);
function settings() {
  if (!workspace.currentWorkspaceId || !props.finishEditing()) return;
  pref.value = dailyPreferences(workspace.currentWorkspaceId);
  previewDate.value = dailyTarget(new Date()).date;
  setup.value = true;
}
function save() {
  if (!workspace.currentWorkspaceId) return;
  try {
    saveDailyPreferences(workspace.currentWorkspaceId, pref.value);
    setup.value = false;
  } catch (e) {
    toast.error(normalizeApiError(e).message);
  }
}
async function openToday() {
  const id = workspace.currentWorkspaceId,
    root = workspace.root;
  if (!id || !root || busy.value || session.exitLocked || !props.finishEditing()) return;
  busy.value = true;
  const current = () => workspace.currentWorkspaceId === id && workspace.root === root;
  try {
    const doc = await openDaily(id, root, dailyPreferences(id).folder, dailyTarget(new Date()));
    if (!current() || session.exitLocked) return;
    await workspace.refreshNotes();
    if (!current() || !(await session.open(doc.relativePath, id)))
      throw new Error(session.saveError?.message ?? "无法打开今日笔记");
    if (
      current() &&
      session.path === doc.relativePath &&
      session.workspaceId === id &&
      session.workspaceRoot === root
    ) {
      workspace.selectNote(doc.relativePath);
      emit("reveal", doc.relativePath);
    }
  } catch (e) {
    toast.error(normalizeApiError(e).message);
  } finally {
    busy.value = false;
  }
}
defineExpose({ openToday, settings });
</script>
<template>
  <BaseDialog :open="setup" title="每日笔记设置" @close="setup = false">
    <label class="pref"
      >每日笔记保存到
      <select v-model="pref.folder" aria-describedby="daily-note-path">
        <option value="">工作区文件夹（根目录）</option>
        <option v-if="pref.folder && !folders.includes(pref.folder)" :value="pref.folder">
          {{ pref.folder }}（尚未找到）
        </option>
        <option v-for="folder in folders" :key="folder" :value="folder">{{ folder }}</option>
      </select>
    </label>
    <p id="daily-note-path" class="daily-path">
      今日笔记的完整路径
      <span>{{ dailyPath }}</span>
    </p>
    <label
      ><input v-model="pref.capture" type="checkbox" />快速记录追加到当日笔记，附上记录时间</label
    >
    <template #footer><button class="btn btn-primary" @click="save">保存</button></template>
  </BaseDialog>
</template>
<style scoped>
.pref {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}
.pref select {
  padding: 7px;
  color: inherit;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 6px;
}
.daily-path {
  margin: 0 0 16px;
  color: var(--color-text-muted);
  font-size: 13px;
}
.daily-path span {
  display: block;
  margin-top: 4px;
  color: var(--color-text);
  overflow-wrap: anywhere;
  user-select: text;
}
</style>

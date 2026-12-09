<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { noteService } from "@/services/note.service";
import { normalizeApiError } from "@/services/ipc";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import {
  completeTask,
  incompleteTasks,
  matchesTask,
  taskIsCurrent,
  readSavedTaskFilters,
  saveTaskFilters,
  type TaskFilter,
  type WorkspaceTask,
} from "./workspace-tasks";

const props = defineProps<{ target: { id: string; root: string }; finishEditing: () => boolean }>();
const emit = defineEmits<{ close: []; reveal: [path: string, position: number] }>();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const tasks = shallowRef<WorkspaceTask[]>([]);
const filter = ref<TaskFilter>({ folder: "*", query: "" });
const saved = ref(readSavedTaskFilters(props.target.id));
const message = ref("");
const scanning = ref(false);
const editing = ref(false);
let scan = 0;
function current() {
  return workspace.currentWorkspaceId === props.target.id && workspace.root === props.target.root;
}
watch(current, (value) => {
  if (!value) emit("close");
});
const folders = computed(() =>
  Array.from(
    new Set(
      tasks.value.flatMap((t) => {
        const parts = t.folder.split("/");
        return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
      }),
    ),
  ).sort(),
);
const groups = computed(() => {
  const map = new Map<string, WorkspaceTask[]>();
  for (const task of tasks.value) {
    if (!matchesTask(task, filter.value)) continue;
    if (!map.has(task.folder)) map.set(task.folder, []);
    map.get(task.folder)!.push(task);
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b));
});
async function refresh() {
  const generation = ++scan;
  scanning.value = true;
  message.value = "";
  let failed = 0;
  const result: WorkspaceTask[] = [];
  try {
    const notes = await noteService.list(props.target.id);
    for (const note of notes) {
      if (generation !== scan || !current()) return;
      try {
        const dirty = session.openSessions.some(
          (tab) =>
            tab.workspaceId === props.target.id && tab.path === note.relativePath && tab.dirty,
        );
        const draft = dirty
          ? session.bufferedMarkdownFor(note.relativePath, props.target.id, props.target.root)
          : null;
        if (draft !== null) result.push(...incompleteTasks(note.relativePath, draft));
        else {
          const doc = await noteService.read(note.relativePath, props.target.id);
          result.push(...incompleteTasks(note.relativePath, doc.content, doc.revision));
        }
      } catch {
        failed++;
      }
    }
    if (generation !== scan || !current()) return;
    tasks.value = result;
    if (failed) message.value = failed + " 篇笔记读取失败，可以刷新重试。";
  } catch (error) {
    message.value = normalizeApiError(error).message;
  } finally {
    if (generation === scan) scanning.value = false;
  }
}
onMounted(refresh);
onBeforeUnmount(() => {
  scan++;
});
function persist(filters: TaskFilter[]) {
  try {
    saveTaskFilters(props.target.id, filters);
    saved.value = filters;
  } catch {
    message.value = "当前设备未能保存筛选条件";
  }
}
function remember() {
  const value = { folder: filter.value.folder, query: filter.value.query.trim() };
  if (!saved.value.some((f) => f.folder === value.folder && f.query === value.query))
    persist([...saved.value, value]);
}
async function activate(task: WorkspaceTask, check: boolean) {
  if (editing.value || scanning.value || !current() || !props.finishEditing() || session.exitLocked)
    return;
  editing.value = true;
  message.value = "";
  try {
    if (!(await session.open(task.path, props.target.id)))
      throw new Error(session.saveError?.message ?? "无法打开任务来源");
    if (
      !current() ||
      session.path !== task.path ||
      session.workspaceRoot !== props.target.root ||
      session.workspaceId !== props.target.id
    )
      return;
    const revision = session.dirty ? null : session.baseRevision;
    if (!taskIsCurrent(task, session.content, revision))
      throw new Error("任务来源已变化，请刷新后重新选择");
    workspace.selectNote(task.path);
    if (check) {
      if (session.conflict || session.exitLocked || session.moveLocked || session.recoveryDraft)
        throw new Error("请先在原笔记中处理冲突或恢复草稿");
      session.updateContent(completeTask(task, session.content, revision));
      if (!(await session.flushUntilClean()))
        throw new Error(session.saveError?.message ?? "保存失败，请检查原笔记");
      if (current()) await refresh();
    } else {
      emit(
        "reveal",
        task.path,
        session.content.slice(0, task.marker).replace(/\r\n?/g, "\n").length,
      );
      emit("close");
    }
  } catch (error) {
    message.value = normalizeApiError(error).message;
  } finally {
    editing.value = false;
  }
}
</script>
<template>
  <BaseDialog open title="工作区待办" width="620px" :dismissible="!editing" @close="emit('close')">
    <div class="task-controls">
      <input v-model="filter.query" aria-label="筛选任务" placeholder="搜索任务或笔记名" />
      <select v-model="filter.folder" aria-label="任务文件夹">
        <option value="*">全部文件夹</option>
        <option v-for="folder in folders" :key="folder" :value="folder">
          {{ folder || "工作区根目录" }}
        </option>
      </select>
      <button type="button" class="btn" @click="remember">保存筛选</button>
      <button type="button" class="btn" :disabled="scanning || editing" @click="refresh">
        刷新
      </button>
    </div>
    <div v-if="saved.length" class="task-controls saved">
      <span v-for="(item, index) in saved" :key="JSON.stringify(item)">
        <button class="btn btn-ghost" @click="filter = { ...item }">
          {{ item.folder === "*" ? "全部文件夹" : item.folder || "根目录"
          }}{{ item.query ? " · " + item.query : "" }}
        </button>
        <button
          class="btn btn-ghost"
          aria-label="移除已存筛选"
          @click="persist(saved.filter((_, i) => i !== index))"
        >
          ×
        </button>
      </span>
    </div>
    <p v-if="message" role="alert">{{ message }}</p>
    <span v-if="scanning" role="status">正在读取工作区任务…</span>
    <p v-else-if="!groups.length">没有匹配的未完成任务。</p>
    <div v-else class="task-results">
      <section v-for="[folder, items] in groups" :key="folder">
        <h3>{{ folder || "工作区根目录" }}</h3>
        <div v-for="task in items" :key="task.path + ':' + task.marker" class="task-row">
          <button
            class="task-check"
            :disabled="editing"
            :aria-label="'完成任务：' + task.label"
            title="标为完成"
            @click="activate(task, true)"
          >
            ☐
          </button>
          <button class="task-link" :disabled="editing" @click="activate(task, false)">
            {{ task.label }}<small>{{ task.path }} · 第 {{ task.line }} 行</small>
          </button>
        </div>
      </section>
    </div>
  </BaseDialog>
</template>
<style scoped>
.task-controls,
.task-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.task-controls input {
  flex: 1;
  min-width: 8em;
}
.task-controls input,
.task-controls select {
  padding: 6px;
  color: inherit;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 6px;
}
.saved {
  margin-top: 8px;
}
.task-results {
  max-height: 54vh;
  overflow: auto;
}
.task-row {
  flex-wrap: nowrap;
  align-items: flex-start;
  margin: 6px 0;
}
.task-link,
.task-check {
  background: none;
  color: inherit;
  border: 0;
  cursor: pointer;
  text-align: left;
}
.task-link {
  overflow-wrap: anywhere;
}
small {
  display: block;
  opacity: 0.7;
}
</style>

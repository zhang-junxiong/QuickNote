<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import { normalizeApiError } from "@/services/ipc";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import {
  incomingNotes,
  planOrganization,
  readOrganization,
  type OrganizeRequest,
  type OrganizeSnapshot,
  type OrganizePlan,
} from "./organization";

const props = defineProps<{ request: OrganizeRequest }>();
const emit = defineEmits<{ close: []; completed: [] }>();
const workspace = useWorkspaceStore(),
  session = useNoteSessionStore();
const scope = {
  workspaceId: workspace.currentWorkspaceId ?? "",
  expectedWorkspaceRoot: workspace.root ?? "",
};
const current = () =>
  live &&
  workspace.currentWorkspaceId === scope.workspaceId &&
  workspace.root === scope.expectedWorkspaceRoot;
let live = true;
watch([() => workspace.currentWorkspaceId, () => workspace.root], () => emit("close"));
onBeforeUnmount(() => {
  live = false;
});
const toast = useToastStore();
const folders = computed(() => {
  const collect = (nodes: typeof workspace.folderTree): string[] =>
    nodes.flatMap((n) => [n.path, ...collect(n.children)]);
  return snapshot.value?.folders ?? collect(workspace.folderTree);
});
const first = props.request.paths[0] ?? "";
const isMove = props.request.mode === "move" || props.request.mode === "moveFolder";
const target = ref(
  isMove
    ? (props.request.target ?? first.split("/").slice(0, -1).join("/"))
    : (first.split("/").at(-1) ?? ""),
);
const snapshot = shallowRef<OrganizeSnapshot>();
const plan = shallowRef<OrganizePlan>();
const loading = ref(false),
  submitting = ref(false),
  error = ref("");
const title = {
  links: "反向链接",
  move: "移动笔记",
  rename: "重命名笔记",
  folder: "重命名文件夹",
  moveFolder: "移动文件夹",
}[props.request.mode];
const backlinks = computed(() =>
  props.request.mode === "links" && snapshot.value ? incomingNotes(snapshot.value, first) : [],
);
const editPreviews = computed(() => {
  if (!snapshot.value || !plan.value) return [];
  const sources = new Map(snapshot.value.notes.map((n) => [n.relativePath, n.content]));
  return plan.value.edits.map((edit) => {
    const before = (sources.get(edit.from) ?? "").split("\n");
    const after = edit.content.split("\n");
    const lines = after.flatMap((line, i) =>
      line === before[i] ? [] : [{ line: i + 1, before: before[i] ?? "", after: line }],
    );
    return { path: edit.from, lines };
  });
});
function message(e: unknown) {
  return e instanceof Error ? e.message : normalizeApiError(e).message;
}
async function load(preview = false) {
  if (loading.value || submitting.value || !current()) return;
  loading.value = true;
  error.value = "";
  plan.value = undefined;
  try {
    if (preview && !flushActiveTableEdit()) throw new Error("请先完成当前表格输入");
    const value = await readOrganization(scope);
    if (!current()) return;
    snapshot.value = session.previewBufferedOrganization(scope, value);
    if (preview) plan.value = planOrganization(snapshot.value, props.request, target.value);
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  if (props.request.mode === "links") void load();
  else if (isMove && props.request.target !== undefined) void load(true);
});
async function confirm() {
  if (!current() || submitting.value || !snapshot.value || !plan.value) return;
  submitting.value = true;
  error.value = "";
  try {
    await session.commitOrganization(scope, snapshot.value, plan.value);
    toast.success(title + "已完成");
    emit("completed");
    emit("close");
  } catch (e) {
    error.value = message(e);
    plan.value = undefined;
  } finally {
    submitting.value = false;
  }
}
async function openSource(path: string) {
  if (!current()) return;
  if (await session.open(path, scope.workspaceId)) {
    workspace.selectNote(path);
    emit("close");
  }
}
</script>
<template>
  <BaseDialog
    :open="true"
    :title="title"
    width="540px"
    :dismissible="!submitting"
    @close="emit('close')"
  >
    <p class="path">{{ request.paths.join("、") }}</p>
    <template v-if="request.mode === 'links'">
      <p v-if="loading" role="status">正在查找引用…</p>
      <p v-else-if="snapshot && !backlinks.length">没有其他笔记链接到这篇笔记。</p>
      <ul v-else class="paths">
        <li v-for="path in backlinks" :key="path">
          <button class="btn" @click="openSource(path)">{{ path }}</button>
        </li>
      </ul>
    </template>
    <template v-else>
      <label
        >{{ isMove ? "目标文件夹" : "新名称" }}
        <select
          v-if="isMove"
          v-model="target"
          :disabled="loading || submitting"
          @change="plan = undefined"
        >
          <option value="">工作区根目录</option>
          <option
            v-for="folder in folders"
            :key="folder"
            :value="folder"
            :disabled="
              request.mode === 'moveFolder' && (folder === first || folder.startsWith(first + '/'))
            "
          >
            {{ folder }}
          </option>
        </select>
        <input
          v-else
          v-model="target"
          :disabled="submitting"
          @input="plan = undefined"
          @keydown.enter.prevent="load(true)"
        />
      </label>
      <div v-if="plan" class="preview">
        <p>将变更 {{ plan.moves.length }} 个位置</p>
        <ul>
          <li v-for="m in plan.moves" :key="m.from">{{ m.from }} → {{ m.to }}</li>
        </ul>
        <p>将更新 {{ plan.edits.length }} 篇笔记的内容</p>
        <details v-for="edit in editPreviews" :key="edit.path">
          <summary>{{ edit.path }}</summary>
          <div v-for="line in edit.lines" :key="line.line" class="change">
            <span>第 {{ line.line }} 行</span><del>{{ line.before }}</del
            ><ins>{{ line.after }}</ins>
          </div>
          <p v-if="!edit.lines.length">同时保存这篇笔记的编辑内容。</p>
        </details>
      </div>
    </template>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <template #footer>
      <button class="btn" type="button" :disabled="submitting" @click="emit('close')">
        {{ request.mode === "links" ? "关闭" : "取消" }}
      </button>
      <button
        v-if="request.mode !== 'links' && !plan"
        class="btn btn-primary"
        :disabled="loading"
        @click="load(true)"
      >
        预览变更
      </button>
      <button v-if="plan" class="btn btn-primary" :disabled="submitting" @click="confirm">
        确认应用
      </button>
    </template>
  </BaseDialog>
</template>
<style scoped>
.path,
.paths,
.preview {
  overflow-wrap: anywhere;
}
.path {
  color: var(--color-text-muted);
}
.preview,
.paths {
  max-height: 40vh;
  overflow: auto;
}
.change {
  display: grid;
  gap: 3px;
  padding: 6px 0;
  white-space: pre-wrap;
}
.change del {
  color: var(--color-danger);
}
.change ins {
  color: var(--color-text);
}
label {
  display: grid;
  gap: 5px;
}
input,
select {
  padding: 7px;
  border: 1px solid var(--color-border);
  border-radius: 5px;
  color: inherit;
  background: var(--color-surface);
}
.error {
  color: var(--color-danger);
}
</style>

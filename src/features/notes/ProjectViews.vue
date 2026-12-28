<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import { readProjectViews, writeProjectViews, type ProjectView } from "./project-views";
const emit = defineEmits<{ close: []; apply: [view: ProjectView] }>();
const workspace = useWorkspaceStore(),
  session = useNoteSessionStore();
const { currentWorkspaceId: id, root } = workspace;
const list = ref<ProjectView[]>([]);
const name = ref("");
const error = ref("");
const failed = ref(false);
const includeQuery = ref(false);
const deleting = ref("");
try {
  list.value = readProjectViews(id ?? "");
} catch {
  error.value = "本机项目视图无法读取，已停止覆盖。";
  failed.value = true;
}
watch([() => workspace.currentWorkspaceId, () => workspace.root], () => emit("close"));
const paths = computed(() =>
  session.openSessions.filter((t) => t.workspaceId === id).map((t) => t.path),
);
const known = computed(() => new Set(workspace.notes.map((n) => n.relativePath)));
const missing = (view: ProjectView) => view.paths.filter((p) => !known.value.has(p));
function commit(items: ProjectView[]) {
  if (!id || failed.value || workspace.currentWorkspaceId !== id || workspace.root !== root) return;
  try {
    writeProjectViews(id, items);
    list.value = items;
    error.value = "";
    deleting.value = "";
    name.value = "";
  } catch (e) {
    error.value = e instanceof Error ? e.message : "无法保存视图";
  }
}
function add() {
  const title = name.value.trim();
  if (!title || list.value.some((v) => v.name === title)) {
    error.value = "请输入不重复的视图名称。";
    return;
  }
  const active =
    session.workspaceId === id && session.path && paths.value.includes(session.path)
      ? session.path
      : "";
  commit([
    ...list.value,
    {
      name: title,
      paths: paths.value,
      active,
      folder: workspace.selectedFolder,
      query: includeQuery.value ? workspace.searchQuery : "",
      options: { ...workspace.searchOptions },
    },
  ]);
}
</script>
<template>
  <BaseDialog :open="true" title="项目视图" width="610px" @close="emit('close')">
    <div class="views">
      <span
        >记录本工作区当前的
        {{ paths.length }} 个标签和目录范围，仅保存在本机。打开时保留其他标签，不保存正文。</span
      >
      <form @submit.prevent="add">
        <input
          aria-label="视图名称"
          v-model="name"
          placeholder="例如：本周复测"
          maxlength="48"
          required
        />
        <button type="submit" class="btn btn-primary" :disabled="failed || paths.length > 48">
          保存当前视图
        </button>
      </form>
      <span v-if="paths.length > 48" role="alert"
        >每个视图最多 48 个标签，请减少标签后再保存。</span
      >
      <label v-if="workspace.viewMode === 'search' && workspace.searchQuery"
        ><input type="checkbox" v-model="includeQuery" />
        同时记住本机搜索条件（请勿包含敏感信息）</label
      >
      <span v-if="error" role="alert">{{ error }}</span>
      <article v-for="view in list" :key="view.name">
        <div>
          <strong>{{ view.name }}</strong>
          <div class="muted small">
            {{ view.folder || "全部笔记" }} · {{ view.paths.length }} 个标签
            {{ view.query ? "· " + view.query : "" }}
          </div>
          <details v-if="missing(view).length">
            <summary>已跳过 {{ missing(view).length }} 个缺失文件</summary>
            <div v-for="p in missing(view)" :key="p">{{ p }}</div>
          </details>
        </div>
        <div class="row wrap">
          <button
            type="button"
            class="btn"
            @click="emit('apply', view)"
            :disabled="session.exitLocked || session.loading"
          >
            打开视图
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            @click="
              deleting === view.name
                ? commit(list.filter((v) => v.name !== view.name))
                : (deleting = view.name)
            "
          >
            {{ deleting === view.name ? "确认移除视图" : "移除" }}
          </button>
        </div>
      </article>
    </div>
  </BaseDialog>
</template>
<style scoped>
.views {
  display: grid;
  gap: 12px;
  overflow-wrap: anywhere;
}
form,
article {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: space-between;
}
article {
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}
form input {
  flex: 1;
  min-width: 130px;
  padding: 7px 9px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
[role="alert"] {
  color: var(--color-danger);
}
</style>

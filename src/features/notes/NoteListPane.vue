<script setup lang="ts">
import { computed, ref } from "vue";
import { useAsyncAction } from "@/services/async-action";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import AppIcon from "@/components/ui/AppIcon.vue";

const workspace = useWorkspaceStore();
const toast = useToastStore();
const search = ref("");
const { pending, run } = useAsyncAction();

const filtered = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  if (!keyword) return workspace.notes;
  return workspace.notes.filter(
    (note) =>
      note.title.toLowerCase().includes(keyword) ||
      note.relativePath.toLowerCase().includes(keyword),
  );
});

function formatDate(iso: string | null): string {
  if (!iso) return "未知时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function chooseRoot() {
  const success = await workspace.chooseRoot();
  if (success) toast.success("已选择笔记根目录");
}

async function refresh() {
  await run(async () => {
    await workspace.refreshAll();
  });
}

async function open(relativePath: string) {
  await run(
    async () => {
      await workspace.openNote(relativePath);
    },
    { silentError: true },
  );
  if (workspace.error) toast.error(workspace.error.message);
}
</script>

<template>
  <section class="note-list-pane">
    <header class="pane-header">
      <div>
        <h2>Inbox</h2>
        <p class="muted">{{ workspace.notes.length }} 篇 Markdown 笔记</p>
      </div>
      <div class="pane-actions">
        <button
          class="icon-btn"
          :disabled="!workspace.configured || pending"
          title="刷新"
          @click="refresh"
        >
          <AppIcon name="refresh" />
        </button>
        <button class="icon-btn" disabled title="新建笔记（M2 实现）">
          <AppIcon name="plus" />
        </button>
      </div>
    </header>

    <div class="search-box">
      <AppIcon name="search" />
      <input v-model="search" type="search" placeholder="按标题筛选…" aria-label="按标题筛选" />
    </div>

    <div v-if="!workspace.configured" class="pane-empty">
      <AppIcon name="folder" class="empty-icon" />
      <h3>选择笔记根目录</h3>
      <p class="muted">
        QuickNote 使用普通 Markdown 文件作为正文来源。选择目录不会修改其中已有内容。
      </p>
      <button class="btn btn-primary" :disabled="pending" @click="chooseRoot">
        {{ pending ? "等待选择…" : "选择本地文件夹" }}
      </button>
    </div>

    <div v-else-if="workspace.notesLoading" class="skeleton-list" aria-label="加载中">
      <div v-for="index in 6" :key="index" class="skeleton-item" />
    </div>

    <div v-else-if="!filtered.length" class="pane-empty">
      <AppIcon name="file" class="empty-icon" />
      <h3>{{ search ? "没有匹配的笔记" : "目录中没有 Markdown 笔记" }}</h3>
      <p class="muted">新建笔记将在 M2 提供。</p>
    </div>

    <ul v-else class="note-list">
      <li v-for="note in filtered" :key="note.relativePath">
        <button
          class="note-item"
          :class="{ active: note.relativePath === workspace.selectedPath }"
          @click="open(note.relativePath)"
        >
          <span class="note-title">{{ note.title }}</span>
          <span class="note-meta">
            <span class="note-path">{{ note.relativePath }}</span>
            <span>{{ formatDate(note.modifiedAt) }} · {{ formatSize(note.size) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.note-list-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
  background: var(--color-surface);
}

.pane-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-4) var(--space-3);
  border-bottom: 1px solid var(--color-border);
}

.pane-header h2 {
  margin: 0;
  font-size: 15px;
}

.pane-header p {
  margin: 4px 0 0;
  font-size: 11px;
}

.pane-actions {
  display: flex;
  gap: 4px;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: var(--space-3);
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
}

.search-box input {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.pane-empty {
  margin: auto;
  max-width: 250px;
  padding: var(--space-5);
  text-align: center;
}

.empty-icon {
  width: 28px;
  height: 28px;
  color: var(--color-text-muted);
  opacity: 0.7;
}

.pane-empty h3 {
  margin: var(--space-3) 0 var(--space-2);
  font-size: 14px;
}

.pane-empty p {
  margin: 0 0 var(--space-4);
  font-size: 12px;
  line-height: 1.6;
}

.note-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0 var(--space-2) var(--space-3);
  list-style: none;
  overflow-y: auto;
}

.note-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 5px;
  padding: 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.note-item:hover {
  background: var(--color-surface-muted);
}

.note-item.active {
  background: var(--color-accent-soft);
}

.note-title {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 10px;
  color: var(--color-text-muted);
}

.note-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--space-3);
}

.skeleton-item {
  height: 58px;
  border-radius: var(--radius-sm);
  background: linear-gradient(
    90deg,
    var(--color-surface-muted),
    var(--color-border),
    var(--color-surface-muted)
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s linear infinite;
}

@keyframes shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}
</style>

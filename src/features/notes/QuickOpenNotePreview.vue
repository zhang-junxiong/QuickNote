<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import type { NoteSummary } from "@/types/api";
import { quickOpenExcerpt } from "./quick-open";

const props = defineProps<{
  note: NoteSummary;
  target: { workspaceId: string; root: string };
  draft: string | null;
}>();
const folder = computed(
  () => props.note.relativePath.split("/").slice(0, -1).join("/") || "工作区根目录",
);
const modified = computed(() => {
  const timestamp = Date.parse(props.note.modifiedAt ?? "");
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })
    : "未知";
});
const description = ref("");
const loading = ref(false);
watch(
  [
    () => props.target.workspaceId,
    () => props.target.root,
    () => props.note.relativePath,
    () => props.note.modifiedAt,
    () => props.draft,
  ],
  ([id, root, path, , draft], _, onCleanup) => {
    if (draft !== null) {
      loading.value = false;
      description.value = quickOpenExcerpt(draft) || "暂无正文预览";
      return;
    }
    description.value = "";
    loading.value = true;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const text = await noteService.previewPrefix(path, id, root);
        if (current) description.value = quickOpenExcerpt(text) || "暂无正文预览";
      } catch (error) {
        if (current) description.value = "无法预览 · " + normalizeApiError(error).message;
      } finally {
        if (current) loading.value = false;
      }
    }, 120);
    onCleanup(() => {
      current = false;
      window.clearTimeout(timer);
    });
  },
  { immediate: true },
);
</script>

<template>
  <section id="quick-open-preview" class="quick-open-preview" aria-label="选中笔记预览">
    <div class="preview-meta muted">
      <span :title="folder">{{ folder }}</span>
      <span>修改于 {{ modified }}</span>
      <span v-if="draft !== null">含未保存编辑</span>
    </div>
    <p aria-live="polite" :aria-busy="loading">{{ loading ? "正在读取预览…" : description }}</p>
  </section>
</template>

<style scoped>
.quick-open-preview {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-2);
  min-width: 0;
}
.preview-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.quick-open-preview p {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  line-height: 1.5;
  min-height: 3em;
  margin: var(--space-1) 0 0;
  overflow: hidden;
  overflow-wrap: anywhere;
}
</style>

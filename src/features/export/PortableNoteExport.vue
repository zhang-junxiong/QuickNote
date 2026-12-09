<script setup lang="ts">
import { computed, ref } from "vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import type { ExportNoteSnapshot } from "./export-note";
import { rebaseMovedNoteLinks } from "@/features/editor/markdown/rebase-note-links";
const props = defineProps<{ note: ExportNoteSnapshot; locked: boolean }>();
const emit = defineEmits<{ busy: [value: boolean]; done: [] }>();
type Preview = { notePath: string; attachments: string[]; unavailable: string[]; revision: string };
const preview = ref<Preview | null>(null);
const error = ref("");
const active = ref(false);
const toast = useToastStore();
const source = computed(() => {
  const note = props.note;
  const external = note.externalDocumentId;
  const path = external === undefined ? note.notePath : note.notePath.split(/[\\/]/).pop()!;
  return {
    notePath: note.notePath,
    markdown: note.markdown,
    rebased: rebaseMovedNoteLinks(note.markdown, path, "").content,
    ...(external === undefined
      ? { workspaceId: note.workspaceId, workspaceRoot: note.workspaceRoot }
      : { externalDocumentId: external }),
  };
});
async function run(save: boolean) {
  if (active.value || props.locked) return;
  active.value = true;
  emit("busy", true);
  error.value = "";
  try {
    if (save && preview.value) {
      const path = await invokeCommand<string | null>("portable_note_save", {
        source: source.value,
        revision: preview.value.revision,
      });
      if (path) {
        toast.success(`便携包已保存到 ${path}`);
        emit("done");
      }
    } else {
      preview.value = await invokeCommand<Preview>("portable_note_preview", {
        source: source.value,
      });
    }
  } catch (issue) {
    error.value = normalizeApiError(issue).message;
    preview.value = null;
  } finally {
    active.value = false;
    emit("busy", false);
  }
}
</script>
<template>
  <div class="portable-export">
    <button class="btn" type="button" :disabled="locked || active" @click="run(false)">
      预览 Markdown 便携包（ZIP）
    </button>
    <div v-if="preview">
      <p><strong>笔记</strong> {{ preview.notePath }}</p>
      <p class="muted">若保存到整库同步目录，ZIP 也会列入该目录的手动同步预览。</p>
      <details v-if="preview.attachments.length">
        <summary>随包附件（{{ preview.attachments.length }}）</summary>
        <ul>
          <li v-for="name in preview.attachments" :key="name">{{ name }}</li>
        </ul>
      </details>
      <div v-if="preview.unavailable.length" role="status">
        <p>以下链接的文件缺失、越界或类型不支持，导出后仍保留原链接。</p>
        <ul>
          <li v-for="name in preview.unavailable" :key="name">{{ name }}</li>
        </ul>
      </div>
      <button class="btn btn-primary" type="button" :disabled="locked || active" @click="run(true)">
        保存 ZIP
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.portable-export {
  margin-top: var(--space-2);
  overflow-wrap: anywhere;
}
.portable-export ul {
  max-height: 9rem;
  overflow: auto;
}
</style>

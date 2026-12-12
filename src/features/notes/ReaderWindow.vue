<script setup lang="ts">
import { onMounted, ref, shallowRef } from "vue";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import type { NoteDocument } from "@/types/api";
const source = shallowRef<{ workspaceId: string; document: NoteDocument }>();
const loading = ref(false);
const error = ref("");
async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    source.value = await invokeCommand("reader_load");
  } catch (e) {
    error.value = normalizeApiError(e).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
<template>
  <main class="reader-window">
    <header>
      <span class="badge">只读</span
      ><strong :title="source?.document.relativePath">{{ source?.document.relativePath }}</strong
      ><button type="button" class="btn" :disabled="loading" @click="load">重新载入</button>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="source">
      <MarkdownEditor
        read-only
        reading
        :key="source.document.revision"
        :model-value="source.document.content"
        :workspace-id="source.workspaceId"
        :note-path="source.document.relativePath"
        :document-key="source.document.revision"
      />
    </section>
  </main>
</template>
<style scoped>
.reader-window {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--color-surface);
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--color-border);
}
strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
section {
  min-height: 0;
  flex: 1;
}
p {
  color: var(--color-danger);
  padding: 0 16px;
}
</style>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { useWorkspaceStore } from "@/stores/workspace";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import type { NoteDocument, RecoveryDraft } from "@/types/api";

const props = defineProps<{ draft: RecoveryDraft; removing?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const { currentWorkspaceId: id, root } = workspace;
const draft = props.draft;
const disk = shallowRef<NoteDocument | null>(null);
const error = ref("");
const busy = ref(false);
const loading = ref(!props.removing);
let alive = true;
const current = () =>
  alive && !!id && !!root && workspace.currentWorkspaceId === id && workspace.root === root;
onUnmounted(() => {
  alive = false;
});
watch([() => workspace.currentWorkspaceId, () => workspace.root], () => {
  if (!current()) emit("close");
});
const canRestore = computed(
  () =>
    !!disk.value &&
    disk.value.revision === draft.baseRevision &&
    !session.exitLocked &&
    !session.loading &&
    !session.moveLocked &&
    !session.openSessions.some(
      (s) => s.workspaceId === id && s.path === draft.relativePath && s.dirty,
    ),
);
onMounted(async () => {
  if (!id || props.removing) return;
  try {
    disk.value = await noteService.read(draft.relativePath, id);
  } catch (cause) {
    error.value = "原文件无法读取，可另存草稿副本。" + normalizeApiError(cause).message;
  } finally {
    loading.value = false;
  }
});
async function act(action: "save" | "remove" | "restore") {
  if (!current() || !id || busy.value || session.exitLocked) return;
  busy.value = true;
  try {
    if (action === "save") {
      const name =
        draft.relativePath
          .split("/")
          .at(-1)
          ?.replace(/\.(md|markdown)$/i, "") ?? "草稿";
      const saved = await invokeCommand<string | null>("document_save_markdown_copy", {
        title: name,
        markdown: draft.content,
      });
      if (!current() || !saved) return;
      toast.success("已另存 Markdown 副本，恢复草稿仍保留。");
    } else if (action === "remove") {
      await workspace.deleteRecoveryDraft(draft);
      if (!current()) return;
      session.forgetRecoveryDraft(draft, id);
      toast.success("已删除选定的恢复草稿。");
    } else {
      if (!canRestore.value || !flushActiveTableEdit()) {
        error.value = "请先完成当前输入，或将草稿另存为副本。";
        return;
      }
      const available = await recoveryService.list(id);
      if (!current() || session.exitLocked) return;
      if (
        !draft.draftId ||
        !available.some((d) => d.draftId === draft.draftId && d.relativePath === draft.relativePath)
      ) {
        error.value = "草稿已变化，请关闭并重新选择。";
        return;
      }
      if (
        !(await session.open(draft.relativePath, id)) ||
        !current() ||
        session.workspaceId !== id ||
        session.workspaceRoot !== root ||
        session.path !== draft.relativePath
      ) {
        error.value = "无法安全打开原笔记，草稿已保留。";
        return;
      }
      workspace.selectNote(draft.relativePath);
      if (!(await session.restoreRecoveryDraft(draft))) {
        error.value = "原笔记已变化或暂时无法写入，请另存副本。";
        return;
      }
      if (!current()) return;
      await workspace.refreshRecoveryDrafts();
      toast.success("已恢复草稿并写回笔记。");
    }
    emit("close");
  } catch (cause) {
    error.value = normalizeApiError(cause).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseDialog
    :open="true"
    :title="removing ? '删除恢复草稿？' : '核对恢复草稿'"
    width="780px"
    :dismissible="!busy"
    @close="emit('close')"
  >
    <div class="review" :aria-busy="busy || loading">
      <strong>{{ draft.relativePath }}</strong>
      <span class="muted">保存于 {{ new Date(draft.savedAt).toLocaleString() }}</span>
      <p v-if="removing">只删除本机的这一份草稿，无法撤销。不会删除磁盘上的 Markdown。</p>
      <p v-else-if="loading" role="status">正在读取磁盘版本…</p>
      <p v-else-if="disk && !canRestore" class="warning">
        原文版本已变化或有未保存内容。请对照两份正文，将草稿另存为副本。
      </p>
      <p v-else-if="canRestore">恢复到原笔记会写入磁盘，原磁盘内容会保留在历史版本里。</p>
      <div class="texts">
        <label v-if="disk">当前磁盘版本<textarea readonly :value="disk.content" /></label>
        <label>恢复草稿全文<textarea readonly :value="draft.content" /></label>
      </div>
      <span v-if="!removing" class="muted"
        >另存仅导出 Markdown 正文，不复制附件，不覆盖已有文件。</span
      >
      <div v-if="error" role="alert">{{ error }}</div>
    </div>
    <template #footer>
      <button class="btn" type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button
        v-if="removing"
        class="btn btn-danger"
        type="button"
        :disabled="busy"
        @click="act('remove')"
      >
        确认删除草稿
      </button>
      <template v-else>
        <button
          v-if="canRestore"
          type="button"
          class="btn"
          :disabled="busy"
          @click="act('restore')"
        >
          恢复到原笔记
        </button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="act('save')">
          另存为副本…
        </button>
      </template>
    </template>
  </BaseDialog>
</template>
<style scoped>
.review {
  display: grid;
  gap: 8px;
  overflow-wrap: anywhere;
}
.review p {
  margin: 0;
}
.texts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr));
  gap: 12px;
}
label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
textarea {
  height: clamp(116px, 35vh, 380px);
  width: 100%;
  resize: vertical;
  background: var(--color-surface-muted);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  padding: 8px;
  font: 13px/1.6 var(--font-mono);
  border-radius: var(--radius-sm);
}
.muted {
  font-size: 12px;
}
.warning {
  color: var(--color-warning);
}
[role="alert"] {
  color: var(--color-danger);
}
</style>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, useId } from "vue";
import type { ImageMetadataRequest } from "./editor-adapter";

const props = defineProps<{ request: ImageMetadataRequest }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const titleId = useId();
const pathHintId = useId();
const fields = reactive({ ...props.request.fields });
const applying = ref(false);
const error = ref("");
const controller = new AbortController();
const composing = ref(false);

onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => controller.abort());

function close() {
  controller.abort();
  emit("close");
}

async function apply() {
  if (applying.value || composing.value || controller.signal.aborted) return;
  applying.value = true;
  error.value = "";
  try {
    const result = await props.request.apply({ ...fields }, controller.signal);
    if (controller.signal.aborted) return;
    if (result === "ok") {
      close();
      return;
    }
    error.value = {
      "invalid-path": "请输入工作区内的本地图片相对路径。",
      "invalid-text": "替代文字与标题必须是单行文本。",
      "missing-image": "无法读取该本地图片，请检查路径和文件。",
      stale: "文档或图片已变化，请重新打开图片信息。",
    }[result];
  } catch {
    if (!controller.signal.aborted) error.value = "无法应用修改，请重试。";
  } finally {
    if (!controller.signal.aborted) applying.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="image-metadata-dialog"
      :aria-labelledby="titleId"
      aria-modal="true"
      @cancel.prevent="close"
    >
      <h2 :id="titleId">编辑图片信息</h2>
      <form
        class="image-metadata-form"
        @submit.prevent="apply"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      >
        <label>
          替代文字
          <input v-model="fields.alt" type="text" autofocus :readonly="applying" />
        </label>
        <label>
          标题
          <input v-model="fields.title" type="text" :readonly="applying" />
        </label>
        <label>
          相对路径
          <input
            v-model="fields.path"
            class="mono"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :aria-describedby="pathHintId"
            :readonly="applying"
          />
        </label>
        <p :id="pathHintId" class="metadata-hint">相对于当前笔记，例如 ../assets/示意图.png</p>
        <p v-if="applying" class="metadata-hint" role="status">正在检查图片…</p>
        <p v-if="error" class="metadata-error" role="alert">{{ error }}</p>
        <div class="metadata-actions">
          <button type="button" class="btn" @click="close">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="applying">应用</button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.image-metadata-dialog {
  width: min(470px, calc(100% - 32px));
  padding: 18px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
}

.image-metadata-dialog::backdrop {
  background: rgb(15 23 42 / 38%);
}

.image-metadata-dialog h2 {
  margin: 0 0 12px;
  font-size: 16px;
}

.image-metadata-form,
.image-metadata-form label {
  display: grid;
  gap: 5px;
}

.image-metadata-form {
  gap: 10px;
}

.image-metadata-form input {
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.metadata-hint,
.metadata-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.metadata-error {
  color: var(--color-danger);
}

.metadata-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
</style>

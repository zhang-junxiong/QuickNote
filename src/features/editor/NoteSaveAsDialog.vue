<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";

const props = defineProps<{
  initialTitle: string;
  initialFolder: string;
  folders: string[];
  busy: boolean;
  locked: boolean;
  error: string;
}>();

const emit = defineEmits<{
  close: [];
  save: [folder: string, title: string];
}>();

const title = ref(props.initialTitle);
const folder = ref(props.initialFolder);
const titleInput = ref<HTMLInputElement | null>(null);

onMounted(async () => {
  await nextTick();
  titleInput.value?.focus();
  titleInput.value?.select();
});

function save() {
  if (!props.busy && !props.locked && title.value.trim()) {
    emit("save", folder.value, title.value.trim());
  }
}
</script>

<template>
  <BaseDialog :open="true" title="笔记另存为" @close="emit('close')">
    <form id="save-as-note-form" class="save-as-form" @submit.prevent="save">
      <label class="field">
        <span>文件名</span>
        <input ref="titleInput" v-model="title" type="text" :disabled="busy || locked" required />
      </label>
      <label class="field">
        <span>保存位置</span>
        <select v-model="folder" :disabled="busy || locked">
          <option v-for="path in folders" :key="path" :value="path">{{ path || "根目录" }}</option>
        </select>
      </label>
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <button class="btn" type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button
        class="btn btn-primary"
        type="submit"
        form="save-as-note-form"
        :disabled="busy || locked || !title.trim()"
      >
        {{ busy ? "正在另存…" : "另存为" }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.save-as-form {
  display: grid;
  gap: var(--space-3);
}

.field {
  display: grid;
  gap: 6px;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}

.field input,
.field select {
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
}

.field-error {
  margin: 0;
  color: var(--color-danger);
  font-size: 12px;
}
</style>

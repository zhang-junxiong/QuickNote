<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import BaseDialog from "./BaseDialog.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    label?: string;
    initial?: string;
    placeholder?: string;
    confirmText?: string;
    hint?: string;
    busy?: boolean;
  }>(),
  {
    label: "名称",
    initial: "",
    placeholder: "",
    confirmText: "确定",
    hint: "",
    busy: false,
  },
);

const emit = defineEmits<{
  (event: "confirm", value: string): void;
  (event: "cancel"): void;
}>();

const value = ref(props.initial);
const localError = ref("");
const input = ref<HTMLInputElement | null>(null);

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    value.value = props.initial;
    localError.value = "";
    await nextTick();
    input.value?.focus();
    input.value?.select();
  },
);

function submit() {
  if (props.busy) return;
  const trimmed = value.value.trim();
  if (!trimmed) {
    localError.value = "请输入名称";
    return;
  }
  emit("confirm", trimmed);
}
</script>

<template>
  <BaseDialog :open="open" :title="title" @close="emit('cancel')">
    <form class="prompt-form" @submit.prevent="submit">
      <label class="field">
        <span>{{ label }}</span>
        <input
          ref="input"
          v-model="value"
          type="text"
          :disabled="busy"
          :placeholder="placeholder"
          @input="localError = ''"
        />
      </label>
      <p v-if="localError" class="field-error">{{ localError }}</p>
      <p v-else-if="hint" class="field-hint">{{ hint }}</p>
      <button type="submit" hidden />
    </form>
    <template #footer>
      <button class="btn" type="button" :disabled="busy" @click="emit('cancel')">取消</button>
      <button class="btn btn-primary" type="button" :disabled="busy" @click="submit">
        {{ confirmText }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.prompt-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.field input {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: 13px;
  outline: none;
}

.field input:focus {
  border-color: var(--color-accent);
}

.field-error {
  margin: 0;
  color: var(--color-danger);
  font-size: 12px;
}

.field-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.6;
}
</style>

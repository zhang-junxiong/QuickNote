<script setup lang="ts">
import { onMounted, ref, useId } from "vue";
import { calloutLabels, type CalloutKind } from "./markdown/callouts";

const props = defineProps<{ title: string; kind: CalloutKind | null; insert: boolean }>();
const emit = defineEmits<{ close: []; apply: [kind: CalloutKind] }>();
const id = useId();
const dialog = ref<HTMLDialogElement | null>(null);
const input = ref<HTMLSelectElement | null>(null);
const selected = ref<CalloutKind>(props.kind ?? "note");

onMounted(() => {
  dialog.value?.showModal();
  input.value?.focus();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="callout-kind-dialog"
    :aria-labelledby="id"
    @cancel.prevent="emit('close')"
  >
    <form @submit.prevent="emit('apply', selected)">
      <h2 :id="id">{{ title }}</h2>
      <label>
        提示块类型
        <select ref="input" v-model="selected">
          <option v-for="(label, key) in calloutLabels" :key="key" :value="key">
            {{ label.title }} ({{ key.toUpperCase() }})
          </option>
        </select>
      </label>
      <footer>
        <button class="btn" type="button" @click="emit('close')">取消</button>
        <button class="btn btn-primary" type="submit">{{ insert ? "插入" : "应用" }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.callout-kind-dialog {
  width: min(360px, calc(100vw - 32px));
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: var(--shadow-md);
}

.callout-kind-dialog::backdrop {
  background: rgb(15 23 42 / 38%);
}

form,
label {
  display: grid;
  gap: var(--space-2);
}

form {
  gap: var(--space-4);
}

h2 {
  margin: 0;
  font-size: 16px;
}

select {
  width: 100%;
  padding: 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
}

footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>

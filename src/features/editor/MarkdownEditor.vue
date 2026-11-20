<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { createCodeMirrorAdapter, type EditorAdapter } from "./editor-adapter";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    readOnly?: boolean;
    height?: string;
  }>(),
  {
    readOnly: false,
    height: "100%",
  },
);

const emit = defineEmits<{ (event: "update:modelValue", value: string): void }>();

const host = ref<HTMLDivElement | null>(null);
const adapter = shallowRef<EditorAdapter | null>(null);

onMounted(() => {
  if (!host.value) return;
  adapter.value = createCodeMirrorAdapter({
    parent: host.value,
    initial: props.modelValue,
    readOnly: props.readOnly,
    onChange: (value) => emit("update:modelValue", value),
  });
});

watch(
  () => props.modelValue,
  (value) => {
    const current = adapter.value;
    if (current && current.getValue() !== value) current.setValue(value);
  },
);

onBeforeUnmount(() => {
  adapter.value?.destroy();
  adapter.value = null;
});

defineExpose({
  focus: () => adapter.value?.focus(),
  undo: () => adapter.value?.undo(),
  redo: () => adapter.value?.redo(),
});
</script>

<template>
  <div ref="host" class="editor-host" :style="{ height }" />
</template>

<style scoped>
.editor-host {
  min-height: 0;
  overflow: hidden;
  background: var(--color-surface);
}
</style>

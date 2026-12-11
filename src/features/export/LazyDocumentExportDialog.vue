<script setup lang="ts">
import { markRaw, onBeforeUnmount, onMounted, ref, shallowRef, type Component } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import type { ExportNoteSnapshot } from "./export-note";

const props = defineProps<{
  note: ExportNoteSnapshot;
  locked: boolean;
  repeat?: boolean;
  print?: boolean;
}>();
const emit = defineEmits<{ close: [printOpened?: boolean] }>();
const content = shallowRef<Component | null>(null);
const failed = ref(false);
let alive = true;
let attempt = 0;
async function load() {
  const request = ++attempt;
  failed.value = false;
  try {
    const module = await import("./DocumentExportDialog.vue");
    if (alive && request === attempt) content.value = markRaw(module.default);
  } catch {
    if (alive && request === attempt) failed.value = true;
  }
}
onMounted(load);
onBeforeUnmount(() => {
  alive = false;
});
</script>

<template>
  <component :is="content" v-if="content" v-bind="props" @close="emit('close', $event)" />
  <BaseDialog v-else open title="导出与打印" :dismissible="!locked" @close="emit('close')">
    <p role="status">{{ failed ? "无法加载导出组件，请重试。" : "正在准备导出组件…" }}</p>
    <button v-if="failed" type="button" class="btn" :disabled="locked" @click="load">重试</button>
  </BaseDialog>
</template>

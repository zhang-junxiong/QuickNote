<script setup lang="ts">
import { computed, onMounted, ref, useId } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { NOTE_IMAGE_MAX_WIDTH } from "./markdown/note-image";
import type { ImageResizeRequest } from "./editor-adapter";

const props = defineProps<{ image: ImageResizeRequest }>();
const emit = defineEmits<{ close: []; apply: [width: number | null] }>();
const formId = useId();
const input = ref<HTMLInputElement | null>(null);
const width = ref<number | string>(
  props.image.width ?? Math.min(props.image.naturalWidth, NOTE_IMAGE_MAX_WIDTH),
);
const value = computed(() => Number(width.value));
const valid = computed(
  () => Number.isInteger(value.value) && value.value >= 1 && value.value <= NOTE_IMAGE_MAX_WIDTH,
);
const height = computed(() =>
  Math.max(1, Math.round((value.value * props.image.naturalHeight) / props.image.naturalWidth)),
);

onMounted(() => {
  input.value?.focus();
  input.value?.select();
});

function apply() {
  if (valid.value) emit("apply", value.value);
}
</script>

<template>
  <BaseDialog :open="true" title="调整图片大小" width="380px" @close="emit('close')">
    <form :id="formId" class="image-size-form" @submit.prevent="apply">
      <label>
        <span>宽度（px）</span>
        <input
          ref="input"
          v-model="width"
          type="number"
          min="1"
          :max="NOTE_IMAGE_MAX_WIDTH"
          step="1"
          required
        />
      </label>
      <p v-if="valid" class="image-size-preview">等比显示 {{ value }} × {{ height }} px</p>
      <p v-else class="image-size-preview" role="status">
        请输入 1–{{ NOTE_IMAGE_MAX_WIDTH }} 之间的整数
      </p>
    </form>
    <template #footer>
      <button
        type="button"
        class="btn"
        :disabled="image.width === null"
        @click="emit('apply', null)"
      >
        恢复原尺寸
      </button>
      <button type="button" class="btn" @click="emit('close')">取消</button>
      <button :form="formId" type="submit" class="btn btn-primary" :disabled="!valid">应用</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.image-size-form,
.image-size-form label {
  display: grid;
  gap: 6px;
}

.image-size-form input {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
}

.image-size-preview {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}
</style>

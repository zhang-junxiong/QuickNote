<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import { validPageWidth } from "./writing-layout";
const props = defineProps<{ width: number; immersive: boolean; choosing: boolean }>();
const emit = defineEmits<{ save: [width: number]; close: []; exit: [] }>();
const presets = [
  { value: 0, label: "铺满" },
  { value: 960, label: "标准" },
  { value: 800, label: "紧凑" },
];
const selected = ref(0);
const custom = ref(1080);
watch(
  () => props.choosing,
  (open) => {
    if (!open) return;
    selected.value = presets.some((p) => p.value === props.width) ? props.width : -1;
    if (selected.value === -1) custom.value = props.width;
  },
  { immediate: true },
);
const result = computed(() => (selected.value === -1 ? custom.value : selected.value));
const valid = computed(() => selected.value === 0 || validPageWidth(result.value));
</script>
<template>
  <div v-if="immersive" class="immersive-handle">
    <button type="button" class="btn" @click="emit('exit')">退出沉浸 <kbd>Esc</kbd></button>
  </div>
  <BaseDialog :open="choosing" title="正文宽度" @close="emit('close')">
    <form id="page-width" @submit.prevent="valid && emit('save', result)">
      <label v-for="preset in presets" :key="preset.value">
        <input v-model="selected" type="radio" name="width" :value="preset.value" />
        {{ preset.label }}
        <span class="muted">{{ preset.value ? preset.value + " px" : "随窗口调整" }}</span>
      </label>
      <label>
        <input v-model="selected" type="radio" name="width" :value="-1" />
        自定义
        <input
          v-model.number="custom"
          type="number"
          aria-label="自定义宽度"
          min="480"
          max="2200"
          :disabled="selected !== -1"
          required
        />
        px
      </label>
      <p class="muted">支持 480 到 2200 px。窗口较窄时自动缩小，不更改 Markdown 文件。</p>
    </form>
    <template #footer>
      <button type="button" class="btn" @click="emit('close')">取消</button>
      <button form="page-width" type="submit" class="btn btn-primary" :disabled="!valid">
        应用
      </button>
    </template>
  </BaseDialog>
</template>
<style scoped>
.immersive-handle {
  position: fixed;
  inset: 0 auto auto 50%;
  transform: translateX(-50%);
  z-index: 10;
  opacity: 0;
  padding: 4px 24px 3px;
  transition: opacity var(--motion-fast) ease;
  clip-path: inset(0 0 calc(100% - 12px) 0);
}
.immersive-handle:hover,
.immersive-handle:focus-within {
  opacity: 1;
  clip-path: none;
}
.immersive-handle button {
  box-shadow: var(--shadow-md);
}
label {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-block: 9px;
}
input[type="number"] {
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  color: inherit;
  width: 100px;
  padding: 6px;
}
</style>

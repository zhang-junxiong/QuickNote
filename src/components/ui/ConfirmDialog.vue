<script setup lang="ts">
import BaseDialog from "./BaseDialog.vue";

withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    message: string;
    confirmText?: string;
    danger?: boolean;
  }>(),
  { confirmText: "确定", danger: false },
);

const emit = defineEmits<{
  (event: "confirm"): void;
  (event: "cancel"): void;
}>();
</script>

<template>
  <BaseDialog :open="open" :title="title" width="420px" @close="emit('cancel')">
    <p class="confirm-message">{{ message }}</p>
    <template #footer>
      <button class="btn" type="button" @click="emit('cancel')">取消</button>
      <button
        class="btn"
        :class="danger ? 'btn-danger' : 'btn-primary'"
        type="button"
        @click="emit('confirm')"
      >
        {{ confirmText }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.confirm-message {
  margin: 0;
  color: var(--color-text);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
}
</style>

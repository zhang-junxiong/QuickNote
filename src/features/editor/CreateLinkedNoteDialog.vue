<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";

const props = defineProps<{
  relativePath: string;
  busy: boolean;
  error: string;
  outboundWorkspaceName?: string | null;
}>();

const emit = defineEmits<{ close: []; confirm: [] }>();
const cancel = ref<HTMLButtonElement | null>(null);

onMounted(async () => {
  await nextTick();
  cancel.value?.focus();
});

function close() {
  if (!props.busy) emit("close");
}

function confirm() {
  if (!props.busy) emit("confirm");
}
</script>

<template>
  <BaseDialog
    :open="true"
    :title="outboundWorkspaceName === undefined ? '创建链接目标' : '打开工作区外的链接'"
    @close="close"
  >
    <div class="linked-note-details" :aria-busy="busy">
      <p v-if="outboundWorkspaceName === undefined">在当前工作区创建并打开这篇笔记。</p>
      <p v-else-if="outboundWorkspaceName === null">在独立窗口打开这篇 Markdown。</p>
      <p v-else>切换到「{{ outboundWorkspaceName }}」并打开这篇笔记。</p>
      <p class="linked-note-path">{{ relativePath }}</p>
      <p v-if="error" class="linked-note-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <button ref="cancel" class="btn" type="button" :disabled="busy" @click="close">取消</button>
      <button class="btn btn-primary" type="button" :disabled="busy" @click="confirm">
        {{
          outboundWorkspaceName === undefined
            ? busy
              ? "正在创建…"
              : "创建并打开"
            : busy
              ? "正在打开…"
              : "打开链接"
        }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.linked-note-details {
  display: grid;
  gap: var(--space-3);
}

.linked-note-details p {
  margin: 0;
}

.linked-note-path {
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.linked-note-error {
  color: var(--color-danger);
  overflow-wrap: anywhere;
}
</style>

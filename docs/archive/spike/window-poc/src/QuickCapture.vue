<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import { api, SpikeError } from "./lib/api";

const text = ref("");
const status = ref("写入内容后按 Ctrl+Enter 保存到 Inbox");
const savedPath = ref("");
const error = ref("");
const area = ref<HTMLTextAreaElement | null>(null);

async function focusArea() {
  await nextTick();
  area.value?.focus();
}

async function save(closeAfter: boolean) {
  error.value = "";
  if (!text.value.trim()) {
    status.value = "内容为空，未保存";
    return;
  }
  try {
    const doc = await api.quickSave(text.value);
    savedPath.value = doc.path;
    status.value = `已保存到 ${doc.path}`;
    text.value = "";
    if (closeAfter) {
      await api.hideCurrent();
    } else {
      await focusArea();
    }
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}

async function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    if (text.value.trim()) {
      await save(true);
    } else {
      await api.hideCurrent();
    }
  }
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    await save(false);
  }
}

onMounted(focusArea);
</script>

<template>
  <div class="quick-shell" @keydown="handleKeydown">
    <header>
      <strong>快速记录</strong>
      <span class="muted">保存到 Inbox</span>
    </header>
    <textarea ref="area" v-model="text" placeholder="随手写点什么…（Ctrl+Enter 保存）" />
    <p class="status">{{ status }}</p>
    <p v-if="!text.trim() && savedPath" class="muted">最近保存：{{ savedPath }}</p>
    <p v-if="error" class="error-text">{{ error }}</p>
    <footer>
      <button class="primary" @click="save(false)">保存并继续</button>
      <button @click="save(true)">保存并关闭</button>
      <button @click="api.hideCurrent()">关闭</button>
    </footer>
  </div>
</template>

<style scoped>
.quick-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  padding: 12px 14px;
  box-sizing: border-box;
  gap: 8px;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
textarea {
  flex: 1;
  resize: none;
  font-size: 15px;
  line-height: 1.7;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-family: inherit;
}
.status {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api, SpikeError } from "./lib/api";

const PATH = "Inbox/shared.md";
const content = ref("");
const hash = ref("");
const status = ref("");
const conflict = ref("");

async function load() {
  try {
    const doc = await api.noteRead(PATH);
    content.value = doc.content;
    hash.value = doc.hash;
    status.value = "已载入";
  } catch (err) {
    const e = err as SpikeError;
    if (e.code === "NOTE_NOT_FOUND") {
      const doc = await api.noteSave(PATH, "# 共享测试笔记\n\n由第二编辑窗口创建。\n", null);
      content.value = doc.content;
      hash.value = doc.hash;
      status.value = "共享笔记不存在，已创建";
      return;
    }
    status.value = e.message;
  }
}

async function save() {
  conflict.value = "";
  try {
    const doc = await api.noteSave(PATH, content.value, hash.value || null);
    hash.value = doc.hash;
    status.value = `保存成功 ${doc.hash.slice(0, 12)}`;
  } catch (err) {
    const e = err as SpikeError;
    conflict.value = `${e.code}：${e.message}`;
    status.value = "保存被拒绝，未覆盖磁盘内容";
  }
}

onMounted(load);
</script>

<template>
  <div class="note-shell">
    <header>
      <strong>第二编辑窗口</strong>
      <code>{{ PATH }}</code>
    </header>
    <p class="muted">当前 revision：{{ hash.slice(0, 16) || "（空）" }}</p>
    <textarea v-model="content" />
    <p v-if="status" class="muted">{{ status }}</p>
    <p v-if="conflict" class="error-text">{{ conflict }}</p>
    <footer>
      <button @click="load">从磁盘重载</button>
      <button class="primary" @click="save">保存（带 revision 校验）</button>
    </footer>
  </div>
</template>

<style scoped>
.note-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  box-sizing: border-box;
  padding: 12px 14px;
  gap: 8px;
}
header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
textarea {
  flex: 1;
  resize: none;
  font-family: "Cascadia Mono", Consolas, monospace;
  font-size: 13px;
  line-height: 1.6;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
}
footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>

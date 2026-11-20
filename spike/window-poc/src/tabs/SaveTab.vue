<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, SpikeError, type NoteDoc } from "../lib/api";

const PATH = "Inbox/shared.md";
const content = ref("");
const hash = ref("");
const savedAt = ref("");
const status = ref("");
const conflict = ref("");
const autoSave = ref(true);
const log = ref<string[]>([]);
const raceResult = ref("");
const queueResult = ref("");

let debounceTimer: number | undefined;
let chain: Promise<void> = Promise.resolve();

function pushLog(line: string) {
  log.value.unshift(`${new Date().toLocaleTimeString()} ${line}`);
  log.value = log.value.slice(0, 30);
}

function errorMessage(err: unknown): string {
  const e = err as SpikeError;
  return `${e.code ?? "UNKNOWN"}：${e.message ?? String(err)}`;
}

async function resetShared() {
  const initial = "# 共享测试笔记\n\n这是用于验证自动保存与跨窗口冲突的临时文件。\n";
  const doc: NoteDoc = await api.noteSave(PATH, initial, null);
  content.value = doc.content;
  hash.value = doc.hash;
  conflict.value = "";
  status.value = `已重置 ${PATH}`;
  savedAt.value = new Date().toLocaleTimeString();
  pushLog(`重置共享笔记，hash=${doc.hash.slice(0, 12)}`);
}

async function reload() {
  const doc = await api.noteRead(PATH);
  content.value = doc.content;
  hash.value = doc.hash;
  conflict.value = "";
  status.value = "已从磁盘重新载入";
}

async function saveNow() {
  const snapshot = content.value;
  const expected = hash.value || null;
  try {
    const doc = await api.noteSave(PATH, snapshot, expected);
    hash.value = doc.hash;
    savedAt.value = new Date().toLocaleTimeString();
    status.value = `保存成功 hash=${doc.hash.slice(0, 12)}`;
    conflict.value = "";
    pushLog(`保存成功 ${doc.hash.slice(0, 12)}`);
  } catch (err) {
    const e = err as SpikeError;
    conflict.value = errorMessage(err);
    pushLog(`保存失败 ${e.code}`);
  }
}

function scheduleAutoSave() {
  if (!autoSave.value) return;
  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    chain = chain
      .then(async () => {
        // 在真正执行时读取最新内容与最新 revision，避免排队期间 hash 过期
        const doc = await api.noteSave(PATH, content.value, hash.value || null);
        hash.value = doc.hash;
        savedAt.value = new Date().toLocaleTimeString();
        status.value = `自动保存 ${doc.hash.slice(0, 12)}`;
        conflict.value = "";
        pushLog(`自动保存 ${doc.hash.slice(0, 12)}`);
      })
      .catch((err) => {
        const e = err as SpikeError;
        conflict.value = errorMessage(err);
        pushLog(`自动保存失败 ${e.code}`);
      });
  }, 600);
}

async function simulateExternal() {
  const next = `${content.value}\n\n外部设备追加于 ${new Date().toLocaleTimeString()}\n`;
  const doc = await api.externalModify(PATH, next);
  status.value = `已模拟外部修改，磁盘 hash=${doc.hash.slice(0, 12)}，编辑器仍持有旧 hash`;
  pushLog("模拟外部设备修改磁盘内容");
}

async function testUnqueuedRace() {
  await resetShared();
  const expected = hash.value;
  const slow = api.noteSave(PATH, "# 慢保存（旧内容）\n", expected, 1200);
  const fast = api.noteSave(PATH, "# 快保存（新内容）\n", expected, 0);
  const settled = await Promise.allSettled([slow, fast]);
  const describe = (r: PromiseSettledResult<NoteDoc>) =>
    r.status === "fulfilled" ? `成功 ${r.value.hash.slice(0, 12)}` : `拒绝 ${(r.reason as SpikeError).code ?? r.reason}`;
  const doc = await api.noteRead(PATH);
  raceResult.value = `慢保存=${describe(settled[0])}；快保存=${describe(settled[1])}；最终磁盘：${JSON.stringify(
    doc.content,
  )}`;
  pushLog(`并发保存结果：${doc.content.trim()}`);
}

async function testQueued() {
  await resetShared();
  const expected = hash.value;
  const slow = api.noteSave(PATH, "# 慢保存（旧内容）\n", expected, 1200);
  const queuedFast = slow.then((doc) => api.noteSave(PATH, "# 快保存（新内容）\n", doc.hash, 0));
  const settled = await Promise.allSettled([slow, queuedFast]);
  const describe = (r: PromiseSettledResult<NoteDoc>) =>
    r.status === "fulfilled" ? `成功 ${r.value.hash.slice(0, 12)}` : `拒绝 ${(r.reason as SpikeError).code ?? r.reason}`;
  const doc = await api.noteRead(PATH);
  queueResult.value = `慢保存=${describe(settled[0])}；排队保存=${describe(settled[1])}；最终磁盘：${JSON.stringify(
    doc.content,
  )}`;
  pushLog(`排队保存结果：${doc.content.trim()}`);
}

const hashShort = computed(() => (hash.value ? hash.value.slice(0, 16) : "（空）"));

onMounted(async () => {
  try {
    await api.noteRead(PATH);
  } catch {
    await resetShared();
    return;
  }
  await reload();
});
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" @click="resetShared">重置共享笔记</button>
        <button @click="reload">从磁盘重载</button>
        <button @click="saveNow">立即保存</button>
        <button @click="simulateExternal">模拟外部设备修改</button>
        <button @click="api.openNoteWindow()">打开第二编辑窗口</button>
        <label class="check"><input v-model="autoSave" type="checkbox" /> 自动保存（600ms 防抖 + 串行队列）</label>
      </div>
      <p class="muted">
        当前 revision：<code>{{ hashShort }}</code>
        <span v-if="savedAt"> · 最近保存 {{ savedAt }}</span>
      </p>
      <p v-if="status" class="muted">{{ status }}</p>
      <p v-if="conflict" class="error-text">冲突：{{ conflict }}</p>
    </div>

    <div class="panel">
      <h2>编辑器（普通 textarea，专门验证保存逻辑）</h2>
      <textarea v-model="content" rows="10" @input="scheduleAutoSave" />
    </div>

    <div class="panel">
      <h2>乱序保存对照实验</h2>
      <p class="muted">
        两次保存使用同一个 expected hash：慢保存延迟 1200ms，快保存立即执行。不排队时旧内容可能覆盖新内容，
        排队时后一次保存应基于前一次结果。
      </p>
      <div class="row">
        <button @click="testUnqueuedRace">并发保存（不排队）</button>
        <button @click="testQueued">排队保存</button>
      </div>
      <p v-if="raceResult"><strong>不排队：</strong>{{ raceResult }}</p>
      <p v-if="queueResult"><strong>排队：</strong>{{ queueResult }}</p>
    </div>

    <div class="panel">
      <h2>操作日志</h2>
      <ul class="log">
        <li v-for="(line, i) in log" :key="i">{{ line }}</li>
      </ul>
      <p v-if="!log.length" class="muted">暂无日志</p>
    </div>
  </section>
</template>

<style scoped>
textarea {
  width: 100%;
  font-family: "Cascadia Mono", Consolas, monospace;
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-muted);
}
</style>

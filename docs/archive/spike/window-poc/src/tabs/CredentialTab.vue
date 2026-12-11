<script setup lang="ts">
import { ref } from "vue";
import { api, SpikeError } from "../lib/api";

const account = ref("gitee-token-test");
const token = ref("spike-fake-token-0000");
const stored = ref("");
const readBack = ref<string | null>(null);
const readDone = ref(false);
const error = ref("");

function mask(value: string) {
  if (value.length <= 6) return "***";
  return `${value.slice(0, 4)}****${value.slice(-2)}（长度 ${value.length}）`;
}

async function store() {
  error.value = "";
  try {
    await api.credStore(account.value, token.value);
    stored.value = mask(token.value);
    readBack.value = null;
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}

async function read() {
  error.value = "";
  try {
    readBack.value = await api.credRead(account.value);
    readDone.value = true;
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}

async function remove() {
  error.value = "";
  try {
    await api.credDelete(account.value);
    stored.value = "";
    readBack.value = null;
    readDone.value = false;
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>Windows 凭据管理器（仅假 Token）</h2>
      <p class="muted">
        后端使用 keyring crate 的 windows-native 后端写入 Windows Credential Manager，
        service 固定为 <code>QuickNoteSpike</code>。请勿输入真实 Gitee Token。
      </p>
      <div class="field">
        <label>account</label>
        <input v-model="account" />
      </div>
      <div class="field">
        <label>secret</label>
        <input v-model="token" />
      </div>
      <div class="row">
        <button class="primary" @click="store">写入/更新</button>
        <button @click="read">读取</button>
        <button class="danger" @click="remove">删除</button>
      </div>
      <p v-if="stored"><strong>已写入：</strong>{{ stored }}</p>
      <p v-if="readDone">
        <strong>读取结果：</strong>
        <span v-if="!readBack" class="muted">无凭据</span>
        <code v-else>{{ mask(readBack) }}</code>
      </p>
      <p v-if="error" class="error-text">{{ error }}</p>
    </div>

    <div class="panel">
      <h2>安全约束验证点</h2>
      <ul class="muted">
        <li>Token 只存在于 Rust 侧与凭据管理器，前端只做遮蔽展示。</li>
        <li>没有把 Token 拼进 Git 命令行参数，也没有写入日志。</li>
        <li>Git 注入方式由 <code>spike/git-poc</code> 的 credential helper 协议测试覆盖。</li>
        <li>测试完成后应点击删除，确保不残留假凭据。</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.field {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.field label {
  width: 70px;
  color: var(--text-muted);
}
</style>

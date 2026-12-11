<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api, SpikeError } from "../lib/api";

const env = ref<Record<string, string>>({});
const userAgent = ref("");
const echoInput = ref("你好 QuickNote");
const echoResult = ref("");
const errorResult = ref("");
const log = ref<string[]>([]);

function pushLog(line: string) {
  log.value.unshift(`${new Date().toLocaleTimeString()} ${line}`);
}

async function loadEnv() {
  try {
    const info = await api.envInfo();
    env.value = {
      "操作系统": info.os,
      "架构": info.arch,
      "Tauri 版本": info.tauri_version,
      "程序路径": info.exe_path,
      "临时目录": info.temp_dir,
    };
    userAgent.value = navigator.userAgent;
    pushLog(`环境信息读取成功，Tauri ${info.tauri_version}`);
  } catch (err) {
    pushLog(`环境信息失败: ${(err as SpikeError).message}`);
  }
}

async function sendEcho() {
  try {
    const reply = await api.echo(echoInput.value);
    echoResult.value = `${reply.message}（${reply.timestamp_ms}）`;
    pushLog("Rust 命令调用成功");
  } catch (err) {
    echoResult.value = `失败: ${(err as SpikeError).message}`;
  }
}

async function sendFail() {
  try {
    await api.fail();
    errorResult.value = "错误：预期失败但没有失败";
  } catch (err) {
    const e = err as SpikeError;
    errorResult.value = `错误码 ${e.code}：${e.message}`;
    pushLog(`错误 DTO 正常返回 ${e.code}`);
  }
}

onMounted(loadEnv);
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>运行环境</h2>
      <table class="kv">
        <tbody>
          <tr v-for="(value, key) in env" :key="key">
            <th>{{ key }}</th>
            <td><code>{{ value }}</code></td>
          </tr>
          <tr>
            <th>WebView User-Agent</th>
            <td><code class="wrap">{{ userAgent }}</code></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel">
      <h2>Rust ↔ Vue 通信</h2>
      <div class="row">
        <input v-model="echoInput" placeholder="输入文本" />
        <button class="primary" @click="sendEcho">调用 spike_echo</button>
        <button @click="sendFail">触发错误 DTO</button>
      </div>
      <p v-if="echoResult"><strong>返回：</strong>{{ echoResult }}</p>
      <p v-if="errorResult" class="error-text">{{ errorResult }}</p>
    </div>

    <div class="panel">
      <h2>事件日志</h2>
      <ul class="log">
        <li v-for="(line, index) in log" :key="index">{{ line }}</li>
      </ul>
      <p v-if="!log.length" class="muted">暂无日志</p>
    </div>
  </section>
</template>

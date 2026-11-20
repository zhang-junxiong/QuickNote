<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api, SpikeError } from "../lib/api";

const shortcut = ref("Ctrl+Shift+N");
const registered = ref<boolean | null>(null);
const log = ref<string[]>([]);
const error = ref("");

function pushLog(line: string) {
  log.value.unshift(`${new Date().toLocaleTimeString()} ${line}`);
  log.value = log.value.slice(0, 30);
}

async function refresh() {
  try {
    registered.value = await api.shortcutIsRegistered(shortcut.value);
  } catch (err) {
    error.value = (err as SpikeError).message;
  }
}

async function register() {
  error.value = "";
  try {
    await api.shortcutRegister(shortcut.value);
    pushLog(`注册成功 ${shortcut.value}`);
    await refresh();
  } catch (err) {
    const e = err as SpikeError;
    error.value = `${e.code}：${e.message}`;
    pushLog(`注册失败 ${e.code}`);
    await refresh();
  }
}

async function unregister() {
  error.value = "";
  try {
    await api.shortcutUnregister(shortcut.value);
    pushLog(`已注销 ${shortcut.value}`);
    await refresh();
  } catch (err) {
    const e = err as SpikeError;
    error.value = `${e.code}：${e.message}`;
  }
}

async function openQuick() {
  await api.openQuick();
  pushLog("已请求打开快速记录窗口");
}

async function hideMain() {
  await api.hideMain();
  pushLog("已隐藏主窗口；请用托盘或 Ctrl+Shift+N 呼出");
}

onMounted(refresh);
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>全局快捷键</h2>
      <div class="row">
        <input v-model="shortcut" />
        <button class="primary" @click="register">注册</button>
        <button @click="unregister">注销</button>
        <button @click="refresh">查询状态</button>
      </div>
      <p>
        当前状态：
        <strong :class="registered ? 'ok' : 'bad'">{{ registered === null ? "未知" : registered ? "已注册" : "未注册" }}</strong>
      </p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p class="muted">
        建议测试顺序：注册默认快捷键 → 按 Ctrl+Shift+N 验证窗口 → 注销 → 再次按键应无反应 → 重新注册。
        重复注册同一快捷键应返回 SHORTCUT_REGISTER_FAILED。
      </p>
    </div>

    <div class="panel">
      <h2>窗口与托盘</h2>
      <div class="row wrap">
        <button @click="openQuick">打开快速记录窗口</button>
        <button @click="api.openNoteWindow()">打开第二编辑窗口</button>
        <button @click="hideMain">隐藏主窗口</button>
        <button @click="api.showMain()">显示主窗口</button>
      </div>
      <ul class="muted">
        <li>关闭任意窗口只隐藏，不退出应用。</li>
        <li>托盘菜单：显示主窗口 / 快速记录 / 退出 QuickNote。</li>
        <li>托盘左键点击显示主窗口。</li>
        <li>单实例插件：重复启动会聚焦已有主窗口，避免重复注册快捷键。</li>
        <li>应用只能通过托盘“退出”或本页退出按钮结束。</li>
      </ul>
      <button class="danger" @click="api.quit()">退出 Spike 应用</button>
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

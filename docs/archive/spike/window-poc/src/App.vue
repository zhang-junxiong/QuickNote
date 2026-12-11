<script setup lang="ts">
import { onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { api, SpikeError } from "./lib/api";
import EnvironmentTab from "./tabs/EnvironmentTab.vue";
import EditorTab from "./tabs/EditorTab.vue";
import ImeTab from "./tabs/ImeTab.vue";
import AssetsTab from "./tabs/AssetsTab.vue";
import SaveTab from "./tabs/SaveTab.vue";
import SystemTab from "./tabs/SystemTab.vue";
import CredentialTab from "./tabs/CredentialTab.vue";

const tabs = [
  { key: "env", label: "1 环境与通信", comp: EnvironmentTab },
  { key: "editor", label: "2 编辑器往返", comp: EditorTab },
  { key: "ime", label: "3 中文输入法", comp: ImeTab },
  { key: "assets", label: "4 图片与附件", comp: AssetsTab },
  { key: "save", label: "5 保存与冲突", comp: SaveTab },
  { key: "system", label: "6 快捷键与窗口", comp: SystemTab },
  { key: "cred", label: "7 凭据存储", comp: CredentialTab },
];

const active = ref("env");
const workspace = ref("");
const workspaceError = ref("");
const shortcutEvents = ref<string[]>([]);

onMounted(async () => {
  try {
    const info = await api.initWorkspace();
    workspace.value = info.path;
  } catch (err) {
    workspaceError.value = (err as SpikeError).message ?? String(err);
  }
  await listen("shortcut-triggered", () => {
    shortcutEvents.value.unshift(`快捷键触发 ${new Date().toLocaleTimeString()}`);
    shortcutEvents.value = shortcutEvents.value.slice(0, 10);
  });
});
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div>
        <h1>QuickNote 技术验证 Spike</h1>
        <p class="muted">仅用于 Phase 0 验证，不包含正式产品逻辑</p>
      </div>
      <div class="workspace">
        <span class="muted">测试工作区</span>
        <code>{{ workspace || workspaceError || "初始化中…" }}</code>
      </div>
    </header>

    <nav class="tabs">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        :class="{ active: active === tab.key }"
        @click="active = tab.key"
      >
        {{ tab.label }}
      </button>
    </nav>

    <main class="tab-body">
      <component :is="tabs.find((t) => t.key === active)?.comp" />
    </main>

    <footer class="app-footer">
      <span>窗口：主窗口</span>
      <span v-if="shortcutEvents.length">最近快捷键：{{ shortcutEvents[0] }}</span>
      <span class="muted">Ctrl+Shift+N 呼出快速记录；关闭窗口不退出应用</span>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}
.app-header {
  display: flex;
  justify-content: space-between;
  gap: 24px;
  padding: 16px 24px 8px;
  align-items: flex-start;
}
h1 {
  font-size: 20px;
  margin: 0 0 4px;
}
.workspace {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 520px;
  text-align: right;
}
.workspace code {
  font-size: 12px;
  word-break: break-all;
}
.tabs {
  display: flex;
  gap: 4px;
  padding: 0 24px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.tabs button {
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  padding: 10px 12px;
  color: var(--text-muted);
  box-shadow: none;
}
.tabs button.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 600;
}
.tab-body {
  flex: 1;
  padding: 20px 24px 32px;
}
.app-footer {
  display: flex;
  gap: 24px;
  padding: 8px 24px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--text-muted);
}
</style>

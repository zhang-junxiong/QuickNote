<script setup lang="ts">
import { onMounted, ref } from "vue";
import EditorTab from "./tabs/EditorTab.vue";
import InlineTab from "./tabs/InlineTab.vue";
import ImeTab from "./tabs/ImeTab.vue";
import PerfTab from "./tabs/PerfTab.vue";
import AssetsTab from "./tabs/AssetsTab.vue";
import { api } from "./lib/api";

const tabs = [
  { key: "editor", label: "1 编辑器与往返", comp: EditorTab },
  { key: "inline", label: "2 行内渲染", comp: InlineTab },
  { key: "ime", label: "3 中文输入法", comp: ImeTab },
  { key: "perf", label: "4 大文档性能", comp: PerfTab },
  { key: "assets", label: "5 图片与附件", comp: AssetsTab },
];
const active = ref("editor");
const workspace = ref("");
const error = ref("");

onMounted(async () => {
  try {
    workspace.value = (await api.initWorkspace()).path;
  } catch (err) {
    error.value = (err as Error).message;
  }
});
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div>
        <h1>QuickNote Phase 0.5 · CodeMirror 6 混合方案</h1>
        <p class="muted">源码为唯一权威数据；行内渲染只加 Decoration，不修改源码</p>
      </div>
      <div class="meta">
        <div class="muted">测试工作区</div>
        <code>{{ workspace || error || "初始化中…" }}</code>
      </div>
    </header>
    <nav class="tabs">
      <button v-for="t in tabs" :key="t.key" :class="{ active: active === t.key }" @click="active = t.key">
        {{ t.label }}
      </button>
    </nav>
    <main class="tab-body">
      <component :is="tabs.find((t) => t.key === active)?.comp" />
    </main>
  </div>
</template>

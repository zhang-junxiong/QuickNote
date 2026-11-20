<script setup lang="ts">
import { onMounted, ref } from "vue";
import EditorTab from "./tabs/EditorTab.vue";
import TableTab from "./tabs/TableTab.vue";
import ImageTab from "./tabs/ImageTab.vue";
import CodeTab from "./tabs/CodeTab.vue";
import InteractionTab from "./tabs/InteractionTab.vue";
import PerfTab from "./tabs/PerfTab.vue";
import { api } from "./lib/api";

const tabs = [
  { key: "editor", label: "1 编辑器与往返", comp: EditorTab },
  { key: "table", label: "2 表格 Widget", comp: TableTab },
  { key: "image", label: "3 图片 Widget", comp: ImageTab },
  { key: "code", label: "4 代码块", comp: CodeTab },
  { key: "interaction", label: "5 光标与交互", comp: InteractionTab },
  { key: "perf", label: "6 性能与 DPI", comp: PerfTab },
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
        <h1>QuickNote Phase 0.6 · CodeMirror 6 编辑体验</h1>
        <p class="muted">源码唯一权威；Widget / Decoration 不修改底层字符</p>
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

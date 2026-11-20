<script setup lang="ts">
import { computed, ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const doc = ref("");
const status = ref("在下方 Widget 中编辑单元格；Tab / Shift+Tab 切换单元格，按钮增删行列。");

const initial = `# 表格 Widget 测试

| 名称 | 数量 | 说明 |
| :--- | ---: | :---: |
| 苹果 | 3 | 水果 |
| 白菜 | 12 | 蔬菜 |

表格源码在 Widget 上方，编辑单元格只会修改对应文本范围。
`;

function onChange(value: string) {
  doc.value = value;
}

const rowCount = computed(() => (doc.value.match(/^\|/gm) ?? []).length);

function loadFixture() {
  editor.value?.setDoc(initial);
  doc.value = initial;
}

function readCounts() {
  const text = editor.value?.getDoc() ?? "";
  doc.value = text;
  const lines = text.split("\n").filter((line) => line.startsWith("|"));
  const cols = lines.length ? (lines[0].match(/\|/g)?.length ?? 0) - 1 : 0;
  status.value = `源码统计：表格行 ${lines.length}，列 ${cols}，字符 ${text.length}`;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" @click="loadFixture">载入表格样本</button>
        <button @click="readCounts">统计源码行列</button>
        <span class="muted">Widget 内支持 Tab / Shift+Tab、+行、-行、+列、-列</span>
      </div>
      <p class="muted">{{ status }}</p>
      <p class="muted">当前源码表格行数：{{ rowCount }}</p>
    </div>

    <CodeMirrorEditor ref="editor" :height="420" :initial="initial" @change="onChange" />

    <div class="panel">
      <h2>当前源码</h2>
      <pre>{{ doc }}</pre>
    </div>
  </section>
</template>

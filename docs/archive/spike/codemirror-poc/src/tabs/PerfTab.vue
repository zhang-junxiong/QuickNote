<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const perf = ref<Array<{ label: string; chars: number; setMs: number; getMs: number; renderOnMs: number; renderOffMs: number }>>([]);
const status = ref("");

function makeLargeDoc(targetBytes: number): string {
  const block = [
    "## 大文档测试段落",
    "",
    "这是一段用于验证大文档性能的中文内容，包含 **粗体**、*斜体* 与 `行内代码`。",
    "",
    "- 列表项一",
    "- 列表项二",
    "",
    "| 列 A | 列 B |",
    "| --- | --- |",
    "| 值 1 | 值 2 |",
    "",
    "```js",
    "console.log('large document');",
    "```",
    "",
  ].join("\n");
  let text = "";
  while (new TextEncoder().encode(text).length < targetBytes) text += block;
  return text;
}

async function measure(targetBytes: number, label: string) {
  if (!editor.value) return;
  const doc = makeLargeDoc(targetBytes);
  status.value = `${label} 载入中…`;
  const t0 = performance.now();
  editor.value.setDoc(doc);
  await new Promise((r) => setTimeout(r, 30));
  const setMs = performance.now() - t0;
  const t1 = performance.now();
  const value = editor.value.getDoc();
  const getMs = performance.now() - t1;

  const r0 = performance.now();
  editor.value.setRenderEnabled(false);
  await new Promise((r) => setTimeout(r, 30));
  const renderOffMs = performance.now() - r0;

  const r1 = performance.now();
  editor.value.setRenderEnabled(true);
  await new Promise((r) => setTimeout(r, 30));
  const renderOnMs = performance.now() - r1;

  perf.value.unshift({
    label,
    chars: value.length,
    setMs: Math.round(setMs),
    getMs: Math.round(getMs),
    renderOffMs: Math.round(renderOffMs),
    renderOnMs: Math.round(renderOnMs),
  });
  status.value = `${label} 完成：set ${Math.round(setMs)}ms，get ${Math.round(getMs)}ms，渲染开 ${Math.round(renderOnMs)}ms / 关 ${Math.round(renderOffMs)}ms`;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>大文档性能（CodeMirror 6 源码 + 行内装饰）</h2>
      <div class="row">
        <button class="primary" @click="measure(100 * 1024, '100KB')">载入 100KB</button>
        <button @click="measure(1024 * 1024, '1MB')">载入 1MB</button>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <table v-if="perf.length" class="grid">
        <thead>
          <tr><th>样本</th><th>字符数</th><th>setDoc</th><th>getDoc</th><th>渲染开</th><th>渲染关</th></tr>
        </thead>
        <tbody>
          <tr v-for="p in perf" :key="p.label">
            <td>{{ p.label }}</td><td>{{ p.chars }}</td><td>{{ p.setMs }} ms</td>
            <td>{{ p.getMs }} ms</td><td>{{ p.renderOnMs }} ms</td><td>{{ p.renderOffMs }} ms</td>
          </tr>
        </tbody>
      </table>
      <p class="muted">输入延迟需人工确认；本表测量载入、读取和渲染开关耗时。</p>
    </div>

    <CodeMirrorEditor ref="editor" initial="# 性能测试&#10;&#10;点击上方按钮载入大文档。" />
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import MilkdownEditor from "../components/MilkdownEditor.vue";

const editor = ref<InstanceType<typeof MilkdownEditor> | null>(null);
const perf = ref<Array<{ label: string; chars: number; setMs: number; getMs: number }>>([]);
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
  await editor.value.setMarkdown(doc);
  const setMs = performance.now() - t0;
  const t1 = performance.now();
  const value = editor.value.getMarkdownText();
  const getMs = performance.now() - t1;
  perf.value.unshift({ label, chars: value.length, setMs: Math.round(setMs), getMs: Math.round(getMs) });
  status.value = `${label} 完成：set ${Math.round(setMs)}ms，get ${Math.round(getMs)}ms`;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>大文档性能（Milkdown parse + serialize）</h2>
      <div class="row">
        <button class="primary" @click="measure(100 * 1024, '100KB')">载入 100KB</button>
        <button @click="measure(1024 * 1024, '1MB')">载入 1MB</button>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <table v-if="perf.length" class="grid">
        <thead><tr><th>样本</th><th>字符数</th><th>setMarkdown</th><th>getMarkdown</th></tr></thead>
        <tbody>
          <tr v-for="p in perf" :key="p.label">
            <td>{{ p.label }}</td><td>{{ p.chars }}</td><td>{{ p.setMs }} ms</td><td>{{ p.getMs }} ms</td>
          </tr>
        </tbody>
      </table>
      <p class="muted">1MB 若长时间无响应，需要记录为失败；输入延迟需人工确认。</p>
    </div>

    <MilkdownEditor ref="editor" initial="# 性能测试&#10;&#10;点击上方按钮载入大文档。" />
  </section>
</template>

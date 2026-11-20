<script setup lang="ts">
import { ref } from "vue";
import { isolateHistory, undo } from "@codemirror/commands";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";
import { api } from "../lib/api";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const results = ref<Array<{ label: string; value: string }>>([]);
const status = ref("");
const zoom = ref(1);

function heap(): string {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? `${(memory.usedJSHeapSize / 1024 / 1024).toFixed(1)} MB` : "WebView2 不暴露 performance.memory";
}

function makeMarkdown(targetBytes: number): string {
  const block = [
    "## 大文档段落",
    "",
    "这是一段用于压力测试的中文内容，包含 **粗体**、*斜体*、`行内代码` 与 [链接](https://example.com)。",
    "",
    "- 列表项一",
    "- 列表项二",
    "",
    "| 列 A | 列 B |",
    "| --- | --- |",
    "| 值 1 | 值 2 |",
    "",
    "```js",
    "console.log('stress');",
    "```",
    "",
  ].join("\n");
  let text = "";
  while (new TextEncoder().encode(text).length < targetBytes) text += block;
  return text;
}

function makeTables(count: number): string {
  const tables: string[] = [];
  for (let i = 0; i < count; i += 1) {
    tables.push(
      `## 表格 ${i}\n\n| 名称 | 数量 | 说明 |\n| --- | ---: | :---: |\n| 项目 ${i} | ${i} | 说明 ${i} |\n`,
    );
  }
  return tables.join("\n");
}

function makeImages(count: number): string {
  const lines = ["# 图片引用压力"];
  for (let i = 0; i < count; i += 1) lines.push(`\n![](assets/images/image-${i}.png)\n`);
  return lines.join("\n");
}

async function measureLargeDocument() {
  if (!editor.value) return;
  const doc = makeMarkdown(1024 * 1024);
  const beforeHeap = heap();
  const t0 = performance.now();
  editor.value.setDoc(doc);
  const dispatchMs = performance.now() - t0;
  const t1 = performance.now();
  const value = editor.value.getDoc();
  const getMs = performance.now() - t1;
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  const paintMs = performance.now() - t0;
  status.value = `1MB：dispatch ${Math.round(dispatchMs)}ms，get ${Math.round(getMs)}ms，首帧 ${Math.round(paintMs)}ms，字符 ${value.length}`;
  results.value.unshift({
    label: "1MB 文档",
    value: `dispatch ${Math.round(dispatchMs)}ms / get ${Math.round(getMs)}ms / 首帧 ${Math.round(paintMs)}ms / ${value.length} 字符 / heap ${beforeHeap} → ${heap()}`,
  });
}

async function measureTyping() {
  if (!editor.value) return;
  const view = editor.value.getView();
  if (!view) return;
  const start = view.state.doc.length;
  const t0 = performance.now();
  for (let i = 0; i < 200; i += 1) {
    view.dispatch({ changes: { from: start + i, insert: "a" } });
  }
  const typingMs = performance.now() - t0;
  status.value = `连续 200 次插入：${Math.round(typingMs)}ms（平均 ${(typingMs / 200).toFixed(2)}ms/次）`;
  results.value.unshift({ label: "连续输入 200 次", value: `${Math.round(typingMs)}ms` });
}

async function measureTypingWithRender() {
  if (!editor.value) return;
  const view = editor.value.getView();
  if (!view) return;
  editor.value.setDoc(makeMarkdown(1024 * 1024));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  const times: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    const t0 = performance.now();
    view.dispatch({ changes: { from: view.state.doc.length, insert: "a" } });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    times.push(performance.now() - t0);
  }
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const max = Math.max(...times);
  results.value.unshift({
    label: "1MB 单次输入 20 次（含装饰刷新）",
    value: `平均 ${avg.toFixed(1)}ms / 最大 ${max.toFixed(1)}ms`,
  });
  status.value = `1MB 单次输入：平均 ${avg.toFixed(1)}ms，最大 ${max.toFixed(1)}ms`;
}

async function measureManyTables() {
  if (!editor.value) return;
  const doc = makeTables(200);
  const t0 = performance.now();
  editor.value.setDoc(doc);
  await new Promise((r) => setTimeout(r, 50));
  const ms = performance.now() - t0;
  const widgets = document.querySelectorAll(".cm-table-widget").length;
  results.value.unshift({
    label: "200 个表格",
    value: `set ${Math.round(ms)}ms / 字符 ${doc.length} / 视口内表格 Widget ${widgets}`,
  });
  status.value = `200 个表格完成：${Math.round(ms)}ms`;
}

async function measureManyImages() {
  if (!editor.value) return;
  const doc = makeImages(500);
  const t0 = performance.now();
  editor.value.setDoc(doc);
  await new Promise((r) => setTimeout(r, 50));
  const ms = performance.now() - t0;
  const widgets = document.querySelectorAll(".cm-image-widget").length;
  results.value.unshift({
    label: "500 个图片引用",
    value: `set ${Math.round(ms)}ms / 字符 ${doc.length} / 视口内图片 Widget ${widgets}`,
  });
  status.value = `500 个图片引用完成：${Math.round(ms)}ms`;
}

async function measureUndoStack() {
  if (!editor.value) return;
  const view = editor.value.getView();
  if (!view) return;
  editor.value.setDoc("# 撤销压力\n\n");
  const before = heap();
  const t0 = performance.now();
  for (let i = 0; i < 500; i += 1) {
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "x" },
      annotations: isolateHistory.of("full"),
    });
  }
  const editMs = performance.now() - t0;
  const t1 = performance.now();
  let undone = 0;
  for (let i = 0; i < 500; i += 1) {
    if (undo(view)) undone += 1;
  }
  const undoMs = performance.now() - t1;
  const after = heap();
  results.value.unshift({
    label: "500 次编辑 + 真实撤销",
    value: `编辑 ${Math.round(editMs)}ms / 撤销 ${undone} 次 ${Math.round(undoMs)}ms / heap ${before} → ${after}`,
  });
  status.value = `撤销栈压力完成：撤销 ${undone} 次后字符 ${view.state.doc.length}`;
}

async function measureLongEditing() {
  if (!editor.value) return;
  const view = editor.value.getView();
  if (!view) return;
  editor.value.setDoc("# 长时间编辑\n\n");
  const before = heap();
  const t0 = performance.now();
  for (let i = 0; i < 5000; i += 1) {
    view.dispatch({ changes: { from: view.state.doc.length, insert: `第 ${i} 行\n` } });
  }
  const ms = performance.now() - t0;
  const after = heap();
  results.value.unshift({
    label: "长时间编辑 5000 次",
    value: `${Math.round(ms)}ms / 字符 ${view.state.doc.length} / heap ${before} → ${after}`,
  });
  status.value = `长时间编辑完成：${Math.round(ms)}ms，heap ${before} → ${after}`;
}

async function applyZoom(factor: number) {
  await api.setZoom(factor);
  zoom.value = factor;
  status.value = `已设置 WebView 缩放 ${factor * 100}%（DPI 代理测试）`;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" @click="measureLargeDocument">1MB 文档</button>
        <button @click="measureTyping">连续输入 200 次</button>
        <button @click="measureTypingWithRender">1MB 单次输入 20 次</button>
        <button @click="measureManyTables">200 个表格</button>
        <button @click="measureManyImages">500 个图片引用</button>
        <button @click="measureUndoStack">500 次编辑 + 撤销栈</button>
        <button @click="measureLongEditing">长时间编辑 5000 次</button>
      </div>
      <div class="row wrap" style="margin-top: 8px">
        <span class="muted">DPI 代理：</span>
        <button @click="applyZoom(1)">100%</button>
        <button @click="applyZoom(1.25)">125%</button>
        <button @click="applyZoom(1.5)">150%</button>
        <button @click="applyZoom(2)">200%</button>
        <span class="muted">当前 {{ zoom * 100 }}%</span>
      </div>
      <p class="muted">{{ status }}</p>
      <table v-if="results.length" class="grid">
        <thead><tr><th>测试</th><th>结果</th></tr></thead>
        <tbody>
          <tr v-for="r in results" :key="r.label"><td>{{ r.label }}</td><td>{{ r.value }}</td></tr>
        </tbody>
      </table>
      <p class="muted">说明：DPI 通过 WebView 缩放代理，未修改系统 DPI 设置。</p>
    </div>

    <CodeMirrorEditor ref="editor" :height="520" initial="# 性能与 DPI&#10;&#10;点击上方按钮执行压力测试。" />
  </section>
</template>

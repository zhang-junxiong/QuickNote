<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";
import { fixtures } from "../lib/fixtures";
import { analyzeFixture, summarize, toMarkdownReport, type RoundTripResult } from "../lib/roundtrip";
import { api } from "../lib/api";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const results = ref<RoundTripResult[]>([]);
const status = ref("");
const running = ref(false);
const integrity = ref<Array<{ id: string; equal: boolean; length: number }>>([]);
const integrityStatus = ref("");
const exportPath = ref("");

async function runRoundTrip() {
  if (!editor.value) return;
  running.value = true;
  status.value = "正在执行 24 样本 setDoc → getDoc…";
  const saved = editor.value.getDoc();
  const list: RoundTripResult[] = [];
  for (const fixture of fixtures) {
    editor.value.setDoc(fixture.markdown);
    await new Promise((r) => setTimeout(r, 20));
    list.push(analyzeFixture(fixture, editor.value.getDoc()));
  }
  editor.value.setDoc(saved);
  results.value = list;
  running.value = false;
  const stats = summarize(list);
  status.value = `完成：${stats.total} 个样本，完全一致 ${stats.exact}，被改写 ${stats.changed}，严格一致率 ${((stats.exact / stats.total) * 100).toFixed(1)}%`;
}

async function verifyIntegrity() {
  if (!editor.value) return;
  const saved = editor.value.getDoc();
  const ids = ["F02", "F05", "F08", "F10", "F14", "F18", "F20", "F24"];
  const checks: Array<{ id: string; equal: boolean; length: number }> = [];
  for (const id of ids) {
    const fixture = fixtures.find((f) => f.id === id);
    if (!fixture) continue;
    editor.value.setDoc(fixture.markdown);
    await new Promise((r) => setTimeout(r, 80));
    const before = editor.value.getDoc();
    editor.value.setSelection(0);
    editor.value.setSelection(before.length);
    await new Promise((r) => setTimeout(r, 80));
    const after = editor.value.getDoc();
    checks.push({ id, equal: before === after, length: after.length });
  }
  editor.value.setDoc(saved);
  integrity.value = checks;
  integrityStatus.value = checks.every((c) => c.equal)
    ? "通过：Widget、Decoration、选区变化均未改变源码"
    : "失败：渲染或选区变化改变了源码";
}

async function exportReport() {
  if (!results.value.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const md = toMarkdownReport("codemirror06", results.value);
  const path = await api.artifactWrite(`cm06-roundtrip-${stamp}.md`, md);
  const jsonPath = await api.artifactWrite(
    `cm06-roundtrip-${stamp}.json`,
    JSON.stringify({ mode: "codemirror06", integrity: integrity.value, results: results.value }, null, 2),
  );
  exportPath.value = `${path}；${jsonPath}`;
}

function loadFixture(fixture: (typeof fixtures)[number]) {
  editor.value?.setDoc(fixture.markdown);
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" :disabled="running" @click="runRoundTrip">
          {{ running ? "执行中…" : "运行 24 样本往返" }}
        </button>
        <button @click="verifyIntegrity">验证 Widget/选区不改源码</button>
        <button :disabled="!results.length" @click="exportReport">导出报告</button>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <p v-if="integrityStatus" :class="integrityStatus.startsWith('通过') ? 'ok' : 'bad'">
        {{ integrityStatus }}
      </p>
      <p v-if="exportPath" class="muted">证据：<code>{{ exportPath }}</code></p>
    </div>

    <CodeMirrorEditor ref="editor" :height="460" initial="# QuickNote 0.6&#10;&#10;表格、图片、代码块 Widget 见对应标签页。" />

    <div class="panel" v-if="results.length">
      <h2>往返结果</h2>
      <table class="grid">
        <thead><tr><th>ID</th><th>用例</th><th>结果</th><th>差异</th></tr></thead>
        <tbody>
          <tr v-for="r in results" :key="r.id">
            <td>{{ r.id }}</td><td>{{ r.name }}</td>
            <td :class="r.exact ? 'ok' : 'bad'">{{ r.exact ? "一致" : "改写" }}</td>
            <td>{{ r.markerDelta.join("; ") }} {{ r.missingTokens.join(" / ") }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel" v-if="integrity.length">
      <h2>渲染完整性</h2>
      <table class="grid">
        <thead><tr><th>样本</th><th>长度</th><th>结果</th></tr></thead>
        <tbody>
          <tr v-for="c in integrity" :key="c.id">
            <td>{{ c.id }}</td><td>{{ c.length }}</td>
            <td :class="c.equal ? 'ok' : 'bad'">{{ c.equal ? "一致" : "不一致" }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel">
      <h2>快速载入样本</h2>
      <div class="row wrap">
        <button v-for="f in fixtures" :key="f.id" @click="loadFixture(f)">{{ f.id }} {{ f.name }}</button>
      </div>
    </div>
  </section>
</template>

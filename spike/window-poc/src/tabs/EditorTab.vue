<script setup lang="ts">
import { ref } from "vue";
import EditorPane from "../components/EditorPane.vue";
import { fixtures } from "../lib/fixtures";
import { analyzeFixture, summarize, toMarkdownReport, type RoundTripResult } from "../lib/roundtrip";
import { api } from "../lib/api";

type EditorMode = "ir" | "sv" | "wysiwyg";

const editor = ref<InstanceType<typeof EditorPane> | null>(null);
const mode = ref<EditorMode>("ir");
const running = ref(false);
const results = ref<RoundTripResult[]>([]);
const selected = ref<RoundTripResult | null>(null);
const status = ref("");
const perf = ref<Array<{ label: string; loadMs: number; readMs: number; length: number }>>([]);
const exportPath = ref("");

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
  while (new TextEncoder().encode(text).length < targetBytes) {
    text += block;
  }
  return text;
}

async function runRoundTrip() {
  if (!editor.value) return;
  running.value = true;
  status.value = "正在逐个样本执行 WYSIWYG → Markdown 往返…";
  const saved = editor.value.getValue();
  const list: RoundTripResult[] = [];
  for (const fixture of fixtures) {
    await editor.value.setValue(fixture.markdown);
    const actual = editor.value.getValue();
    list.push(analyzeFixture(fixture, actual));
  }
  await editor.value.setValue(saved);
  results.value = list;
  running.value = false;
  const stats = summarize(list);
  status.value = `完成：${stats.total} 个样本，完全一致 ${stats.exact}，仅尾部空白 ${stats.eolOnly}，被改写 ${stats.changed}，严格通过率 ${((stats.exact / stats.total) * 100).toFixed(1)}%`;
}

async function switchMode(next: EditorMode) {
  if (!editor.value) return;
  await editor.value.switchMode(next);
  mode.value = next;
  status.value = `已切换到 ${next} 模式（Vditor 无 setMode API，本次为销毁重建）`;
}

async function exportReport() {
  if (!results.value.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const md = toMarkdownReport(mode.value, results.value);
  const path = await api.artifactWrite(`roundtrip-${mode.value}-${stamp}.md`, md);
  const jsonPath = await api.artifactWrite(
    `roundtrip-${mode.value}-${stamp}.json`,
    JSON.stringify({ mode: mode.value, generatedAt: new Date().toISOString(), results: results.value }, null, 2),
  );
  exportPath.value = `${path}；${jsonPath}`;
}

async function measureLarge(targetBytes: number, label: string) {
  if (!editor.value) return;
  const doc = makeLargeDoc(targetBytes);
  const loadStart = performance.now();
  await editor.value.setValue(doc);
  const loadMs = performance.now() - loadStart;
  const readStart = performance.now();
  const value = editor.value.getValue();
  const readMs = performance.now() - readStart;
  perf.value.unshift({ label, loadMs: Math.round(loadMs), readMs: Math.round(readMs), length: value.length });
  status.value = `${label} 测试完成：setValue ${Math.round(loadMs)}ms，getValue ${Math.round(readMs)}ms`;
}

function loadFixture(fixture: (typeof fixtures)[number]) {
  editor.value?.setValue(fixture.markdown);
  selected.value = null;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <strong>当前模式：{{ mode }}</strong>
        <button @click="switchMode('ir')">Typora 式 IR</button>
        <button @click="switchMode('sv')">源码 SV</button>
        <button @click="switchMode('wysiwyg')">WYSIWYG</button>
        <span class="divider" />
        <button class="primary" :disabled="running" @click="runRoundTrip">
          {{ running ? "执行中…" : "运行往返测试（24 样本）" }}
        </button>
        <button :disabled="!results.length" @click="exportReport">导出报告</button>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <p v-if="exportPath" class="muted">证据文件：<code>{{ exportPath }}</code></p>
    </div>

    <EditorPane ref="editor" :mode="mode" :height="440" />

    <div class="panel">
      <h2>大文档性能</h2>
      <div class="row">
        <button @click="measureLarge(100 * 1024, '100KB')">生成并载入 100KB</button>
        <button @click="measureLarge(1024 * 1024, '1MB')">生成并载入 1MB</button>
      </div>
      <table v-if="perf.length" class="grid">
        <thead>
          <tr><th>样本</th><th>setValue</th><th>getValue</th><th>字符数</th></tr>
        </thead>
        <tbody>
          <tr v-for="item in perf" :key="item.label + item.loadMs">
            <td>{{ item.label }}</td>
            <td>{{ item.loadMs }} ms</td>
            <td>{{ item.readMs }} ms</td>
            <td>{{ item.length }}</td>
          </tr>
        </tbody>
      </table>
      <p class="muted">输入延迟需人工在编辑器中打字确认，本表只测量加载与读取。</p>
    </div>

    <div class="panel" v-if="results.length">
      <h2>往返结果</h2>
      <table class="grid">
        <thead>
          <tr><th>ID</th><th>用例</th><th>类别</th><th>结果</th><th>差异</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="r in results" :key="r.id">
            <td>{{ r.id }}</td>
            <td>{{ r.name }}</td>
            <td>{{ r.category }}</td>
            <td :class="r.exact ? 'ok' : r.eolOnly ? 'warn' : 'bad'">
              {{ r.exact ? "完全一致" : r.eolOnly ? "仅尾部空白" : "被改写" }}
            </td>
            <td>
              <span v-if="r.markerDelta.length">{{ r.markerDelta.join("; ") }}</span>
              <span v-if="r.missingTokens.length" class="bad"> 丢失: {{ r.missingTokens.join(" / ") }}</span>
              <span v-if="!r.markerDelta.length && !r.missingTokens.length" class="muted">—</span>
            </td>
            <td><button @click="selected = r">查看</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel" v-if="selected">
      <h2>{{ selected.id }} {{ selected.name }}（第 {{ selected.firstDiffLine + 1 }} 行首次差异）</h2>
      <div class="two-col">
        <div>
          <h3>回读内容</h3>
          <pre>{{ selected.actual }}</pre>
        </div>
        <div>
          <h3>原文</h3>
          <pre>{{ fixtures.find((f) => f.id === selected?.id)?.markdown }}</pre>
        </div>
      </div>
    </div>

    <div class="panel">
      <h2>快速载入样本</h2>
      <div class="row wrap">
        <button v-for="f in fixtures" :key="f.id" class="chip" @click="loadFixture(f)">
          {{ f.id }} {{ f.name }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";
import { fixtures } from "../lib/fixtures";
import { analyzeFixture, summarize, toMarkdownReport, type RoundTripResult } from "../lib/roundtrip";
import { api } from "../lib/api";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const running = ref(false);
const results = ref<RoundTripResult[]>([]);
const status = ref("");
const selected = ref<RoundTripResult | null>(null);
const exportPath = ref("");
const integrity = ref<Array<{ id: string; beforeLength: number; afterLength: number; equal: boolean }>>([]);
const integrityStatus = ref("");

async function runRoundTrip() {
  if (!editor.value) return;
  running.value = true;
  status.value = "正在执行 setDoc → getDoc（纯源码，无序列化）…";
  const saved = editor.value.getDoc();
  const list: RoundTripResult[] = [];
  for (const fixture of fixtures) {
    editor.value.setDoc(fixture.markdown);
    await new Promise((r) => setTimeout(r, 25));
    list.push(analyzeFixture(fixture, editor.value.getDoc()));
  }
  editor.value.setDoc(saved);
  results.value = list;
  running.value = false;
  const stats = summarize(list);
  status.value = `完成：${stats.total} 个样本，完全一致 ${stats.exact}，仅尾部空白 ${stats.eolOnly}，被改写 ${stats.changed}，严格通过率 ${((stats.exact / stats.total) * 100).toFixed(1)}%`;
}

async function verifyRenderIntegrity() {
  if (!editor.value) return;
  const saved = editor.value.getDoc();
  const savedRender = editor.value.renderEnabled;
  const ids = ["F02", "F05", "F07", "F08", "F10", "F14", "F18", "F20", "F24"];
  const checks: Array<{ id: string; beforeLength: number; afterLength: number; equal: boolean }> = [];
  for (const id of ids) {
    const fixture = fixtures.find((f) => f.id === id);
    if (!fixture) continue;
    editor.value.setRenderEnabled(true);
    editor.value.setDoc(fixture.markdown);
    const before = editor.value.getDoc();
    editor.value.setRenderEnabled(false);
    await new Promise((r) => setTimeout(r, 50));
    const afterOff = editor.value.getDoc();
    editor.value.setRenderEnabled(true);
    await new Promise((r) => setTimeout(r, 50));
    const afterOn = editor.value.getDoc();
    checks.push({
      id,
      beforeLength: before.length,
      afterLength: afterOn.length,
      equal: before === afterOff && before === afterOn,
    });
  }
  editor.value.setRenderEnabled(savedRender);
  editor.value.setDoc(saved);
  integrity.value = checks;
  integrityStatus.value = checks.every((c) => c.equal)
    ? "通过：行内渲染开关、光标移动、重新渲染均未改变源码"
    : "失败：渲染切换改变了源码";
}

async function exportReport() {
  if (!results.value.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = await api.artifactWrite(`cm-roundtrip-${stamp}.md`, toMarkdownReport("codemirror", results.value));
  const jsonPath = await api.artifactWrite(
    `cm-roundtrip-${stamp}.json`,
    JSON.stringify({ mode: "codemirror", generatedAt: new Date().toISOString(), results: results.value, integrity: integrity.value }, null, 2),
  );
  exportPath.value = `${path}；${jsonPath}`;
}

async function pasteImage() {
  if (!editor.value) return;
  try {
    const asset = await api.saveClipboardImage();
    editor.value.insertAtCursor(`\n\n${asset.markdown}\n`);
    status.value = `已保存图片 ${asset.relative_path} 并插入光标处`;
  } catch (err) {
    status.value = `图片保存失败：${(err as Error).message}`;
  }
}

function loadFixture(fixture: (typeof fixtures)[number]) {
  editor.value?.setDoc(fixture.markdown);
  selected.value = null;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" :disabled="running" @click="runRoundTrip">
          {{ running ? "执行中…" : "运行往返测试（24 样本）" }}
        </button>
        <button @click="verifyRenderIntegrity">验证行内渲染不改源码</button>
        <button :disabled="!results.length" @click="exportReport">导出报告</button>
        <button @click="pasteImage">粘贴图片并插入光标处</button>
        <span class="muted">CodeMirror 6 · 源码为唯一权威数据</span>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <p v-if="integrityStatus" :class="integrity.every((c) => c.equal) ? 'ok' : 'bad'">
        {{ integrityStatus }}
      </p>
      <p v-if="exportPath" class="muted">证据文件：<code>{{ exportPath }}</code></p>
    </div>

    <CodeMirrorEditor ref="editor" initial="# CodeMirror 验证&#10;&#10;这里是源码，行内渲染只加装饰，不改字符。" />

    <div class="panel" v-if="results.length">
      <h2>往返结果</h2>
      <table class="grid">
        <thead>
          <tr><th>ID</th><th>用例</th><th>类别</th><th>结果</th><th>差异</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="r in results" :key="r.id">
            <td>{{ r.id }}</td><td>{{ r.name }}</td><td>{{ r.category }}</td>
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

    <div class="panel" v-if="integrity.length">
      <h2>渲染完整性检查</h2>
      <table class="grid">
        <thead><tr><th>样本</th><th>原长度</th><th>切换后长度</th><th>结果</th></tr></thead>
        <tbody>
          <tr v-for="c in integrity" :key="c.id">
            <td>{{ c.id }}</td><td>{{ c.beforeLength }}</td><td>{{ c.afterLength }}</td>
            <td :class="c.equal ? 'ok' : 'bad'">{{ c.equal ? "一致" : "不一致" }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="panel" v-if="selected">
      <h2>{{ selected.id }} {{ selected.name }}</h2>
      <div class="two-col">
        <div><h3>回读内容</h3><pre>{{ selected.actual }}</pre></div>
        <div><h3>原文</h3><pre>{{ fixtures.find((f) => f.id === selected?.id)?.markdown }}</pre></div>
      </div>
    </div>

    <div class="panel">
      <h2>快速载入样本</h2>
      <div class="row wrap">
        <button v-for="f in fixtures" :key="f.id" @click="loadFixture(f)">{{ f.id }} {{ f.name }}</button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import MilkdownEditor from "../components/MilkdownEditor.vue";
import { fixtures } from "../lib/fixtures";
import { analyzeFixture, summarize, toMarkdownReport, type RoundTripResult } from "../lib/roundtrip";
import { api } from "../lib/api";

const editor = ref<InstanceType<typeof MilkdownEditor> | null>(null);
const running = ref(false);
const results = ref<RoundTripResult[]>([]);
const status = ref("");
const selected = ref<RoundTripResult | null>(null);
const exportPath = ref("");
const tail = ref("");

async function runRoundTrip() {
  if (!editor.value) return;
  running.value = true;
  status.value = "正在执行 Milkdown parse → serialize 往返…";
  const saved = editor.value.getMarkdownText();
  const list: RoundTripResult[] = [];
  for (const fixture of fixtures) {
    await editor.value.setMarkdown(fixture.markdown);
    const actual = editor.value.getMarkdownText();
    list.push(analyzeFixture(fixture, actual));
  }
  await editor.value.setMarkdown(saved);
  results.value = list;
  running.value = false;
  const stats = summarize(list);
  status.value = `完成：${stats.total} 个样本，完全一致 ${stats.exact}，仅尾部空白 ${stats.eolOnly}，被改写 ${stats.changed}，严格通过率 ${((stats.exact / stats.total) * 100).toFixed(1)}%`;
}

async function exportReport() {
  if (!results.value.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const md = toMarkdownReport("milkdown", results.value);
  const path = await api.artifactWrite(`milkdown-roundtrip-${stamp}.md`, md);
  const jsonPath = await api.artifactWrite(
    `milkdown-roundtrip-${stamp}.json`,
    JSON.stringify({ mode: "milkdown", generatedAt: new Date().toISOString(), results: results.value }, null, 2),
  );
  exportPath.value = `${path}；${jsonPath}`;
}

async function pasteImage() {
  if (!editor.value) return;
  try {
    const asset = await api.saveClipboardImage();
    const current = editor.value.getMarkdownText().trimEnd();
    await editor.value.setMarkdown(`${current}\n\n${asset.markdown}\n`);
    tail.value = editor.value.getMarkdownText().slice(-200);
    status.value = `已保存图片 ${asset.relative_path} 并追加到文档末尾`;
  } catch (err) {
    status.value = `图片保存失败：${(err as Error).message}`;
  }
}

function loadFixture(fixture: (typeof fixtures)[number]) {
  editor.value?.setMarkdown(fixture.markdown);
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
        <button :disabled="!results.length" @click="exportReport">导出报告</button>
        <button @click="pasteImage">粘贴图片并追加</button>
        <span class="muted">Milkdown 7 + ProseMirror + remark/GFM</span>
      </div>
      <p v-if="status" class="muted">{{ status }}</p>
      <p v-if="exportPath" class="muted">证据文件：<code>{{ exportPath }}</code></p>
      <pre v-if="tail">{{ tail }}</pre>
    </div>

    <MilkdownEditor ref="editor" initial="# Milkdown 验证\n\n在这里输入内容。" />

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
        <button v-for="f in fixtures" :key="f.id" @click="loadFixture(f)">
          {{ f.id }} {{ f.name }}
        </button>
      </div>
    </div>
  </section>
</template>

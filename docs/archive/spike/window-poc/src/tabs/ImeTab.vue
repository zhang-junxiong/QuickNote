<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import EditorPane from "../components/EditorPane.vue";
import { imeSentences } from "../lib/fixtures";
import { api } from "../lib/api";

interface ImeEvent {
  t: number;
  source: "vditor" | "native";
  type: string;
  data: string;
  isComposing: boolean;
  inputType: string;
  key: string;
  textLength: number;
  caretTextOffset: number;
}

const pane = ref<InstanceType<typeof EditorPane> | null>(null);
const nativeEl = ref<HTMLDivElement | null>(null);
const logging = ref(false);
const events = ref<ImeEvent[]>([]);
const exported = ref("");
const startedAt = ref(0);
const sentenceIndex = ref(0);

function caretOffset(el: HTMLElement): number {
  try {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return -1;
    const range = selection.getRangeAt(0).cloneRange();
    range.selectNodeContents(el);
    range.setEnd(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset);
    return range.toString().length;
  } catch {
    return -1;
  }
}

const attachedElements = new WeakSet<HTMLElement>();

function attach(el: HTMLElement | null, source: "vditor" | "native") {
  if (!el || attachedElements.has(el)) return;
  attachedElements.add(el);
  const types = ["compositionstart", "compositionupdate", "compositionend", "input", "beforeinput", "keydown"];
  types.forEach((type) => {
    el.addEventListener(
      type,
      (event) => {
        if (!logging.value) return;
        const target = event.target as HTMLElement | null;
        if (source === "vditor" && !target?.closest(".vditor-reset")) return;
        const ev = event as InputEvent & KeyboardEvent;
        events.value.push({
          t: Math.round(performance.now() - startedAt.value),
          source,
          type,
          data: ev.data ?? "",
          isComposing: Boolean(ev.isComposing) || type.startsWith("composition"),
          inputType: ev.inputType ?? "",
          key: ev.key ?? "",
          textLength: (el.innerText ?? "").length,
          caretTextOffset: caretOffset(el),
        });
      },
      true,
    );
  });
}

async function start() {
  events.value = [];
  exported.value = "";
  startedAt.value = performance.now();
  logging.value = true;
  sentenceIndex.value = 0;
  await nextTick();
  // 监听宿主容器，避免 Vditor 聚焦时替换 contenteditable 导致监听器失效
  attach(pane.value?.getHostElement() ?? null, "vditor");
  attach(nativeEl.value, "native");
}

function stop() {
  logging.value = false;
}

function clearLog() {
  events.value = [];
  exported.value = "";
}

async function exportLog() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const payload = {
    generatedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    vditorMode: pane.value?.getMode(),
    eventCount: events.value.length,
    compositionStart: events.value.filter((e) => e.type === "compositionstart").length,
    compositionEnd: events.value.filter((e) => e.type === "compositionend").length,
    inputEvents: events.value.filter((e) => e.type === "input").length,
    events: events.value,
  };
  const path = await api.artifactWrite(`ime-${stamp}.json`, JSON.stringify(payload, null, 2));
  exported.value = path;
  stop();
}

function nextSentence() {
  sentenceIndex.value = (sentenceIndex.value + 1) % imeSentences.length;
}

onMounted(async () => {
  await pane.value?.waitReady();
  attach(pane.value?.getHostElement() ?? null, "vditor");
  attach(nativeEl.value, "native");
});
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>中文输入法验证（人工输入 + 事件日志）</h2>
      <ol class="steps">
        <li>点击“开始记录”，然后在下方 Vditor 编辑区用微软拼音逐句输入。</li>
        <li>输入过程中测试：候选词选择、删除、回车换行、在列表项内输入、行首/行尾输入、输入中点击别处。</li>
        <li>再在“原生 contenteditable 对照组”重复一次，用于区分 Vditor 问题与 WebView2 问题。</li>
        <li>停止记录并导出 JSON；导出文件会写入 <code>spike/artifacts/</code>。</li>
      </ol>
      <div class="row">
        <button class="primary" @click="start">开始记录</button>
        <button @click="stop">停止记录</button>
        <button @click="clearLog">清空日志</button>
        <button :disabled="!events.length" @click="exportLog">导出 JSON</button>
        <span class="muted">已记录 {{ events.length }} 个事件</span>
      </div>
      <p v-if="exported" class="muted">证据文件：<code>{{ exported }}</code></p>
    </div>

    <div class="panel">
      <h2>测试句子</h2>
      <p class="sentence">{{ imeSentences[sentenceIndex] }}</p>
      <div class="row">
        <button @click="nextSentence">换一句</button>
        <button
          @click="pane?.setValue(imeSentences[sentenceIndex] + '\n'); pane?.getEditableElement()?.focus()"
        >
          载入该句并聚焦（仅供对照，不算真实 IME 证据）
        </button>
      </div>
    </div>

    <div class="panel">
      <h2>Vditor（IR 模式）输入区</h2>
      <EditorPane ref="pane" mode="ir" :height="300" />
    </div>

    <div class="panel">
      <h2>原生 contenteditable 对照组</h2>
      <div ref="nativeEl" class="native-editable" contenteditable="true" spellcheck="false">
        在这里输入中文，作为 WebView2 基线对照。
      </div>
    </div>

    <div class="panel">
      <h2>事件流（最近 200 条）</h2>
      <div class="log-scroll">
        <table class="grid">
          <thead>
            <tr>
              <th>t(ms)</th><th>来源</th><th>类型</th><th>data</th><th>composing</th><th>长度</th><th>光标</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(e, i) in events.slice(-200)" :key="i">
              <td>{{ e.t }}</td>
              <td>{{ e.source }}</td>
              <td>{{ e.type }}</td>
              <td>{{ e.data }}</td>
              <td>{{ e.isComposing ? "是" : "" }}</td>
              <td>{{ e.textLength }}</td>
              <td>{{ e.caretTextOffset }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!events.length" class="muted">尚未记录事件</p>
    </div>
  </section>
</template>

<style scoped>
.sentence {
  font-size: 18px;
  background: var(--soft);
  border: 1px dashed var(--line);
  border-radius: 6px;
  padding: 12px 16px;
}
.native-editable {
  min-height: 120px;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 16px;
  background: #fff;
  outline: none;
}
.log-scroll {
  max-height: 320px;
  overflow: auto;
}
.steps {
  margin: 0 0 12px 20px;
  line-height: 1.8;
  color: var(--text-muted);
}
</style>

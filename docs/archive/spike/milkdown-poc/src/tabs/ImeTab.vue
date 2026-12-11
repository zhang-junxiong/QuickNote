<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import MilkdownEditor from "../components/MilkdownEditor.vue";
import { imeSentences } from "../lib/fixtures";
import { api } from "../lib/api";

interface ImeEvent {
  t: number;
  source: "milkdown" | "native";
  type: string;
  data: string;
  isComposing: boolean;
  inputType: string;
  key: string;
  textLength: number;
  caretTextOffset: number;
}

const editor = ref<InstanceType<typeof MilkdownEditor> | null>(null);
const nativeEl = ref<HTMLDivElement | null>(null);
const logging = ref(false);
const events = ref<ImeEvent[]>([]);
const exported = ref("");
const startedAt = ref(0);
const sentenceIndex = ref(0);
const attached = new WeakSet<HTMLElement>();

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

function attach(el: HTMLElement | null, source: "milkdown" | "native") {
  if (!el || attached.has(el)) return;
  attached.add(el);
  const types = ["compositionstart", "compositionupdate", "compositionend", "input", "beforeinput", "keydown"];
  types.forEach((type) => {
    el.addEventListener(
      type,
      (event) => {
        if (!logging.value) return;
        const target = event.target as HTMLElement | null;
        if (source === "milkdown" && !target?.closest(".ProseMirror")) return;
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
  await nextTick();
  attach(editor.value?.getHostElement() ?? null, "milkdown");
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
    editor: "milkdown",
    eventCount: events.value.length,
    compositionStart: events.value.filter((e) => e.type === "compositionstart").length,
    compositionEnd: events.value.filter((e) => e.type === "compositionend").length,
    inputEvents: events.value.filter((e) => e.type === "input").length,
    events: events.value,
  };
  exported.value = await api.artifactWrite(`milkdown-ime-${stamp}.json`, JSON.stringify(payload, null, 2));
  stop();
}

function nextSentence() {
  sentenceIndex.value = (sentenceIndex.value + 1) % imeSentences.length;
}

onMounted(async () => {
  await editor.value?.waitReady();
  attach(editor.value?.getHostElement() ?? null, "milkdown");
  attach(nativeEl.value, "native");
});
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>中文输入法验证（Milkdown / ProseMirror）</h2>
      <ol class="muted">
        <li>点击“开始记录”，在 Milkdown 编辑区用微软拼音输入 1–3 句中文。</li>
        <li>测试候选词、删除、换行、列表内输入、行首行尾、输入中点击别处。</li>
        <li>在原生 contenteditable 对照组重复一次。</li>
        <li>导出 JSON，写入 <code>spike/milkdown-poc/artifacts/</code>。</li>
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
      <p>{{ imeSentences[sentenceIndex] }}</p>
      <button @click="nextSentence">换一句</button>
    </div>

    <div class="panel">
      <h2>Milkdown 输入区</h2>
      <MilkdownEditor ref="editor" initial="# IME 测试&#10;&#10;请在这里输入中文。" />
    </div>

    <div class="panel">
      <h2>原生 contenteditable 对照组</h2>
      <div ref="nativeEl" class="native-editable" contenteditable="true" spellcheck="false">
        在这里输入中文，作为 WebView2 基线对照。
      </div>
    </div>

    <div class="panel">
      <h2>事件流（最近 200 条）</h2>
      <div style="max-height: 320px; overflow: auto">
        <table class="grid">
          <thead>
            <tr><th>t(ms)</th><th>来源</th><th>类型</th><th>data</th><th>composing</th><th>长度</th><th>光标</th></tr>
          </thead>
          <tbody>
            <tr v-for="(e, i) in events.slice(-200)" :key="i">
              <td>{{ e.t }}</td><td>{{ e.source }}</td><td>{{ e.type }}</td>
              <td>{{ e.data }}</td><td>{{ e.isComposing ? "是" : "" }}</td>
              <td>{{ e.textLength }}</td><td>{{ e.caretTextOffset }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!events.length" class="muted">尚未记录事件</p>
    </div>
  </section>
</template>

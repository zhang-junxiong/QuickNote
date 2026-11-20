<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";
import { fixtures } from "../lib/fixtures";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const renderOn = ref(true);
const docBefore = ref("");
const docAfter = ref("");
const message = ref("");

async function toggleRender() {
  if (!editor.value) return;
  const before = editor.value.getDoc();
  renderOn.value = !renderOn.value;
  editor.value.setRenderEnabled(renderOn.value);
  await new Promise((r) => setTimeout(r, 120));
  const after = editor.value.getDoc();
  docBefore.value = before;
  docAfter.value = after;
  message.value =
    before === after
      ? `通过：渲染${renderOn.value ? "开启" : "关闭"}后源码完全一致（${after.length} 字符）`
      : "失败：渲染切换改变了源码";
}

function loadSample(id: string) {
  const fixture = fixtures.find((f) => f.id === id);
  if (fixture) editor.value?.setDoc(fixture.markdown);
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>行内渲染开关与源码完整性</h2>
      <div class="row wrap">
        <button class="primary" @click="toggleRender">
          {{ renderOn ? "关闭行内渲染" : "开启行内渲染" }}
        </button>
        <button @click="loadSample('F10')">载入硬换行样本 F10</button>
        <button @click="loadSample('F14')">载入缩进代码 F14</button>
        <button @click="loadSample('F18')">载入引用式链接 F18</button>
      </div>
      <p :class="message.startsWith('通过') ? 'ok' : message ? 'bad' : 'muted'">{{ message || "切换渲染后比较 doc.toString()" }}</p>
      <p class="muted">
        当前渲染状态：<strong>{{ renderOn ? "开启" : "关闭" }}</strong>。
        行内渲染使用 CodeMirror Decoration，仅改变显示样式，不替换、不序列化源码。
      </p>
    </div>

    <CodeMirrorEditor ref="editor" :render="true" initial="# 行内渲染验证&#10;&#10;- [ ] 任务列表&#10;&#10;> 引用&#10;&#10;第一行末尾两个空格  &#10;第二行" />

    <div class="panel" v-if="docBefore">
      <h2>源码对比</h2>
      <div class="two-col">
        <div><h3>切换前</h3><pre>{{ docBefore }}</pre></div>
        <div><h3>切换后</h3><pre>{{ docAfter }}</pre></div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import MilkdownEditor from "../components/MilkdownEditor.vue";

const editor = ref<InstanceType<typeof MilkdownEditor> | null>(null);
const source = ref("");
const showSource = ref(false);
const status = ref("");

function readSource() {
  source.value = editor.value?.getMarkdownText() ?? "";
  showSource.value = true;
  status.value = "已从 WYSIWYG 读取 Markdown（replaceAll 会重建 EditorState）";
}

async function applySource() {
  await editor.value?.setMarkdown(source.value);
  showSource.value = false;
  status.value = "已从源码写回 WYSIWYG；历史栈被重建，撤销不可跨模式";
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <h2>源码模式与编辑历史</h2>
      <div class="row wrap">
        <button class="primary" @click="readSource">WYSIWYG → 源码区</button>
        <button @click="applySource">源码区 → WYSIWYG</button>
      </div>
      <p class="muted">
        Milkdown 使用 ProseMirror 文档模型，源码区只是序列化结果。写回时调用
        <code>replaceAll(md, true)</code>，会创建新的 EditorState，撤销历史被清空。
      </p>
      <p v-if="status" class="muted">{{ status }}</p>
    </div>

    <div class="panel" v-if="showSource">
      <h2>源码区</h2>
      <textarea v-model="source" rows="16" style="width: 100%; font-family: 'Cascadia Mono', Consolas, monospace" />
    </div>

    <MilkdownEditor ref="editor" initial="# 源码模式验证\n\n在 WYSIWYG 中输入，然后读取源码。" />
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import CodeMirrorEditor from "../components/CodeMirrorEditor.vue";

const editor = ref<InstanceType<typeof CodeMirrorEditor> | null>(null);
const doc = ref("");
const status = ref("代码块头部显示语言标识与复制按钮；源码围栏和语言标识不会被改写。");

const initial = `# 代码块测试

\`\`\`ts
const answer: number = 42;
function greet(name: string) {
  return \`Hello, \${name}\`;
}
\`\`\`

\`\`\`python
def add(a, b):
    return a + b
\`\`\`

\`\`\`rust
fn main() {
    println!("hello");
}
\`\`\`
`;

function loadFixture() {
  editor.value?.setDoc(initial);
  doc.value = initial;
}

function updateDoc(value: string) {
  doc.value = value;
}

async function copyAllCodeBlocks() {
  const text = editor.value?.getDoc() ?? "";
  const blocks = [...text.matchAll(/```([^\n]*)\n([\s\S]*?)```/g)].map((m) => m[2]);
  if (!blocks.length) {
    status.value = "没有找到代码块";
    return;
  }
  await navigator.clipboard.writeText(blocks.join("\n\n"));
  status.value = `已复制 ${blocks.length} 个代码块内容（不含围栏）`;
}

function countHighlightSpans() {
  const spans = document.querySelectorAll(".cm-content .tok-keyword, .cm-content .tok-string, .cm-content .tok-number, .cm-content .tok-comment");
  status.value = `语法高亮 token 数：${spans.length}`;
}
</script>

<template>
  <section class="stack">
    <div class="panel">
      <div class="row wrap">
        <button class="primary" @click="loadFixture">载入代码块样本</button>
        <button @click="copyAllCodeBlocks">复制所有代码</button>
        <button @click="countHighlightSpans">统计高亮 token</button>
      </div>
      <p class="muted">{{ status }}</p>
    </div>

    <CodeMirrorEditor ref="editor" :height="480" :initial="initial" @change="updateDoc" />

    <div class="panel">
      <h2>当前源码</h2>
      <pre>{{ doc }}</pre>
    </div>
  </section>
</template>

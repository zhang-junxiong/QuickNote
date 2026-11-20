<script setup lang="ts">
import { ref } from "vue";
import MarkdownEditor from "./MarkdownEditor.vue";

const sample = `# 编辑器挂载试验

这是 M1 的最小 CodeMirror 6 挂载验证，**不包含**表格、图片、代码块 Widget。
内容只保存在内存中，刷新页面后重置。

## 验证点

- Markdown 语法解析
- 中文输入与光标
- Ctrl+Z / Ctrl+Y（撤销历史默认 100 步）
- 源码模式（当前即源码，M3 提供行内渲染）

| 项目 | 状态 |
| --- | --- |
| 编辑器内核 | CodeMirror 6 |
| 数据来源 | Markdown 源码 |
| 保存 | M2 |

\`\`\`ts
const note = "Markdown 源码是唯一权威数据";
\`\`\`
`;

const content = ref(sample);
const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null);

function reset() {
  content.value = sample;
}

function undo() {
  editor.value?.undo();
}

function redo() {
  editor.value?.redo();
}
</script>

<template>
  <div class="lab-page">
    <header class="lab-header">
      <div>
        <h1>编辑器挂载试验</h1>
        <p class="muted">
          M1 只验证 CodeMirror 6 挂载、撤销历史和中文输入；行内渲染与 Widget 属于 M3。
        </p>
      </div>
      <RouterLink class="btn" to="/">返回主窗口</RouterLink>
    </header>

    <section class="panel lab-panel">
      <div class="row wrap lab-actions">
        <button class="btn" @click="undo">撤销</button>
        <button class="btn" @click="redo">重做</button>
        <button class="btn" @click="reset">恢复示例</button>
        <span class="muted">{{ content.length }} 字符 · 仅内存</span>
      </div>
      <div class="lab-editor">
        <MarkdownEditor ref="editor" v-model="content" height="460px" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.lab-page {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  padding: var(--space-5);
  gap: var(--space-4);
  background: var(--color-bg);
}

.lab-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.lab-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.lab-header p {
  margin: 0;
  max-width: 720px;
  line-height: 1.7;
}

.lab-panel {
  padding: var(--space-3);
}

.lab-actions {
  align-items: center;
  padding: 0 var(--space-2) var(--space-3);
}

.lab-editor {
  height: 460px;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
</style>

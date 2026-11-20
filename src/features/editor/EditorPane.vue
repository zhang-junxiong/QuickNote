<script setup lang="ts">
import { computed } from "vue";
import { useWorkspaceStore } from "@/stores/workspace";
import MarkdownEditor from "./MarkdownEditor.vue";

const workspace = useWorkspaceStore();

const title = computed(() => workspace.selectedSummary?.title ?? "未选择笔记");
const noteContent = computed(() => workspace.selectedNote?.content ?? "");
</script>

<template>
  <section class="editor-pane">
    <header class="editor-header">
      <div class="editor-title-block">
        <h2>{{ title }}</h2>
        <p v-if="workspace.selectedSummary" class="muted mono">
          {{ workspace.selectedSummary.relativePath }}
        </p>
        <p v-else class="muted">从中间列表选择一篇笔记进行只读预览</p>
      </div>
      <div class="editor-header-actions">
        <span class="badge" title="M1 仅验证编辑器挂载，保存能力在 M2 实现">只读预览</span>
        <RouterLink class="btn btn-ghost" to="/editor-lab">编辑器试验</RouterLink>
      </div>
    </header>

    <div class="editor-toolbar" aria-label="格式工具（M3 实现）">
      <button class="icon-btn toolbar-btn" disabled title="粗体（M3）">B</button>
      <button class="icon-btn toolbar-btn italic" disabled title="斜体（M3）">I</button>
      <button class="icon-btn toolbar-btn" disabled title="删除线（M3）">S</button>
      <span class="toolbar-divider" />
      <button class="icon-btn toolbar-btn mono" disabled title="行内代码（M3）">&lt;/&gt;</button>
      <button class="icon-btn toolbar-btn" disabled title="链接（M3）">链接</button>
      <button class="icon-btn toolbar-btn" disabled title="表格（M3）">表格</button>
      <button class="icon-btn toolbar-btn" disabled title="图片（M3）">图片</button>
      <span class="toolbar-hint">格式工具栏将在 M3 接入</span>
    </div>

    <div class="editor-body">
      <div v-if="!workspace.configured" class="editor-empty">
        <h3>还没有选择笔记根目录</h3>
        <p class="muted">请先在左侧选择一个本地文件夹，QuickNote 不会修改目录结构。</p>
      </div>
      <div v-else-if="!workspace.selectedPath" class="editor-empty">
        <h3>开始阅读</h3>
        <p class="muted">从中间列表选择一篇 Markdown 笔记。</p>
        <p class="muted small">
          M1 阶段编辑器以只读方式挂载；新建、编辑与自动保存将在 M2/M3 提供。
        </p>
      </div>
      <div v-else-if="workspace.noteLoading" class="editor-empty">正在读取笔记…</div>
      <div v-else-if="workspace.selectedNote" class="editor-host-wrap">
        <MarkdownEditor :model-value="noteContent" read-only height="100%" />
      </div>
      <div v-else class="editor-empty">
        <h3>无法读取这篇笔记</h3>
        <p class="muted">{{ workspace.error?.message ?? "未知错误" }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.editor-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  background: var(--color-surface);
}

.editor-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-5) var(--space-3);
  border-bottom: 1px solid var(--color-border);
}

.editor-title-block h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}

.editor-title-block p {
  margin: 4px 0 0;
  font-size: 12px;
}

.editor-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px var(--space-5);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.editor-toolbar .italic {
  font-style: italic;
}

.toolbar-btn {
  width: auto;
  min-width: 30px;
  padding: 0 8px;
  font-size: 12px;
  white-space: nowrap;
}

.toolbar-divider {
  width: 1px;
  height: 18px;
  background: var(--color-border);
  margin: 0 4px;
}

.toolbar-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-muted);
}

.editor-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.editor-host-wrap {
  flex: 1;
  min-height: 0;
}

.editor-empty {
  margin: auto;
  max-width: 420px;
  padding: var(--space-6);
  text-align: center;
}

.editor-empty h3 {
  margin: 0 0 var(--space-2);
  font-size: 16px;
}

.editor-empty p {
  margin: 0 0 var(--space-2);
  line-height: 1.7;
}

.small {
  font-size: 12px;
}
</style>

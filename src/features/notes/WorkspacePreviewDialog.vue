<script setup lang="ts">
import { computed, ref } from "vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";

const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const pending = ref(false);

const inspection = computed(() => workspace.pendingInspection);

async function confirm() {
  if (pending.value) return;
  pending.value = true;
  try {
    const closed = await session.close();
    if (!closed) {
      toast.error("当前笔记尚未保存，已取消切换工作区");
      return;
    }
    const success = await workspace.confirmPendingInspection();
    if (success) toast.success("笔记根目录已切换");
    else if (workspace.error) toast.error(workspace.error.message);
  } finally {
    pending.value = false;
  }
}

function cancel() {
  if (!pending.value) void workspace.cancelPendingInspection();
}
</script>

<template>
  <BaseDialog :open="inspection !== null" title="确认笔记根目录" width="500px" @close="cancel">
    <div v-if="inspection" class="inspection">
      <div class="path-row">
        <AppIcon name="folder" />
        <span class="mono path">{{ inspection.path }}</span>
      </div>

      <dl class="stats">
        <div>
          <dt>Markdown 笔记</dt>
          <dd>{{ inspection.markdownCount }}</dd>
        </div>
        <div>
          <dt>文件夹</dt>
          <dd>{{ inspection.dirCount }}</dd>
        </div>
        <div>
          <dt>其他文件</dt>
          <dd>{{ inspection.otherCount }}</dd>
        </div>
      </dl>

      <p v-if="inspection.isEmpty" class="notice empty">
        这是一个空文件夹，QuickNote 会在新建笔记时创建 Inbox 目录。
      </p>
      <p v-else class="notice">
        该目录已有内容。QuickNote 只读取并展示 Markdown 文件，不会自动覆盖、移动或迁移任何已有文件。
      </p>

      <div v-if="inspection.sampleEntries.length" class="sample">
        <p class="sample-title">目录预览</p>
        <ul>
          <li v-for="entry in inspection.sampleEntries" :key="entry.relativePath">
            <AppIcon :name="entry.isDir ? 'folder' : 'file'" />
            <span class="mono">{{ entry.relativePath }}</span>
            <span v-if="entry.isDir" class="badge">文件夹</span>
          </li>
        </ul>
        <p v-if="inspection.truncated" class="sample-more">目录较大，仅展示部分条目。</p>
      </div>

      <ul v-if="inspection.warnings.length" class="warnings">
        <li v-for="warning in inspection.warnings" :key="warning">{{ warning }}</li>
      </ul>
    </div>

    <template #footer>
      <button class="btn" type="button" :disabled="pending" @click="cancel">取消</button>
      <button class="btn btn-primary" type="button" :disabled="pending" @click="confirm">
        {{ pending ? "切换中…" : "使用此文件夹" }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.inspection {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.path-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--color-text-muted);
}

.path-row :deep(svg) {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin-top: 2px;
}

.path {
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--space-2);
  margin: 0;
}

.stats div {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.stats dt {
  color: var(--color-text-muted);
  font-size: 10px;
}

.stats dd {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 650;
}

.notice {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.notice.empty {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.sample {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
}

.sample-title {
  margin: 0 0 6px;
  color: var(--color-text-muted);
  font-size: 10px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.sample ul {
  display: flex;
  max-height: 170px;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.sample li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
}

.sample li :deep(svg) {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.sample li .mono {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sample-more {
  margin: 6px 0 0;
  color: var(--color-text-muted);
  font-size: 10px;
}

.warnings {
  margin: 0;
  padding-left: 18px;
  color: var(--color-warning);
  font-size: 11px;
  line-height: 1.6;
}
</style>

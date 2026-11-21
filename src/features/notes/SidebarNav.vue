<script setup lang="ts">
import AppIcon from "@/components/ui/AppIcon.vue";
import { useAppStore } from "@/stores/app";
import { useWorkspaceStore } from "@/stores/workspace";
import FolderTreeItem from "./FolderTreeItem.vue";

const app = useAppStore();
const workspace = useWorkspaceStore();
</script>

<template>
  <aside class="sidebar" :class="{ collapsed: app.sidebarCollapsed }">
    <nav class="sidebar-nav" aria-label="主导航">
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'folder' && !workspace.selectedFolder }"
        title="全部笔记"
        @click="workspace.selectFolder(null)"
      >
        <AppIcon name="inbox" />
        <span class="nav-label">全部笔记</span>
        <span class="nav-count">{{ workspace.notes.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'recent' }"
        title="最近编辑"
        @click="workspace.setView('recent')"
      >
        <AppIcon name="clock" />
        <span class="nav-label">最近编辑</span>
        <span class="nav-count">{{ workspace.recentNotes.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'pinned' }"
        title="置顶笔记"
        @click="workspace.setView('pinned')"
      >
        <AppIcon name="star" />
        <span class="nav-label">置顶</span>
        <span class="nav-count">{{ workspace.pinnedCount }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'trash' }"
        title="回收站"
        @click="workspace.setView('trash')"
      >
        <AppIcon name="trash" />
        <span class="nav-label">回收站</span>
        <span class="nav-count">{{ workspace.trashItems.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'recovery' }"
        title="恢复中心"
        @click="workspace.setView('recovery')"
      >
        <AppIcon name="clock" />
        <span class="nav-label">恢复中心</span>
        <span class="nav-count">{{ workspace.recoveryDrafts.length }}</span>
      </button>
    </nav>

    <div class="sidebar-section">
      <div class="sidebar-section-title">
        <span>文件夹</span>
        <button
          class="section-action"
          type="button"
          title="刷新工作区"
          :disabled="!workspace.configured"
          @click="workspace.refreshAll()"
        >
          <AppIcon name="refresh" :size="13" />
        </button>
      </div>
      <div v-if="workspace.folderTree.length" class="folder-list">
        <FolderTreeItem v-for="node in workspace.folderTree" :key="node.path" :node="node" />
      </div>
      <p v-else class="sidebar-empty">
        {{ workspace.configured ? "没有子文件夹" : "选择工作区后显示" }}
      </p>
    </div>

    <div class="sidebar-footer">
      <RouterLink class="nav-item" to="/cloud" title="云端账户">
        <AppIcon name="panel" />
        <span class="nav-label">云端账户</span>
      </RouterLink>
      <RouterLink class="nav-item" to="/sync" title="同步中心">
        <AppIcon name="sync" />
        <span class="nav-label">同步中心</span>
      </RouterLink>
      <RouterLink class="nav-item" to="/editor-lab" title="编辑器试验">
        <AppIcon name="edit" />
        <span class="nav-label">编辑器试验</span>
      </RouterLink>
      <RouterLink class="nav-item" to="/settings" title="设置">
        <AppIcon name="settings" />
        <span class="nav-label">设置</span>
      </RouterLink>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-3);
  border-right: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  overflow-y: auto;
}

.sidebar-nav,
.folder-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 13px;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
}

.nav-item:hover {
  background: var(--color-surface);
  color: var(--color-text);
}

.nav-item.active {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.nav-item :deep(svg) {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

.nav-count {
  margin-left: auto;
  color: var(--color-text-muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.sidebar-section {
  min-height: 0;
}

.sidebar-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px 6px;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--color-text-muted);
  text-transform: uppercase;
}

.section-action {
  display: inline-grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.section-action:hover:not(:disabled) {
  background: var(--color-surface);
  color: var(--color-text);
}

.sidebar-empty {
  margin: 4px 10px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.sidebar-footer {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-3);
}

.sidebar.collapsed .nav-label,
.sidebar.collapsed .nav-count,
.sidebar.collapsed .sidebar-section-title,
.sidebar.collapsed .sidebar-empty {
  display: none;
}

.sidebar.collapsed .nav-item {
  justify-content: center;
  padding: 10px 0;
}

.sidebar.collapsed .sidebar-section {
  display: none;
}
</style>

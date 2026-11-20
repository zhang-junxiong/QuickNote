<script setup lang="ts">
import { useAppStore } from "@/stores/app";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import AppIcon from "@/components/ui/AppIcon.vue";

const app = useAppStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();

const folders = () => (workspace.scan?.entries ?? []).filter((entry) => entry.isDir).slice(0, 8);

function m2() {
  toast.info("该功能将在 M2 实现");
}
</script>

<template>
  <aside class="sidebar" :class="{ collapsed: app.sidebarCollapsed }">
    <nav class="sidebar-nav" aria-label="主导航">
      <button class="nav-item active" title="Inbox">
        <AppIcon name="inbox" />
        <span class="nav-label">Inbox</span>
      </button>
      <button class="nav-item" title="最近编辑（M2）" @click="m2">
        <AppIcon name="clock" />
        <span class="nav-label">最近编辑</span>
      </button>
      <button class="nav-item" title="收藏（M2）" @click="m2">
        <AppIcon name="star" />
        <span class="nav-label">收藏</span>
      </button>
    </nav>

    <div class="sidebar-section">
      <div class="sidebar-section-title">
        <span>文件夹</span>
        <span class="sidebar-section-badge">M2</span>
      </div>
      <div class="folder-list">
        <button
          v-for="folder in folders()"
          :key="folder.relativePath"
          class="nav-item folder-item"
          :title="folder.relativePath"
          @click="m2"
        >
          <AppIcon name="folder" />
          <span class="nav-label">{{ folder.name }}</span>
        </button>
        <p v-if="!folders().length" class="sidebar-empty">选择工作区后显示</p>
      </div>
    </div>

    <div class="sidebar-footer">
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

.sidebar-section-badge {
  border-radius: 999px;
  background: var(--color-border);
  padding: 1px 6px;
  font-size: 9px;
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
.sidebar.collapsed .sidebar-section-title,
.sidebar.collapsed .folder-item,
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

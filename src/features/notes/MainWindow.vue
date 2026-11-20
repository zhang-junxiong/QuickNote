<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import { useAppStore } from "@/stores/app";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import AppIcon from "@/components/ui/AppIcon.vue";
import EditorPane from "@/features/editor/EditorPane.vue";
import NoteListPane from "./NoteListPane.vue";
import SidebarNav from "./SidebarNav.vue";

const app = useAppStore();
const workspace = useWorkspaceStore();
const toast = useToastStore();
const router = useRouter();

const themeLabel = computed(() => {
  if (app.theme === "system") return "跟随系统";
  return app.theme === "dark" ? "深色" : "浅色";
});

onMounted(() => {
  void workspace.refreshAll();
});

function notYet(milestone: string) {
  toast.info(`${milestone} 功能将在后续阶段实现`);
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">Q</span>
        <span class="brand-name">QuickNote</span>
      </div>

      <button
        class="workspace-chip"
        :title="workspace.root ?? '选择笔记根目录'"
        @click="router.push('/settings')"
      >
        <AppIcon name="folder" />
        <span>{{ workspace.root ?? "未选择笔记根目录" }}</span>
      </button>

      <div class="topbar-spacer" />

      <button class="btn" disabled title="新建笔记（M2 实现）" @click="notYet('新建笔记')">
        <AppIcon name="plus" />
        新建
      </button>
      <button class="btn" disabled title="Gitee 同步（M5 实现）">
        <AppIcon name="sync" />
        同步
      </button>
      <button class="icon-btn" :title="`主题：${themeLabel}（点击切换）`" @click="app.cycleTheme()">
        <AppIcon :name="app.effectiveTheme === 'dark' ? 'moon' : 'sun'" />
      </button>
      <button
        class="icon-btn"
        :title="app.sidebarCollapsed ? '展开侧栏' : '收起侧栏'"
        @click="app.toggleSidebar()"
      >
        <AppIcon name="panel" />
      </button>
      <RouterLink class="icon-btn" to="/settings" title="设置">
        <AppIcon name="settings" />
      </RouterLink>
    </header>

    <div v-if="workspace.error" class="app-error" role="alert">
      <AppIcon name="alert" />
      <span>{{ workspace.error.message }}</span>
      <code v-if="workspace.error.code">{{ workspace.error.code }}</code>
      <button class="btn btn-ghost" @click="workspace.refreshAll()">重试</button>
    </div>

    <div class="main-grid" :class="{ 'sidebar-collapsed': app.sidebarCollapsed }">
      <SidebarNav />
      <NoteListPane />
      <EditorPane />
    </div>

    <footer class="statusbar">
      <span class="status-item">
        <span class="status-dot" :class="{ ok: workspace.configured }" />
        {{ workspace.configured ? "工作区已连接" : "未配置工作区" }}
      </span>
      <span class="status-item">{{ workspace.notes.length }} 篇笔记</span>
      <span v-if="workspace.selectedPath" class="status-item mono status-path">
        {{ workspace.selectedPath }}
      </span>
      <span class="status-spacer" />
      <span class="status-item">M1 · 基础设施</span>
      <span class="status-item">v{{ app.version }}</span>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  flex-direction: column;
  background: var(--color-bg);
}

.topbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 50px;
  flex-shrink: 0;
  padding: 0 var(--space-3);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 6px;
}

.brand-mark {
  display: grid;
  width: 24px;
  height: 24px;
  place-items: center;
  border-radius: 7px;
  background: var(--color-accent);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
}

.brand-name {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.workspace-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 360px;
  margin-left: var(--space-3);
  padding: 5px 10px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.workspace-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-chip :deep(svg) {
  width: 13px;
  height: 13px;
}

.topbar-spacer {
  flex: 1;
}

.app-error {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-4);
  border-bottom: 1px solid var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: 12px;
}

.app-error :deep(svg) {
  width: 15px;
  height: 15px;
}

.app-error code {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgb(0 0 0 / 6%);
  font-size: 10px;
}

.app-error .btn {
  margin-left: auto;
  color: var(--color-danger);
}

.main-grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: 208px 286px minmax(0, 1fr);
}

.main-grid.sidebar-collapsed {
  grid-template-columns: 64px 286px minmax(0, 1fr);
}

.statusbar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  height: 27px;
  flex-shrink: 0;
  padding: 0 var(--space-3);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 10px;
}

.status-item {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.status-path {
  overflow: hidden;
  max-width: 360px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-muted);
  opacity: 0.5;
}

.status-dot.ok {
  background: var(--color-success);
  opacity: 1;
}

.status-spacer {
  flex: 1;
}
</style>

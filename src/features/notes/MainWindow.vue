<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useAppStore } from "@/stores/app";
import { useNoteSessionStore } from "@/stores/note-session";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import AppIcon from "@/components/ui/AppIcon.vue";
import EditorPane from "@/features/editor/EditorPane.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import NoteListPane from "./NoteListPane.vue";
import SidebarNav from "./SidebarNav.vue";

const app = useAppStore();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const router = useRouter();
const noteList = ref<InstanceType<typeof NoteListPane> | null>(null);
const unlisteners: Array<() => void> = [];
let refreshTimer: number | null = null;

const themeLabel = computed(() => {
  if (app.theme === "system") return "跟随系统";
  return app.theme === "dark" ? "深色" : "浅色";
});

const saveLabel = computed(() => {
  switch (session.saveState) {
    case "dirty":
      return "未保存";
    case "saving":
      return "正在保存";
    case "saved":
      return "已保存";
    case "error":
      return "保存失败";
    case "conflict":
      return "保存暂停";
    default:
      return "空闲";
  }
});

function scheduleWorkspaceRefresh() {
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void workspace.refreshNotes();
    void workspace.refreshScan();
  }, 250);
}

async function flushForQuit(label: string) {
  flushActiveTableEdit();
  const saved = await session.flush();
  try {
    await systemService.quitReady(
      label,
      saved,
      saved ? undefined : (session.saveError?.message ?? "笔记保存失败"),
    );
  } catch {
    // 应用退出过程中 IPC 可能先断开。
  }
}

async function handleCloseRequest(event: { preventDefault: () => void }) {
  flushActiveTableEdit();
  const saved = await session.flush();
  event.preventDefault();
  if (!saved) {
    toast.error("存在未保存内容，已取消关闭并保持窗口打开");
    return;
  }
  try {
    await systemService.hideMainWindow();
    toast.info("QuickNote 已隐藏到系统托盘，可随时从托盘重新打开");
  } catch (error) {
    toast.error(`隐藏到托盘失败：${normalizeApiError(error).message}`);
  }
}

onMounted(async () => {
  void workspace.refreshAll();
  void app.refreshShortcutStatus();

  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    unlisteners.push(
      await getCurrentWindow().onCloseRequested((event) => {
        void handleCloseRequest(event);
      }),
    );
    const { listen } = await import("@tauri-apps/api/event");
    unlisteners.push(
      await listen("quicknote-workspace-changed", () => {
        scheduleWorkspaceRefresh();
      }),
    );
    unlisteners.push(
      await listen("quicknote-request-quit", () => {
        void flushForQuit("main");
      }),
    );
    unlisteners.push(
      await listen<string>("quicknote-quit-blocked", (event) => {
        toast.error(event.payload || "保存失败，已取消退出");
        void workspace.refreshAll();
      }),
    );
    unlisteners.push(
      await listen<string>("quicknote-window-error", (event) => {
        toast.error(event.payload);
      }),
    );
    unlisteners.push(
      await listen("quicknote-open-sync", () => {
        void router.push("/sync");
      }),
    );
    unlisteners.push(
      await listen<string>("quicknote-sync-flush-failed", (event) => {
        toast.error(event.payload);
      }),
    );
  } catch {
    // 浏览器预览环境没有 Tauri 窗口 API。
  }

  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  for (const unlisten of unlisteners) unlisten();
  unlisteners.length = 0;
  window.removeEventListener("keydown", onKeydown);
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
});

function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
    event.preventDefault();
    createNote();
  }
}

function createNote() {
  noteList.value?.promptCreate();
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

      <button
        class="btn"
        :disabled="!workspace.configured"
        title="新建 Markdown 笔记"
        @click="createNote"
      >
        <AppIcon name="plus" />
        新建
      </button>
      <button class="btn" title="打开同步中心" @click="router.push('/sync')">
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
      <NoteListPane ref="noteList" />
      <EditorPane />
    </div>

    <footer class="statusbar">
      <span class="status-item">
        <span class="status-dot" :class="{ ok: workspace.configured }" />
        {{ workspace.configured ? "工作区已连接" : "未配置工作区" }}
      </span>
      <span class="status-item">{{ workspace.notes.length }} 篇笔记</span>
      <span v-if="session.path" class="status-item">
        <span class="save-dot" :class="session.saveState" />
        {{ saveLabel }}
      </span>
      <span v-if="workspace.selectedPath" class="status-item mono status-path">
        {{ workspace.selectedPath }}
      </span>
      <span class="status-spacer" />
      <span class="status-item">M5 · Gitee 手动同步</span>
      <span class="status-item mono">{{ app.quickCaptureShortcut }}</span>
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

.save-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-muted);
}

.save-dot.saved {
  background: var(--color-success);
}

.save-dot.dirty,
.save-dot.saving {
  background: var(--color-warning);
}

.save-dot.error,
.save-dot.conflict {
  background: var(--color-danger);
}

.status-spacer {
  flex: 1;
}
</style>

<script setup lang="ts">
import { nextTick, ref } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import DocumentOutline from "./DocumentOutline.vue";
import FolderTreeItem from "./FolderTreeItem.vue";
import type { DocumentHeading } from "./document-outline";
import type { OutlineSectionMove } from "./outline-section-move";

defineProps<{
  collapsed: boolean;
  outline: DocumentHeading[] | null;
  activeOutlinePosition: number | null;
  outlineDocumentKey: string | null;
  outlineDisplayMode: "tree" | "flat";
  outlineCollapsedByDocument: Map<string, Set<string>>;
  outlineMarkdown?: string;
  outlineSectionSiblings?: ReadonlyMap<number, readonly number[]>;
}>();
const emit = defineEmits<{
  "show-folders": [];
  "show-tasks": [];
  "open-daily": [];
  "daily-settings": [];
  "show-note-list": [];
  "jump-to-heading": [index: number];
  "outline-focus-origin": [previous: EventTarget | null];
  "move-outline-section": [request: OutlineSectionMove, markdown: string, documentKey: string];
  "update:outlineDisplayMode": [mode: "tree" | "flat"];
}>();

const workspace = useWorkspaceStore();
const toast = useToastStore();
const folderTarget = ref<{ parent: string | null; workspaceId: string; root: string } | null>(null);
const folderPending = ref(false);
const allNotes = ref<HTMLButtonElement | null>(null);
const folderList = ref<HTMLElement | null>(null);
const outlinePanel = ref<InstanceType<typeof DocumentOutline> | null>(null);
const folderRevealRequest = ref(0);

function promptFolder(parent: string | null) {
  if (!workspace.configured || !workspace.currentWorkspaceId || !workspace.root) return;
  folderTarget.value = { parent, workspaceId: workspace.currentWorkspaceId, root: workspace.root };
}

async function submitFolder(name: string) {
  const target = folderTarget.value;
  if (!target || folderPending.value) return;
  folderPending.value = true;
  try {
    await workspace.createFolder(name, target.parent, target.workspaceId, target.root);
    folderTarget.value = null;
    toast.success("已新建文件夹");
  } catch (error) {
    toast.error(`新建文件夹失败：${normalizeApiError(error).message}`);
  } finally {
    folderPending.value = false;
  }
}

function cancelFolder() {
  if (!folderPending.value) folderTarget.value = null;
}

function guardNavigation(event: MouseEvent) {
  if (flushActiveTableEdit()) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  toast.error("表格单元格仍有未提交的编辑，请完成输入后重试。");
}

async function focusFileTree() {
  const workspaceId = workspace.currentWorkspaceId;
  const root = workspace.root;
  folderRevealRequest.value += 1;
  await nextTick();
  if (workspace.currentWorkspaceId !== workspaceId || workspace.root !== root) return;
  const folders = [
    ...(folderList.value?.querySelectorAll<HTMLButtonElement>(".folder-select") ?? []),
  ];
  const selected = folders.find((button) => button.title === workspace.selectedFolder);
  const target = selected ?? folders[0] ?? allNotes.value;
  target?.focus();
}

async function focusOutline() {
  await nextTick();
  outlinePanel.value?.focusFilter();
}

function rememberOutlineFocus(event: FocusEvent) {
  const { currentTarget, relatedTarget } = event;
  if (
    currentTarget instanceof HTMLElement &&
    relatedTarget instanceof Node &&
    currentTarget.contains(relatedTarget)
  ) {
    return;
  }
  emit("outline-focus-origin", event.type === "focusin" ? relatedTarget : null);
}

function moveOutlineSection(request: OutlineSectionMove, markdown: string, documentKey: string) {
  emit("move-outline-section", request, markdown, documentKey);
}

function selectNotes(view: "recent" | "pinned" | "trash" | "recovery" | "all") {
  if (view === "all") workspace.selectFolder(null);
  else workspace.setView(view);
  emit("show-note-list");
}

defineExpose({ focusFileTree, focusOutline });
</script>

<template>
  <aside class="sidebar" :class="{ collapsed }">
    <nav class="sidebar-nav" aria-label="主导航">
      <button
        ref="allNotes"
        class="nav-item"
        :class="{ active: workspace.viewMode === 'folder' && !workspace.selectedFolder }"
        title="全部笔记"
        @click="selectNotes('all')"
      >
        <AppIcon name="inbox" />
        <span class="nav-label">全部笔记</span>
        <span class="nav-count">{{ workspace.notes.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'recent' }"
        title="最近编辑"
        @click="selectNotes('recent')"
      >
        <AppIcon name="clock" />
        <span class="nav-label">最近编辑</span>
        <span class="nav-count">{{ workspace.recentNotes.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'pinned' }"
        title="置顶笔记"
        @click="selectNotes('pinned')"
      >
        <AppIcon name="star" />
        <span class="nav-label">置顶</span>
        <span class="nav-count">{{ workspace.pinnedCount }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'trash' }"
        title="回收站"
        @click="selectNotes('trash')"
      >
        <AppIcon name="trash" />
        <span class="nav-label">回收站</span>
        <span class="nav-count">{{ workspace.trashItems.length }}</span>
      </button>
      <button
        class="nav-item"
        :class="{ active: workspace.viewMode === 'recovery' }"
        title="恢复中心"
        @click="selectNotes('recovery')"
      >
        <AppIcon name="clock" />
        <span class="nav-label">恢复中心</span>
        <span class="nav-count">{{ workspace.recoveryDrafts.length }}</span>
      </button>
      <button
        class="nav-item"
        type="button"
        title="工作区待办"
        :disabled="!workspace.configured"
        @click="emit('show-tasks')"
      >
        <AppIcon name="check" /><span class="nav-label">待办事项</span>
      </button>
      <div class="daily-link">
        <button
          class="nav-item"
          type="button"
          title="打开今日笔记"
          :disabled="!workspace.configured"
          @click="emit('open-daily')"
        >
          <AppIcon name="edit" /><span class="nav-label">今日笔记</span>
        </button>
        <button
          v-if="!collapsed && workspace.configured"
          class="icon-btn"
          title="每日笔记设置"
          aria-label="每日笔记设置"
          @click="emit('daily-settings')"
        >
          <AppIcon name="settings" :size="14" />
        </button>
      </div>
      <button
        v-if="collapsed"
        class="nav-item"
        type="button"
        title="展开文件夹（Ctrl+Shift+3）"
        aria-label="展开文件夹"
        aria-keyshortcuts="Control+Shift+3"
        @click="emit('show-folders')"
      >
        <AppIcon name="folder" />
      </button>
    </nav>

    <DocumentOutline
      v-if="outline"
      ref="outlinePanel"
      :headings="outline"
      :active-position="activeOutlinePosition"
      :document-key="outlineDocumentKey"
      :display-mode="outlineDisplayMode"
      :collapsed-by-document="outlineCollapsedByDocument"
      :markdown="outlineMarkdown"
      :section-siblings="outlineSectionSiblings"
      @focusin="rememberOutlineFocus"
      @focusout="rememberOutlineFocus"
      @update:display-mode="emit('update:outlineDisplayMode', $event)"
      @close="emit('show-folders')"
      @jump="emit('jump-to-heading', $event)"
      @move-section="moveOutlineSection"
    />
    <div
      v-else
      class="sidebar-section"
      role="group"
      aria-label="文件夹树"
      aria-keyshortcuts="Control+Shift+3"
    >
      <div class="sidebar-section-title">
        <span title="文件夹树（Ctrl+Shift+3）">文件夹</span>
        <button
          class="section-action"
          type="button"
          title="新建文件夹"
          aria-label="新建文件夹"
          :disabled="!workspace.configured"
          @click="promptFolder(null)"
        >
          <AppIcon name="plus" :size="15" />
        </button>
      </div>
      <div v-if="workspace.folderTree.length" ref="folderList" class="folder-list">
        <FolderTreeItem
          v-for="node in workspace.folderTree"
          :key="node.path"
          :node="node"
          :reveal-request="folderRevealRequest"
          @create-child="promptFolder"
          @select-folder="emit('show-note-list')"
        />
      </div>
      <p v-else class="sidebar-empty">
        {{ workspace.configured ? "没有子文件夹" : "选择工作区后显示" }}
      </p>
    </div>

    <div class="sidebar-footer">
      <RouterLink class="nav-item" to="/sync" title="云同步" @click.capture="guardNavigation">
        <AppIcon name="sync" />
        <span class="nav-label">云同步</span>
      </RouterLink>
      <RouterLink class="nav-item" to="/settings" title="设置" @click.capture="guardNavigation">
        <AppIcon name="settings" />
        <span class="nav-label">设置</span>
      </RouterLink>
    </div>

    <PromptDialog
      :open="folderTarget !== null"
      :title="folderTarget?.parent ? '新建子文件夹' : '新建文件夹'"
      label="文件夹名称"
      :hint="`位置：${folderTarget?.parent ?? folderTarget?.root ?? ''}`"
      :confirm-text="folderPending ? '正在创建…' : '创建'"
      :busy="folderPending"
      @confirm="submitFolder"
      @cancel="cancelFolder"
    />
  </aside>
</template>

<style scoped>
.daily-link {
  display: flex;
  align-items: center;
}
.daily-link .nav-item {
  flex: 1;
}
.sidebar {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-3);
  border-right: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  /* 导航与底部入口保持可见，只让文件夹区域滚动，避免内容挤压后重叠。 */
  overflow: hidden;
}

.sidebar-nav {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 2px;
}

.folder-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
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
  font-size: 14px;
  font-weight: 500;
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
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.sidebar-section {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}

.sidebar-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px 6px;
  font-size: 12px;
  font-weight: 600;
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

.section-action:disabled {
  opacity: 0.45;
  cursor: default;
}

.sidebar-empty {
  margin: 4px 10px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.sidebar-footer {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 2px;
  margin-top: auto;
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border);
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

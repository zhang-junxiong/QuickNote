<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import DocumentOutline from "./DocumentOutline.vue";
import FolderTreeItem from "./FolderTreeItem.vue";
import NoteTreeItem from "./NoteTreeItem.vue";
import type { NoteSummary } from "@/types/api";
import type { DocumentHeading } from "./document-outline";
import type { OutlineSectionMove } from "./outline-section-move";

const props = defineProps<{
  collapsed: boolean;
  folderBusy?: boolean;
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
  "open-folder": [];
  "change-folder": [event: Event];
  "open-note": [relativePath: string];
  "show-tasks": [];
  "open-vault": [];
  "open-daily": [];
  "daily-settings": [];
  "show-note-list": [];
  "select-folder": [];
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
const folderPicker = ref<HTMLSelectElement | null>(null);
const secondaryView = computed(() => ["trash", "recovery"].includes(workspace.viewMode));
const notesByFolder = computed(() => {
  const groups = new Map<string, NoteSummary[]>();
  for (const note of workspace.notes) {
    const separator = note.relativePath.lastIndexOf("/");
    const parent = separator < 0 ? "" : note.relativePath.slice(0, separator);
    const notes = groups.get(parent) ?? [];
    notes.push(note);
    groups.set(parent, notes);
  }
  for (const notes of groups.values()) {
    notes.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "zh-CN", { numeric: true }));
  }
  return groups;
});
const rootNotes = computed(() => notesByFolder.value.get("") ?? []);
const rootName = computed(
  () =>
    workspace.currentWorkspaceName ||
    workspace.root?.split(/[\\/]/).filter(Boolean).at(-1) ||
    "未打开文件夹",
);
const folderTreeKey = computed(() => `${workspace.currentWorkspaceId}:${workspace.root}`);
const currentFolderRegistered = computed(() =>
  workspace.workspaces.some((item) => item.id === workspace.currentWorkspaceId),
);

function folderLabel(name: string, root: string) {
  return workspace.workspaces.filter((item) => item.name === name).length > 1
    ? `${name}（${root}）`
    : name;
}

function promptFolder(parent: string | null) {
  if (props.folderBusy || !workspace.configured || !workspace.currentWorkspaceId || !workspace.root)
    return;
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
  const selectedNote = [
    ...(folderList.value?.querySelectorAll<HTMLButtonElement>(".tree-note") ?? []),
  ].find((button) => button.title === workspace.selectedPath);
  const target = selected ?? selectedNote ?? folders[0] ?? folderPicker.value ?? allNotes.value;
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
        type="button"
        title="打开今日笔记"
        :disabled="!workspace.configured"
        @click="emit('open-daily')"
      >
        <AppIcon name="edit" /><span class="nav-label">今日笔记</span>
      </button>
      <ActionMenu
        :key="folderTreeKey"
        class="nav-more"
        label="更多"
        :icon-only="collapsed"
        :active="secondaryView"
        align="start"
      >
        <template #trigger>
          <AppIcon name="more" :size="17" />
          <template v-if="!collapsed">
            <span>更多</span>
            <span v-if="secondaryView" class="current-view">{{ workspace.viewTitle }}</span>
            <AppIcon class="nav-chevron" name="chevron" :size="13" />
          </template>
        </template>
        <button
          role="menuitem"
          type="button"
          title="工作区待办"
          :disabled="!workspace.configured"
          @click="emit('show-tasks')"
        >
          <AppIcon name="check" :size="15" />待办事项
        </button>
        <button
          type="button"
          role="menuitem"
          title="每日笔记设置"
          :disabled="!workspace.configured"
          @click="emit('daily-settings')"
        >
          <AppIcon name="settings" :size="15" />每日笔记设置
        </button>
        <hr />
        <button
          type="button"
          role="menuitem"
          title="回收站"
          :aria-current="workspace.viewMode === 'trash' ? 'page' : undefined"
          @click="selectNotes('trash')"
        >
          <AppIcon name="trash" :size="15" />回收站
          <span class="menu-count">{{ workspace.trashItems.length }}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          title="恢复中心"
          :aria-current="workspace.viewMode === 'recovery' ? 'page' : undefined"
          @click="selectNotes('recovery')"
        >
          <AppIcon name="clock" :size="15" />恢复中心
          <span class="menu-count">{{ workspace.recoveryDrafts.length }}</span>
        </button>
      </ActionMenu>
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

    <div v-if="!collapsed" class="folder-tools">
      <div class="sidebar-section-title">
        <span title="文件夹树（Ctrl+Shift+3）">文件夹</span>
        <div class="folder-actions">
          <button
            class="section-action open-folder"
            type="button"
            title="打开其他本地文件夹"
            aria-label="打开文件夹"
            :disabled="folderBusy"
            @click="emit('open-folder')"
          >
            <AppIcon name="folder" :size="14" /><span>打开</span>
          </button>
          <button
            class="section-action"
            type="button"
            title="在当前文件夹中新建文件夹"
            aria-label="新建文件夹"
            :disabled="folderBusy || !workspace.configured"
            @click="promptFolder(null)"
          >
            <AppIcon name="plus" :size="15" />
          </button>
        </div>
      </div>
      <select
        v-if="workspace.currentWorkspaceId || workspace.workspaces.length"
        ref="folderPicker"
        class="folder-picker"
        :value="workspace.currentWorkspaceId ?? ''"
        aria-label="切换已打开的文件夹"
        :title="workspace.root ?? '切换已打开的文件夹'"
        :disabled="folderBusy"
        @change="emit('change-folder', $event)"
      >
        <option v-if="!currentFolderRegistered" :value="workspace.currentWorkspaceId ?? ''">
          {{ rootName }}
        </option>
        <option
          v-for="item in workspace.workspaces"
          :key="item.id"
          :value="item.id"
          :title="item.root"
        >
          {{ folderLabel(item.name, item.root)
          }}{{ item.state === "missing" ? "（目录不可用）" : "" }}
        </option>
      </select>
      <p v-if="workspace.root" class="folder-root-path" :title="workspace.root">
        {{ workspace.root }}
      </p>
    </div>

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
      <div
        v-if="workspace.folderTree.length || rootNotes.length"
        :key="folderTreeKey"
        ref="folderList"
        class="folder-list"
        :inert="folderBusy"
        :aria-busy="folderBusy"
      >
        <FolderTreeItem
          v-for="node in workspace.folderTree"
          :key="node.path"
          :node="node"
          :notes-by-folder="notesByFolder"
          :reveal-request="folderRevealRequest"
          @create-child="promptFolder"
          @select-folder="emit('select-folder')"
          @open-note="emit('open-note', $event)"
        />
        <NoteTreeItem
          v-for="note in rootNotes"
          :key="note.relativePath"
          :note="note"
          @open-note="emit('open-note', $event)"
        />
      </div>
      <p v-else class="sidebar-empty">
        {{
          workspace.configured
            ? "此文件夹为空，可新建笔记或子文件夹"
            : "点击「打开」选择笔记所在的文件夹"
        }}
      </p>
    </div>

    <div class="sidebar-footer">
      <button
        class="nav-item"
        type="button"
        title="密码保险库"
        aria-label="密码保险库"
        :disabled="!workspace.configured || folderBusy"
        @click="emit('open-vault')"
      >
        <AppIcon name="lock" />
        <span class="nav-label">密码保险库</span>
      </button>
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
.sidebar {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-3);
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

.nav-item,
.nav-more :deep(.action-menu-trigger) {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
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

.nav-item:hover,
.nav-more :deep(.action-menu-trigger:hover) {
  background: var(--color-surface);
  color: var(--color-text);
}

.nav-item.active,
.nav-more :deep(.action-menu-trigger.active),
.nav-more :deep(.action-menu-trigger[aria-expanded="true"]),
.nav-more [aria-current="page"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.nav-item :deep(svg) {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

.nav-more {
  width: 100%;
}
.nav-more :deep(.action-menu-trigger) {
  justify-content: flex-start;
  line-height: 1.55;
}
.nav-chevron {
  margin-left: auto;
  transform: rotate(90deg);
}
.current-view {
  color: var(--color-accent);
  font-size: 12px;
}
.menu-count,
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

.folder-tools {
  flex-shrink: 0;
  min-width: 0;
  margin-bottom: -8px;
}

.folder-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.folder-picker {
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
  text-overflow: ellipsis;
}

.folder-root-path {
  margin: 5px 4px 0;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.section-action.open-folder {
  display: inline-flex;
  width: auto;
  gap: 4px;
  padding: 0 4px;
  font: inherit;
  letter-spacing: normal;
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

.sidebar.collapsed .nav-item,
.sidebar.collapsed .nav-more :deep(.action-menu-trigger) {
  justify-content: center;
  padding: 8px 0;
  width: 100%;
}

.sidebar.collapsed .sidebar-section {
  display: none;
}

/* 矮窗口中让整栏自然滚动，避免固定导航把文件树挤到零高度。 */
@media (max-height: 760px) {
  .sidebar {
    overflow-y: auto;
    scrollbar-width: thin;
  }

  .sidebar-section {
    flex: 1 0 auto;
  }

  .folder-list {
    overflow: visible;
  }
}
</style>

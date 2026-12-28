<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useNoteSessionStore } from "@/stores/note-session";
import ContextActions from "@/components/ui/ContextActions.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import { workspaceService, type FolderRecyclePreview } from "@/services/workspace.service";
import { copyLocation, diskPath, menuPoint } from "./file-actions";
import { useTreeDrag, type TreeDrop } from "./tree-drag";
import type { OrganizeRequest } from "./organization";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import DocumentOutline from "./DocumentOutline.vue";
import WindowedTree from "./WindowedTree.vue";
import FolderTreeItem from "./FolderTreeItem.vue";
import NoteTreeItem from "./NoteTreeItem.vue";
import type { NoteSummary } from "@/types/api";
import type { DocumentHeading } from "./document-outline";
import type { OutlineSectionMove } from "./outline-section-move";

const props = defineProps<{
  collapsed: boolean;
  folderBusy?: boolean;
  outline: DocumentHeading[] | null;
  outlineTarget?: HTMLElement | null;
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
  "note-action": [event: MouseEvent | KeyboardEvent, note: NoteSummary];
  "new-note": [parent: string];
  organize: [request: OrganizeRequest];
  "insert-link": [drop: TreeDrop];
  "show-tasks": [];
  "open-vault": [];
  "open-attachments": [];
  "open-daily": [];
  "daily-settings": [];
  "show-note-list": [];
  "select-folder": [];
  "jump-to-heading": [index: number];
  "close-outline": [];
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
const largeTree = computed(
  () => workspace.notes.length > 180 || (workspace.scan?.entries.length ?? 0) > 400,
);
const windowedTree = ref<InstanceType<typeof WindowedTree>>();
const nameOrder = new Intl.Collator("zh-CN", { numeric: true });
const outlinePanel = ref<InstanceType<typeof DocumentOutline> | null>(null);
const folderRevealRequest = ref(0);
const revealPath = ref("");
const expansion = ref<{ all: boolean }>();
const order = ref<"name" | "time">("name");
const session = useNoteSessionStore();
const folderMenu = ref<{
  x: number;
  y: number;
  path: string;
  workspaceId: string;
  root: string;
} | null>(null);
const recycle = ref<{
  path: string;
  workspaceId: string;
  root: string;
  preview: FolderRecyclePreview;
} | null>(null);
const beginDrag = useTreeDrag(
  (request) => emit("organize", request),
  (drop) => emit("insert-link", drop),
);
function treeAction(event: MouseEvent | KeyboardEvent) {
  if (props.folderBusy || !(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>(".tree-note, .folder-select");
  if (!button) return;
  if (
    event instanceof KeyboardEvent &&
    (event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      !(
        (["F2", "Delete"].includes(event.key) && !event.shiftKey) ||
        (event.key === "F10" && event.shiftKey)
      ))
  )
    return;
  event.preventDefault();
  const path = button.title;
  if (button.classList.contains("tree-note")) {
    const note = workspace.notes.find((n) => n.relativePath === path);
    if (note) emit("note-action", event, note);
    return;
  }
  if (!workspace.currentWorkspaceId || !workspace.root) return;
  folderMenu.value = {
    ...menuPoint(event),
    path,
    workspaceId: workspace.currentWorkspaceId,
    root: workspace.root,
  };
  if (event instanceof KeyboardEvent && event.key === "F2") void folderAction("rename");
  if (event instanceof KeyboardEvent && event.key === "Delete") void folderAction("recycle");
}
function activeTarget(target: { workspaceId: string; root: string }) {
  return (
    target.workspaceId === workspace.currentWorkspaceId &&
    target.root === workspace.root &&
    !session.exitLocked
  );
}
function containsOpenTab(target: { workspaceId: string; path: string }) {
  return session.openSessions.some(
    (tab) =>
      tab.workspaceId === target.workspaceId &&
      tab.path.toLowerCase().startsWith(target.path.toLowerCase() + "/"),
  );
}
async function folderAction(
  action: "new" | "child" | "rename" | "move" | "copy" | "show" | "recycle",
) {
  const target = folderMenu.value;
  folderMenu.value = null;
  if (!target || !activeTarget(target) || props.folderBusy) return;
  const { path, workspaceId, root } = target;
  if (action === "new") return emit("new-note", path);
  if (action === "child") return promptFolder(path);
  if (action === "rename" || action === "move")
    return emit("organize", { mode: action === "rename" ? "folder" : "moveFolder", paths: [path] });
  if (action === "copy") return copyLocation(diskPath(root, path), "文件夹路径");
  try {
    if (action === "show") return await workspaceService.showFolder(path, workspaceId, root);
    if (containsOpenTab(target)) return toast.info("请先关闭此目录内的笔记标签，再移入回收站。");
    const preview = await workspaceService.recyclePreview(path, workspaceId, root);
    if (activeTarget(target)) recycle.value = { ...target, preview };
  } catch (error) {
    toast.error(normalizeApiError(error).message);
  }
}
async function confirmRecycle() {
  const target = recycle.value;
  if (!target || !activeTarget(target) || folderPending.value) return;
  if (containsOpenTab(target)) {
    recycle.value = null;
    toast.info("请先关闭此目录内的笔记标签");
    return;
  }
  folderPending.value = true;
  try {
    await workspaceService.recycleFolder(
      target.path,
      target.workspaceId,
      target.root,
      target.preview.token,
    );
    if (!activeTarget(target)) return;
    const selected = workspace.selectedFolder;
    if (selected === target.path || selected?.startsWith(target.path + "/"))
      workspace.selectFolder(null);
    await Promise.all([workspace.refreshNotes(), workspace.refreshScan()]);
    toast.success("文件夹已移入 Windows 回收站");
  } catch (error) {
    toast.error(normalizeApiError(error).message);
  } finally {
    recycle.value = null;
    folderPending.value = false;
  }
}

async function locateNote(path: string, focus = false) {
  const id = workspace.currentWorkspaceId,
    root = workspace.root;
  revealPath.value = path;
  folderRevealRequest.value += 1;
  await nextTick();
  if (id !== workspace.currentWorkspaceId || root !== workspace.root || path !== revealPath.value)
    return;
  await windowedTree.value?.locate(path);
  if (id !== workspace.currentWorkspaceId || root !== workspace.root || path !== revealPath.value)
    return;
  const item = [
    ...(folderList.value?.querySelectorAll<HTMLButtonElement>(".tree-note") ?? []),
  ].find((button) => button.title === path);
  if (item) {
    item.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (focus) item.focus({ preventScroll: true });
  } else if (focus) toast.info("未找到这篇笔记，请刷新文件夹树");
}
watch(
  [
    () => workspace.selectedPath,
    () => props.collapsed,
    () => props.outline !== null && !props.outlineTarget,
  ],
  ([path, collapsed, outline]) => {
    if (path && !collapsed && !outline) void locateNote(path);
  },
);
watch([() => workspace.currentWorkspaceId, () => workspace.root], () => {
  folderMenu.value = null;
  recycle.value = null;
  folderTarget.value = null;
  expansion.value = undefined;
  revealPath.value = "";
});

const folderPicker = ref<HTMLSelectElement | null>(null);
const secondaryView = computed(() => ["inbox", "trash", "recovery"].includes(workspace.viewMode));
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
    notes.sort(
      (a, b) =>
        (order.value === "time" ? (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") : 0) ||
        nameOrder.compare(a.relativePath, b.relativePath),
    );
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
  revealPath.value = "";
  folderRevealRequest.value += 1;
  await nextTick();
  if (workspace.currentWorkspaceId !== workspaceId || workspace.root !== root) return;
  const current = workspace.selectedFolder ?? workspace.selectedPath;
  if (current) await windowedTree.value?.locate(current);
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

function selectNotes(view: "inbox" | "recent" | "pinned" | "trash" | "recovery" | "all") {
  if (view === "all") workspace.selectFolder(null);
  else workspace.setView(view);
  emit("show-note-list");
}

defineExpose({ focusFileTree, focusOutline, locateNote, promptFolder });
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
        title="最近打开"
        @click="selectNotes('recent')"
      >
        <AppIcon name="clock" />
        <span class="nav-label">最近打开</span>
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
        <AppIcon name="calendar" /><span class="nav-label">今日笔记</span>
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
          :aria-current="workspace.viewMode === 'inbox' ? 'page' : undefined"
          @click="selectNotes('inbox')"
        >
          <AppIcon name="inbox" :size="15" />收件箱待整理
          <span class="menu-count">{{ workspace.inboxNotes.length }}</span>
        </button>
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
          <ActionMenu label="文件夹操作" icon-only :disabled="folderBusy || !workspace.configured">
            <button role="menuitem" type="button" @click="emit('new-note', '')">
              在根目录新建笔记
            </button>
            <button role="menuitem" type="button" @click="emit('open-attachments')">
              附件管理
            </button>
            <button role="menuitem" type="button" @click="expansion = { all: true }">
              全部展开
            </button>
            <button role="menuitem" type="button" @click="expansion = { all: false }">
              全部折叠
            </button>
            <hr />
            <button
              role="menuitemcheckbox"
              type="button"
              :aria-checked="order === 'name'"
              @click="order = 'name'"
            >
              按名称排列笔记
            </button>
            <button
              role="menuitemcheckbox"
              type="button"
              :aria-checked="order === 'time'"
              @click="order = 'time'"
            >
              按修改时间排列笔记
            </button>
          </ActionMenu>
          <button
            class="section-action open-folder"
            type="button"
            title="打开其他本地文件夹"
            aria-label="打开文件夹"
            :disabled="folderBusy"
            @click="emit('open-folder')"
          >
            <AppIcon name="folder-open" :size="15" /><span>打开</span>
          </button>
          <button
            class="section-action"
            type="button"
            title="在当前文件夹中新建文件夹"
            aria-label="新建文件夹"
            :disabled="folderBusy || !workspace.configured"
            @click="promptFolder(null)"
          >
            <AppIcon name="folder-plus" :size="16" />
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

    <Teleport v-if="outline" :to="outlineTarget ?? 'body'" :disabled="!outlineTarget">
      <DocumentOutline
        :close-label="outlineTarget ? '关闭大纲' : undefined"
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
        @close="outlineTarget ? emit('close-outline') : emit('show-folders')"
        @jump="emit('jump-to-heading', $event)"
        @move-section="moveOutlineSection"
      />
    </Teleport>
    <div
      v-if="!outline || outlineTarget"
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
        :class="{ windowed: largeTree }"
        @contextmenu="treeAction"
        @keydown="treeAction"
        @pointerdown="beginDrag"
        :inert="folderBusy"
        :aria-busy="folderBusy"
      >
        <WindowedTree
          v-if="largeTree"
          ref="windowedTree"
          :host="folderList"
          :hidden="collapsed"
          :groups="notesByFolder"
          :expansion="expansion"
          @create-child="promptFolder"
          @open-note="emit('open-note', $event)"
          @select-folder="emit('select-folder')"
          @rename="emit('organize', { mode: 'folder', paths: [$event] })"
        />
        <template v-else>
          <FolderTreeItem
            v-for="node in workspace.folderTree"
            :key="node.path"
            :node="node"
            :notes-by-folder="notesByFolder"
            :reveal-request="folderRevealRequest"
            :reveal-path="revealPath"
            :expansion="expansion"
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
        </template>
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

    <ContextActions
      v-if="folderMenu"
      label="文件夹操作"
      :point="folderMenu"
      @close="folderMenu = null"
    >
      <button type="button" role="menuitem" @click="folderAction('new')">新建笔记</button>
      <button type="button" role="menuitem" @click="folderAction('child')">新建子文件夹</button>
      <hr />
      <button type="button" role="menuitem" @click="folderAction('rename')">
        重命名<kbd aria-hidden="true">F2</kbd>
      </button>
      <button type="button" role="menuitem" @click="folderAction('move')">移动到…</button>
      <button type="button" role="menuitem" @click="folderAction('show')">
        在资源管理器中打开
      </button>
      <button type="button" role="menuitem" @click="folderAction('copy')">复制文件夹路径</button>
      <hr />
      <button type="button" role="menuitem" class="danger" @click="folderAction('recycle')">
        移入 Windows 回收站
      </button>
    </ContextActions>
    <ConfirmDialog
      :open="!!recycle"
      title="移入 Windows 回收站"
      danger
      :message="`将文件夹「${recycle?.path}」及其中 ${recycle?.preview.files} 个文件移入 Windows 回收站？在 Windows 回收站中可以还原。同步时请核对删除清单。`"
      confirm-text="移入回收站"
      @confirm="confirmRecycle"
      @cancel="!folderPending && (recycle = null)"
    />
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

.folder-list :deep(.tree-dragging) {
  opacity: 0.55;
}
.folder-list :deep(.tree-drop),
.folder-picker.tree-drop {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
  background: var(--color-accent-soft);
}
.folder-actions :deep(.action-menu-trigger.icon-only) {
  width: 24px;
  min-height: 24px;
}
.folder-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
}

.folder-list.windowed {
  display: block;
  /* Compact navigation scrolls independently; keep the virtual viewport
     bounded even when its parent has an automatic flex basis. */
  height: clamp(180px, 45vh, 720px);
  max-height: calc(100vh - 110px);
  flex: 1 1 auto;
  overflow-y: auto;
  overflow-anchor: none;
}
@media (max-height: 760px) {
  .sidebar-section:has(.windowed) {
    flex: 1 0 max(180px, 45vh);
  }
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

.nav-more :deep(.action-menu-trigger.active),
.nav-more :deep(.action-menu-trigger[aria-expanded="true"]),
.nav-more [aria-current="page"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.nav-item.active {
  font-weight: 600;
  background: var(--color-surface);
  color: var(--color-text);
}

.nav-item.active :deep(svg) {
  color: var(--color-accent);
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
  white-space: nowrap;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--color-text-muted);
  text-transform: uppercase;
}

.folder-tools {
  container: folder-tools / inline-size;
  flex-shrink: 0;
  min-width: 0;
  margin-bottom: -8px;
}

.folder-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

@container folder-tools (max-width: 175px) {
  .sidebar-section-title {
    padding-inline: 3px;
  }

  .open-folder :deep(svg) {
    display: none;
  }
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
  width: 24px;
  height: 24px;
  padding: 0;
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

.sidebar.collapsed {
  padding-inline: 10px;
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

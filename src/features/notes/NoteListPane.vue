<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import BaseDialog from "@/components/ui/BaseDialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import { normalizeApiError } from "@/services/ipc";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore, type FolderNode } from "@/stores/workspace";
import type { NoteSummary, RecoveryDraft, TrashItem } from "@/types/api";

interface HighlightPart {
  text: string;
  match: boolean;
}

const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();

const searchInput = ref("");
const createOpen = ref(false);
const renameTarget = ref<NoteSummary | null>(null);
const moveTarget = ref<NoteSummary | null>(null);
const moveFolder = ref("");
const deleteTarget = ref<NoteSummary | null>(null);
const menu = ref<{ x: number; y: number; note: NoteSummary } | null>(null);
const rebuilding = ref(false);
let searchTimer: number | null = null;

const createParent = computed(() =>
  workspace.viewMode === "folder" ? workspace.selectedFolder : null,
);

const moveFolders = computed(() => {
  const list: Array<{ path: string; label: string }> = [{ path: "", label: "根目录" }];
  const walk = (nodes: FolderNode[], prefix: string) => {
    for (const node of nodes) {
      list.push({ path: node.path, label: `${prefix}${node.name}` });
      walk(node.children, `${prefix}${node.name} / `);
    }
  };
  walk(workspace.folderTree, "");
  return list;
});

const menuStyle = computed(() => {
  if (!menu.value) return {};
  const width = 168;
  const height = 190;
  const left = Math.min(menu.value.x, window.innerWidth - width - 8);
  const top = Math.min(menu.value.y, window.innerHeight - height - 8);
  return { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` };
});

watch(searchInput, (value) => {
  if (searchTimer !== null) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    void workspace.runSearch(value);
  }, 250);
});

watch(
  () => workspace.viewMode,
  (mode) => {
    if (mode !== "search" && searchInput.value) {
      if (searchTimer !== null) window.clearTimeout(searchTimer);
      searchInput.value = "";
    }
    menu.value = null;
  },
);

function formatDate(iso: string | null): string {
  if (!iso) return "未知时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function errorMessage(error: unknown): string {
  return normalizeApiError(error).message;
}

function highlightParts(text: string, keyword: string): HighlightPart[] {
  if (!keyword) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const needle = keyword.toLowerCase();
  if (!needle) return [{ text, match: false }];
  const parts: HighlightPart[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const index = lower.indexOf(needle, cursor);
    if (index < 0) {
      parts.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (index > cursor) parts.push({ text: text.slice(cursor, index), match: false });
    parts.push({ text: text.slice(index, index + needle.length), match: true });
    cursor = index + needle.length;
  }
  return parts.length ? parts : [{ text, match: false }];
}

async function chooseRoot() {
  const selected = await workspace.chooseRoot();
  if (!selected && workspace.error) toast.error(workspace.error.message);
}

async function openNote(relativePath: string) {
  if (workspace.selectedPath === relativePath) return;
  const closed = await session.close();
  if (!closed) {
    toast.error("当前笔记尚未保存，无法切换");
    return;
  }
  workspace.selectNote(relativePath);
  const opened = await session.open(relativePath);
  if (!opened) {
    toast.error(session.saveError?.message ?? "无法打开笔记");
  }
}

function promptCreate() {
  if (!workspace.configured) {
    void chooseRoot();
    return;
  }
  createOpen.value = true;
}

async function submitCreate(title: string) {
  createOpen.value = false;
  const closed = await session.close();
  if (!closed) {
    toast.error("当前笔记尚未保存，已取消新建");
    return;
  }
  try {
    const document = await workspace.createNote(createParent.value, title);
    workspace.selectNote(document.relativePath);
    await session.open(document.relativePath);
    toast.success("已新建笔记");
  } catch (error) {
    toast.error(`新建失败：${errorMessage(error)}`);
    if (workspace.selectedPath) await session.open(workspace.selectedPath);
  }
}

function openMenu(event: MouseEvent, note: NoteSummary) {
  menu.value = { x: event.clientX, y: event.clientY, note };
}

function closeMenu() {
  menu.value = null;
}

async function togglePin(note: NoteSummary) {
  menu.value = null;
  try {
    await workspace.setPinned(note.relativePath, !note.pinned);
    toast.success(note.pinned ? "已取消置顶" : "已置顶");
  } catch (error) {
    toast.error(`置顶失败：${errorMessage(error)}`);
  }
}

function startRename(note: NoteSummary) {
  menu.value = null;
  renameTarget.value = note;
}

async function submitRename(newName: string) {
  const note = renameTarget.value;
  renameTarget.value = null;
  if (!note) return;
  const selected = workspace.selectedPath === note.relativePath;
  if (selected) {
    const flushed = await session.flush();
    if (!flushed) {
      toast.error("当前笔记尚未保存，已取消重命名");
      return;
    }
  }
  try {
    const document = await workspace.renameNote(note.relativePath, newName);
    if (selected) await session.open(document.relativePath);
    toast.success("已重命名");
  } catch (error) {
    toast.error(`重命名失败：${errorMessage(error)}`);
  }
}

function startMove(note: NoteSummary) {
  menu.value = null;
  moveTarget.value = note;
  const parent = note.relativePath.includes("/")
    ? note.relativePath.slice(0, note.relativePath.lastIndexOf("/"))
    : "";
  moveFolder.value = parent;
}

async function submitMove() {
  const note = moveTarget.value;
  moveTarget.value = null;
  if (!note) return;
  const selected = workspace.selectedPath === note.relativePath;
  if (selected) {
    const flushed = await session.flush();
    if (!flushed) {
      toast.error("当前笔记尚未保存，已取消移动");
      return;
    }
  }
  try {
    const document = await workspace.moveNote(note.relativePath, moveFolder.value);
    if (selected) await session.open(document.relativePath);
    toast.success("已移动笔记");
  } catch (error) {
    toast.error(`移动失败：${errorMessage(error)}`);
  }
}

function startDelete(note: NoteSummary) {
  menu.value = null;
  deleteTarget.value = note;
}

async function confirmDelete() {
  const note = deleteTarget.value;
  deleteTarget.value = null;
  if (!note) return;
  const selected = workspace.selectedPath === note.relativePath;
  if (selected) {
    const flushed = await session.flush();
    if (!flushed) {
      toast.error("当前笔记尚未保存，已取消删除");
      return;
    }
  }
  try {
    await workspace.trashNote(note.relativePath);
    if (selected) session.reset();
    toast.info("已移入回收站，可在回收站中恢复");
  } catch (error) {
    toast.error(`删除失败：${errorMessage(error)}`);
  }
}

async function restore(item: TrashItem) {
  const closed = await session.close();
  if (!closed) {
    toast.error("当前笔记尚未保存，无法恢复笔记");
    return;
  }
  try {
    const document = await workspace.restoreNote(item.trashId);
    workspace.selectNote(document.relativePath);
    await session.open(document.relativePath);
    toast.success("笔记已恢复");
  } catch (error) {
    toast.error(`恢复失败：${errorMessage(error)}`);
  }
}

function draftTitle(draft: RecoveryDraft): string {
  const name = draft.relativePath.split("/").pop() ?? draft.relativePath;
  return name.replace(/\.md$/i, "");
}

function draftPreview(draft: RecoveryDraft): string {
  const text = draft.content.replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text || "（空草稿）";
}

async function restoreDraft(draft: RecoveryDraft) {
  const closed = await session.close();
  if (!closed) {
    toast.error("当前笔记尚未保存，无法恢复草稿");
    return;
  }
  workspace.selectNote(draft.relativePath);
  const opened = await session.open(draft.relativePath);
  if (!opened) {
    workspace.clearSelection();
    toast.error("笔记文件不存在或无法读取，草稿仍保留在恢复中心");
    return;
  }
  const restored = await session.restoreRecoveryDraft();
  if (restored) {
    await workspace.refreshRecoveryDrafts();
    toast.success("恢复草稿已写回笔记");
  } else {
    toast.error(session.saveError?.message ?? "恢复草稿失败");
  }
}

async function discardDraft(draft: RecoveryDraft) {
  try {
    await workspace.deleteRecoveryDraft(draft.relativePath);
    toast.info("恢复草稿已删除");
  } catch (error) {
    toast.error(`删除草稿失败：${errorMessage(error)}`);
  }
}

async function refresh() {
  await workspace.refreshAll();
  if (workspace.viewMode === "search" && workspace.searchQuery) {
    await workspace.runSearch(workspace.searchQuery);
  }
  if (workspace.error) toast.error(workspace.error.message);
  else toast.success("工作区已刷新");
}

async function rebuildIndex() {
  if (rebuilding.value) return;
  rebuilding.value = true;
  try {
    const count = await workspace.rebuildSearchIndex();
    toast.success(`索引已重建：${count} 篇笔记`);
  } catch (error) {
    toast.error(`重建索引失败：${errorMessage(error)}`);
  } finally {
    rebuilding.value = false;
  }
}

onMounted(() => window.addEventListener("click", closeMenu));
onBeforeUnmount(() => {
  window.removeEventListener("click", closeMenu);
  if (searchTimer !== null) window.clearTimeout(searchTimer);
});

defineExpose({ promptCreate });
</script>

<template>
  <section class="note-list-pane">
    <header class="pane-header">
      <div class="pane-title">
        <h2>{{ workspace.viewTitle }}</h2>
        <p class="muted">{{ workspace.viewSubtitle }}</p>
      </div>
      <div class="pane-actions">
        <button
          class="icon-btn"
          :disabled="!workspace.configured || workspace.notesLoading"
          title="刷新工作区"
          @click="refresh"
        >
          <AppIcon name="refresh" />
        </button>
        <button
          v-if="workspace.viewMode !== 'trash'"
          class="icon-btn"
          :disabled="!workspace.configured"
          title="新建笔记"
          @click="promptCreate"
        >
          <AppIcon name="plus" />
        </button>
      </div>
    </header>

    <div
      v-if="workspace.viewMode !== 'trash' && workspace.viewMode !== 'recovery'"
      class="search-box"
    >
      <AppIcon name="search" />
      <input
        v-model="searchInput"
        type="search"
        placeholder="搜索标题与正文…"
        aria-label="搜索标题与正文"
      />
      <button
        v-if="searchInput"
        class="search-clear"
        type="button"
        aria-label="清空搜索"
        @click="searchInput = ''"
      >
        ×
      </button>
    </div>

    <div v-if="workspace.viewMode === 'search'" class="index-row">
      <button class="link-btn" type="button" :disabled="rebuilding" @click="rebuildIndex">
        {{ rebuilding ? "重建中…" : "重建搜索索引" }}
      </button>
    </div>

    <div v-if="!workspace.configured" class="pane-empty">
      <AppIcon name="folder" class="empty-icon" />
      <h3>选择笔记根目录</h3>
      <p class="muted">
        QuickNote 使用普通 Markdown 文件作为正文来源。选择目录不会修改其中已有内容。
      </p>
      <button class="btn btn-primary" @click="chooseRoot">选择本地文件夹</button>
    </div>

    <div v-else-if="workspace.viewMode === 'trash'" class="pane-scroll">
      <div v-if="!workspace.trashItems.length" class="pane-empty">
        <AppIcon name="trash" class="empty-icon" />
        <h3>回收站为空</h3>
        <p class="muted">删除的笔记会先移入回收站，可在这里恢复。</p>
      </div>
      <ul v-else class="note-list trash-list">
        <li v-for="item in workspace.trashItems" :key="item.trashId">
          <div class="trash-item">
            <div class="trash-info">
              <span class="note-title">{{ item.title }}</span>
              <span class="note-meta">
                <span class="note-path">{{ item.originalRelativePath }}</span>
                <span>删除于 {{ formatDate(item.deletedAt) }} · {{ formatSize(item.size) }}</span>
              </span>
            </div>
            <button class="btn" type="button" @click="restore(item)">恢复</button>
          </div>
        </li>
      </ul>
    </div>

    <div v-else-if="workspace.viewMode === 'recovery'" class="pane-scroll">
      <div v-if="!workspace.recoveryDrafts.length" class="pane-empty">
        <AppIcon name="clock" class="empty-icon" />
        <h3>没有恢复草稿</h3>
        <p class="muted">编辑后未成功保存时，QuickNote 会把内容暂存到这里。</p>
      </div>
      <ul v-else class="note-list recovery-list">
        <li v-for="draft in workspace.recoveryDrafts" :key="draft.relativePath">
          <div class="recovery-item">
            <div class="recovery-info">
              <span class="note-title">{{ draftTitle(draft) }}</span>
              <span class="note-path mono">{{ draft.relativePath }}</span>
              <span class="note-meta">保存于 {{ formatDate(draft.savedAt) }}</span>
              <span class="recovery-preview">{{ draftPreview(draft) }}</span>
            </div>
            <div class="recovery-actions">
              <button class="btn" type="button" @click="discardDraft(draft)">删除</button>
              <button class="btn btn-primary" type="button" @click="restoreDraft(draft)">
                恢复
              </button>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <div v-else-if="workspace.notesLoading" class="skeleton-list" aria-label="加载中">
      <div v-for="index in 6" :key="index" class="skeleton-item" />
    </div>

    <div v-else-if="workspace.viewMode === 'search'" class="pane-scroll">
      <div v-if="workspace.searchPending" class="pane-empty">
        <p class="muted">正在搜索标题与正文…</p>
      </div>
      <div v-else-if="workspace.searchError" class="pane-empty">
        <AppIcon name="alert" class="empty-icon" />
        <h3>搜索失败</h3>
        <p class="muted">{{ workspace.searchError.message }}</p>
        <button class="btn" type="button" @click="rebuildIndex">重建索引并重试</button>
      </div>
      <div v-else-if="!workspace.searchHits.length" class="pane-empty">
        <AppIcon name="search" class="empty-icon" />
        <h3>没有匹配的笔记</h3>
        <p class="muted">尝试更短的关键词，或重建搜索索引。</p>
      </div>
      <ul v-else class="note-list">
        <li v-for="hit in workspace.searchHits" :key="hit.relativePath">
          <button
            class="note-item"
            :class="{ active: hit.relativePath === workspace.selectedPath }"
            @click="openNote(hit.relativePath)"
          >
            <span class="note-title-row">
              <span class="note-title">
                <template
                  v-for="(part, index) in highlightParts(hit.title, workspace.searchQuery)"
                  :key="index"
                >
                  <mark v-if="part.match">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <span v-if="hit.matchInTitle" class="match-badge">标题</span>
            </span>
            <span class="note-snippet">
              <template
                v-for="(part, index) in highlightParts(hit.snippet, workspace.searchQuery)"
                :key="index"
              >
                <mark v-if="part.match">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <span class="note-meta">
              <span class="note-path">{{ hit.relativePath }}</span>
              <span>{{ formatDate(hit.modifiedAt) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>

    <div v-else-if="!workspace.visibleNotes.length" class="pane-empty">
      <AppIcon name="file" class="empty-icon" />
      <h3>
        {{
          workspace.viewMode === "pinned"
            ? "还没有置顶笔记"
            : workspace.viewMode === "recent"
              ? "还没有最近打开的笔记"
              : "这个位置没有 Markdown 笔记"
        }}
      </h3>
      <p class="muted">
        {{
          workspace.viewMode === "folder"
            ? "新建笔记会保存为真实的 .md 文件。"
            : "打开或置顶笔记后会出现在这里。"
        }}
      </p>
      <button
        v-if="workspace.viewMode === 'folder'"
        class="btn btn-primary"
        type="button"
        @click="promptCreate"
      >
        新建第一篇笔记
      </button>
    </div>

    <div v-else class="pane-scroll">
      <ul class="note-list">
        <li v-for="note in workspace.visibleNotes" :key="note.relativePath">
          <button
            class="note-item"
            :class="{ active: note.relativePath === workspace.selectedPath }"
            @click="openNote(note.relativePath)"
            @contextmenu.prevent="openMenu($event, note)"
          >
            <span class="note-title-row">
              <span class="note-title">{{ note.title }}</span>
              <span v-if="note.pinned" class="pin-badge" title="已置顶">★</span>
            </span>
            <span class="note-meta">
              <span class="note-path">{{ note.relativePath }}</span>
              <span>{{ formatDate(note.modifiedAt) }} · {{ formatSize(note.size) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>

    <div v-if="menu" class="context-menu" role="menu" :style="menuStyle" @click.stop>
      <button type="button" role="menuitem" @click="togglePin(menu.note)">
        {{ menu.note.pinned ? "取消置顶" : "置顶笔记" }}
      </button>
      <button type="button" role="menuitem" @click="startRename(menu.note)">重命名</button>
      <button type="button" role="menuitem" @click="startMove(menu.note)">移动到…</button>
      <button class="danger" type="button" role="menuitem" @click="startDelete(menu.note)">
        删除到回收站
      </button>
    </div>

    <PromptDialog
      :open="createOpen"
      title="新建笔记"
      label="标题"
      initial="未命名笔记"
      confirm-text="创建"
      hint="将保存为 Markdown 文件；同名时自动添加序号，不会覆盖已有文件。"
      @confirm="submitCreate"
      @cancel="createOpen = false"
    />

    <PromptDialog
      :open="renameTarget !== null"
      title="重命名笔记"
      label="新标题"
      :initial="renameTarget?.title ?? ''"
      confirm-text="重命名"
      @confirm="submitRename"
      @cancel="renameTarget = null"
    />

    <BaseDialog
      :open="moveTarget !== null"
      title="移动笔记"
      width="420px"
      @close="moveTarget = null"
    >
      <label class="field">
        <span>目标文件夹</span>
        <select v-model="moveFolder">
          <option v-for="folder in moveFolders" :key="folder.path" :value="folder.path">
            {{ folder.label }}
          </option>
        </select>
      </label>
      <p class="field-hint">移动不会覆盖目标文件夹中的同名笔记。</p>
      <template #footer>
        <button class="btn" type="button" @click="moveTarget = null">取消</button>
        <button class="btn btn-primary" type="button" @click="submitMove">移动</button>
      </template>
    </BaseDialog>

    <ConfirmDialog
      :open="deleteTarget !== null"
      title="删除到回收站"
      :message="`确定将“${deleteTarget?.title ?? ''}”移入回收站吗？\n\n笔记不会永久删除，可以稍后从回收站恢复。`"
      confirm-text="移入回收站"
      danger
      @confirm="confirmDelete"
      @cancel="deleteTarget = null"
    />
  </section>
</template>

<style scoped>
.note-list-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
  background: var(--color-surface);
}

.pane-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-4) var(--space-3);
  border-bottom: 1px solid var(--color-border);
}

.pane-title {
  min-width: 0;
}

.pane-header h2 {
  margin: 0;
  overflow: hidden;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-header p {
  margin: 4px 0 0;
  font-size: 11px;
}

.pane-actions {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: var(--space-3);
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
}

.search-box input {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.search-clear {
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.index-row {
  display: flex;
  justify-content: flex-end;
  margin: -6px var(--space-3) var(--space-2);
}

.link-btn {
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 10px;
  text-decoration: underline;
  cursor: pointer;
}

.link-btn:hover:not(:disabled) {
  color: var(--color-accent);
}

.pane-scroll {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow-y: auto;
}

.pane-empty {
  margin: auto;
  max-width: 260px;
  padding: var(--space-5);
  text-align: center;
}

.empty-icon {
  width: 28px;
  height: 28px;
  color: var(--color-text-muted);
  opacity: 0.7;
}

.pane-empty h3 {
  margin: var(--space-3) 0 var(--space-2);
  font-size: 14px;
}

.pane-empty p {
  margin: 0 0 var(--space-4);
  font-size: 12px;
  line-height: 1.6;
}

.note-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0 var(--space-2) var(--space-3);
  list-style: none;
}

.note-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 5px;
  padding: 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.note-item:hover {
  background: var(--color-surface-muted);
}

.note-item.active {
  background: var(--color-accent-soft);
}

.note-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.note-title {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pin-badge {
  flex-shrink: 0;
  color: var(--color-accent);
  font-size: 11px;
}

.match-badge {
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--color-accent-soft);
  padding: 1px 6px;
  color: var(--color-accent);
  font-size: 9px;
}

.note-snippet {
  display: -webkit-box;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.note-snippet mark,
.note-title mark {
  border-radius: 2px;
  background: color-mix(in srgb, var(--color-accent) 26%, transparent);
  color: inherit;
}

.note-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 10px;
  color: var(--color-text-muted);
}

.note-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-list {
  padding-top: var(--space-2);
}

.trash-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.trash-info {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 4px;
}

.trash-item .btn {
  flex-shrink: 0;
}

.recovery-list {
  padding-top: var(--space-2);
}

.recovery-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
}

.recovery-info {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.recovery-preview {
  display: -webkit-box;
  overflow: hidden;
  margin-top: 3px;
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.recovery-actions {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
}

.context-menu {
  position: fixed;
  z-index: 70;
  display: flex;
  width: 168px;
  flex-direction: column;
  padding: 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
}

.context-menu button {
  padding: 7px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.context-menu button:hover {
  background: var(--color-surface-muted);
}

.context-menu button.danger {
  color: var(--color-danger);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.field select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: 12px;
}

.field-hint {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
  font-size: 11px;
}

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--space-3);
}

.skeleton-item {
  height: 58px;
  border-radius: var(--radius-sm);
  background: linear-gradient(
    90deg,
    var(--color-surface-muted),
    var(--color-border),
    var(--color-surface-muted)
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s linear infinite;
}

@keyframes shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}
</style>

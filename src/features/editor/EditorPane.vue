<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import AppIcon from "@/components/ui/AppIcon.vue";
import { assetService } from "@/services/asset.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import type { EditorRenderMode } from "./editor-adapter";
import { relativeAssetFromWorkspace } from "./markdown/asset-url";
import { isSafeExternalUrl } from "./markdown/link-utils";
import MarkdownEditor from "./MarkdownEditor.vue";

const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();

const mode = ref<EditorRenderMode>("inline");
const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null);
let unlistenDrop: (() => void) | null = null;

const title = computed(() => {
  if (!session.path) return "未选择笔记";
  return workspace.selectedSummary?.title ?? session.title;
});

const saveLabel = computed(() => {
  switch (session.saveState) {
    case "dirty":
      return "未保存";
    case "saving":
      return "正在保存…";
    case "saved":
      return "已保存";
    case "error":
      return "保存失败";
    case "conflict":
      return "保存已暂停";
    default:
      return "只读";
  }
});

const saveTone = computed(() => {
  switch (session.saveState) {
    case "saved":
      return "ok";
    case "error":
    case "conflict":
      return "danger";
    case "dirty":
    case "saving":
      return "pending";
    default:
      return "";
  }
});

const pinned = computed(() => workspace.selectedSummary?.pinned === true);

async function saveNow() {
  const saved = await session.flush();
  if (saved) {
    toast.success("已保存到 Markdown 文件");
  } else if (session.saveError) {
    toast.error(`${session.saveError.message}（${session.saveError.code}）`);
  }
}

async function togglePin() {
  const relativePath = workspace.selectedPath;
  if (!relativePath) return;
  const next = !pinned.value;
  try {
    await workspace.setPinned(relativePath, next);
    toast.success(next ? "已置顶" : "已取消置顶");
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "置顶失败");
  }
}

async function useDiskVersion() {
  const success = await session.useDiskVersion();
  if (success) toast.info("已载入磁盘版本");
}

async function saveAsCopy() {
  const copy = await session.saveAsCopy();
  if (!copy) return;
  await workspace.refreshNotes();
  workspace.selectNote(copy);
  await session.open(copy);
}

async function restoreDraft() {
  const restored = await session.restoreRecoveryDraft();
  if (restored) toast.success("恢复草稿已写回笔记");
  else if (session.saveError) toast.error(session.saveError.message);
}

function setMode(nextMode: EditorRenderMode) {
  mode.value = nextMode;
}

async function pasteImageMarkdown(): Promise<string | null> {
  const notePath = session.path;
  if (!notePath) return null;
  try {
    const asset = await assetService.saveClipboardImage();
    return `\n![](${relativeAssetFromWorkspace(notePath, asset.relativePath)})\n`;
  } catch (error) {
    toast.error(`粘贴图片失败：${normalizeApiError(error).message}`);
    return null;
  }
}

async function insertClipboardImage() {
  if (!session.path) {
    toast.info("请先打开一篇笔记");
    return;
  }
  const markdown = await pasteImageMarkdown();
  if (markdown) editor.value?.insertText(markdown);
}

async function importDroppedFiles(paths: string[]) {
  const notePath = session.path;
  if (!notePath || !paths.length) return;
  for (const path of paths) {
    try {
      const asset = await assetService.importFile(path);
      const relative = relativeAssetFromWorkspace(notePath, asset.relativePath);
      editor.value?.insertText(`\n![](${relative})\n`);
      toast.success(`已插入图片：${asset.relativePath}`);
    } catch (error) {
      toast.error(`导入图片失败：${normalizeApiError(error).message}`);
    }
  }
}

async function openLink(url: string) {
  if (!isSafeExternalUrl(url)) {
    toast.error("不允许打开该链接协议");
    return;
  }
  try {
    await systemService.openUrl(url);
  } catch (error) {
    toast.error(`无法打开链接：${normalizeApiError(error).message}`);
  }
}

function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void saveNow();
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  try {
    const { listen } = await import("@tauri-apps/api/event");
    unlistenDrop = await listen<string[]>("quicknote-file-drop", (event) => {
      void importDroppedFiles(event.payload);
    });
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  unlistenDrop?.();
});
</script>

<template>
  <section class="editor-pane">
    <header class="editor-header">
      <div class="editor-title-block">
        <div class="editor-title-row">
          <h2>{{ title }}</h2>
          <button
            v-if="workspace.selectedPath"
            class="pin-toggle"
            :class="{ active: pinned }"
            type="button"
            :title="pinned ? '取消置顶' : '置顶笔记'"
            @click="togglePin"
          >
            ★
          </button>
        </div>
        <p v-if="workspace.selectedPath" class="muted mono">
          {{ workspace.selectedPath }}
        </p>
        <p v-else class="muted">从中间列表选择一篇笔记开始编辑</p>
      </div>
      <div class="editor-header-actions">
        <span v-if="workspace.selectedPath" class="save-badge" :class="saveTone">
          <span class="save-dot" />
          {{ saveLabel }}
        </span>
        <button
          v-if="workspace.selectedPath"
          class="btn btn-ghost"
          type="button"
          title="保存（Ctrl+S）"
          @click="saveNow"
        >
          保存
        </button>
        <RouterLink class="btn btn-ghost" to="/editor-lab">编辑器试验</RouterLink>
      </div>
    </header>

    <div class="editor-toolbar" aria-label="编辑器工具栏">
      <div class="mode-switch" role="group" aria-label="编辑模式">
        <button
          type="button"
          :class="{ active: mode === 'inline' }"
          title="Typora 式行内渲染"
          @click="setMode('inline')"
        >
          行内
        </button>
        <button
          type="button"
          :class="{ active: mode === 'source' }"
          title="显示 Markdown 源码"
          @click="setMode('source')"
        >
          源码
        </button>
      </div>
      <button
        class="btn btn-ghost toolbar-action"
        type="button"
        :disabled="!workspace.selectedPath"
        title="粘贴剪贴板图片"
        @click="insertClipboardImage"
      >
        粘贴图片
      </button>
      <span class="toolbar-hint">Ctrl+点击链接打开 · 可直接拖入图片 · 表格单元格可直接编辑</span>
    </div>

    <div v-if="session.conflict" class="banner danger">
      <AppIcon name="alert" />
      <div class="banner-text">
        <strong>
          {{
            session.conflict.reason === "deleted"
              ? "文件已在 QuickNote 外部被删除"
              : "笔记已被其他程序修改"
          }}
        </strong>
        <span>
          {{
            session.conflict.reason === "deleted"
              ? "本地缓冲区仍保留，可另存为副本，不会自动重建原文件。"
              : "自动保存已暂停，QuickNote 不会覆盖磁盘上的新内容。"
          }}
        </span>
      </div>
      <div class="banner-actions">
        <button
          v-if="session.conflict.reason === 'modified'"
          class="btn"
          type="button"
          @click="useDiskVersion"
        >
          载入磁盘版本
        </button>
        <button class="btn btn-primary" type="button" @click="saveAsCopy">另存为副本</button>
      </div>
    </div>

    <div v-if="session.recoveryDraft" class="banner warning">
      <AppIcon name="clock" />
      <div class="banner-text">
        <strong>检测到未保存的恢复草稿</strong>
        <span>
          保存于
          {{
            new Date(session.recoveryDraft.savedAt).toLocaleString("zh-CN")
          }}。可以恢复到编辑器，或丢弃草稿。
        </span>
      </div>
      <div class="banner-actions">
        <button class="btn" type="button" @click="session.discardRecoveryDraft()">丢弃</button>
        <button class="btn btn-primary" type="button" @click="restoreDraft">恢复草稿</button>
      </div>
    </div>

    <div v-if="session.saveState === 'error' && session.saveError" class="banner danger">
      <AppIcon name="alert" />
      <div class="banner-text">
        <strong>保存失败，编辑器缓冲区已保留</strong>
        <span>{{ session.saveError.message }}（{{ session.saveError.code }}）</span>
      </div>
      <div class="banner-actions">
        <button class="btn" type="button" @click="saveNow">重试保存</button>
      </div>
    </div>

    <div class="editor-body">
      <div v-if="!workspace.configured" class="editor-empty">
        <h3>还没有选择笔记根目录</h3>
        <p class="muted">请先在左侧选择一个本地文件夹，QuickNote 不会修改目录结构。</p>
      </div>
      <div v-else-if="!workspace.selectedPath" class="editor-empty">
        <h3>开始记录</h3>
        <p class="muted">从中间列表选择一篇笔记，或新建一篇 Markdown 笔记。</p>
        <p class="muted small">自动保存会在停止输入约 600ms 后触发，并校验 SHA-256 revision。</p>
      </div>
      <div v-else-if="session.loading" class="editor-empty">正在读取笔记…</div>
      <div v-else-if="!session.path" class="editor-empty">
        <h3>无法读取这篇笔记</h3>
        <p class="muted">
          {{ session.saveError?.message ?? workspace.error?.message ?? "未知错误" }}
        </p>
      </div>
      <div v-else class="editor-host-wrap">
        <MarkdownEditor
          ref="editor"
          :key="session.path"
          :model-value="session.content"
          :note-path="session.path"
          :mode="mode"
          :paste-image="pasteImageMarkdown"
          height="100%"
          @update:model-value="session.updateContent"
          @open-link="openLink"
        />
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

.editor-title-block {
  min-width: 0;
}

.editor-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.editor-title-block h2 {
  margin: 0;
  overflow: hidden;
  font-size: 18px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pin-toggle {
  border: 0;
  background: transparent;
  color: var(--color-border);
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}

.pin-toggle.active,
.pin-toggle:hover {
  color: var(--color-accent);
}

.editor-title-block p {
  margin: 4px 0 0;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.save-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: 10px;
  white-space: nowrap;
}

.save-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentcolor;
  opacity: 0.6;
}

.save-badge.ok {
  border-color: color-mix(in srgb, var(--color-success) 40%, transparent);
  color: var(--color-success);
}

.save-badge.pending {
  border-color: color-mix(in srgb, var(--color-warning) 40%, transparent);
  color: var(--color-warning);
}

.save-badge.danger {
  border-color: var(--color-danger-border);
  color: var(--color-danger);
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

.mode-switch {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
}

.mode-switch button {
  padding: 3px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.mode-switch button.active {
  background: var(--color-accent);
  color: #ffffff;
}

.toolbar-action {
  padding: 4px 9px;
  font-size: 11px;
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
  margin: 0 4px;
  background: var(--color-border);
}

.toolbar-hint {
  margin-left: auto;
  color: var(--color-text-muted);
  font-size: 11px;
}

.banner {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: 8px var(--space-5);
  border-bottom: 1px solid var(--color-border);
  font-size: 12px;
}

.banner :deep(svg) {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin-top: 2px;
}

.banner.danger {
  border-bottom-color: var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.banner.warning {
  background: color-mix(in srgb, var(--color-warning) 10%, var(--color-surface));
  color: var(--color-warning);
}

.banner-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.banner-text strong {
  font-size: 12px;
}

.banner-text span {
  color: var(--color-text-muted);
  line-height: 1.5;
}

.banner-actions {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
}

.editor-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}

.editor-host-wrap {
  min-height: 0;
  flex: 1;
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

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import AppIcon from "@/components/ui/AppIcon.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { useEditorAssets } from "@/features/editor/use-editor-assets";
import MarkdownEditor from "@/features/editor/MarkdownEditor.vue";
import { normalizeApiError } from "@/services/ipc";
import { noteService } from "@/services/note.service";
import { systemService } from "@/services/system.service";
import { listenForWindowQuit, windowQuitGeneration } from "@/services/window-quit";
import { useDailyCapture } from "./daily-capture";
import { useAppStore } from "@/stores/app";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import { buildQuickNoteTitle } from "./quick-capture-model";

const route = useRoute();
/** 窗口创建时固定的目标工作区；切换主窗口工作区不会改变这里的写入位置。 */
const targetWorkspaceId = ref<string | null>(
  typeof route.query.workspaceId === "string" ? route.query.workspaceId : null,
);

const app = useAppStore();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const toast = useToastStore();

const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const busy = ref(false);
const finishing = ref(false);
const composing = ref(false);
const daily = useDailyCapture();
const dailyInput = ref<HTMLTextAreaElement | null>(null);
const dailyMode = daily.enabled;
function onDailyInput(event: Event) {
  if (
    busy.value ||
    daily.running.value ||
    session.exitLocked ||
    windowQuitGeneration.value !== null
  )
    return;
  try {
    daily.update((event.target as HTMLTextAreaElement).value);
  } catch (error) {
    toast.error("无法保存本地草稿：" + normalizeApiError(error).message);
  }
}
async function saveDaily() {
  try {
    await daily.save();
    await emitWorkspaceChanged();
    return true;
  } catch (error) {
    toast.error(normalizeApiError(error).message);
    return false;
  }
}
const initializing = ref(true);
const workspaceMissing = ref(false);

let unlistenFocus: (() => void) | null = null;
let unlistenQuit: (() => void) | null = null;
let unlistenSync: (() => void) | null = null;
let unlistenClose: (() => void) | null = null;

const canEdit = computed(
  () =>
    (dailyMode.value || session.path !== null) &&
    !busy.value &&
    !session.exitLocked &&
    windowQuitGeneration.value === null,
);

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
      return "准备中";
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

const { pasteImageMarkdown, insertClipboardImage, openLink } = useEditorAssets({
  editor,
  notePath: computed(() => session.path),
  workspaceId: computed(() => targetWorkspaceId.value ?? session.workspaceId),
  // 旧快记窗口可能在主窗口重定位后继续存活：附件写入必须携带会话根。
  workspaceRoot: computed(() => session.workspaceRoot),
});

async function emitWorkspaceChanged() {
  try {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("quicknote-workspace-changed", session.path);
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }
}

async function createNoteInternal() {
  const id = targetWorkspaceId.value ?? workspace.currentWorkspaceId;
  const root =
    id === workspace.currentWorkspaceId
      ? workspace.root
      : workspace.workspaces.find((w) => w.id === id)?.root;
  if (id && root && daily.enable(id, root)) {
    targetWorkspaceId.value = id;
    workspaceMissing.value = false;
    await nextTick();
    focusEditorSoon();
    return;
  }
  const document = await noteService.create(
    {
      parentRelativePath: null,
      title: buildQuickNoteTitle(new Date()),
      content: "",
    },
    targetWorkspaceId.value,
  );
  const opened = await session.open(document.relativePath, targetWorkspaceId.value);
  if (!opened) {
    toast.error(session.saveError?.message ?? "无法打开新的快速记录");
    return;
  }
  workspaceMissing.value = false;
  initializing.value = false;
  await nextTick();
  // Only a newly created, untouched note starts after its generated heading.
  if (
    session.path === document.relativePath &&
    session.content === document.content &&
    !session.dirty
  ) {
    editor.value?.setSelection(document.content.replace(/\r\n?/g, "\n").length);
  }
  focusEditorSoon();
  await emitWorkspaceChanged();
}

async function createNote() {
  if (busy.value || session.exitLocked) return;
  busy.value = true;
  try {
    await createNoteInternal();
  } catch (error) {
    const apiError = normalizeApiError(error);
    if (apiError.code === "WORKSPACE_NOT_CONFIGURED" || apiError.code === "WORKSPACE_NOT_FOUND") {
      workspaceMissing.value = true;
    }
    toast.error(`创建快速记录失败：${apiError.message}`);
  } finally {
    busy.value = false;
    initializing.value = false;
  }
}

function inputReady() {
  if (composing.value || !commitTableInput()) return false;
  if (!session.path || dailyMode.value) return true;
  const text = editor.value?.captureMarkdown();
  return text != null && text === session.content.replace(/\r\n?/g, "\n");
}

// Accept edits during a slow write. Only seal the window once the editor,
// including a pending cell/IME, still agrees with the acknowledged snapshot.
async function finishCapture(next: boolean) {
  if (initializing.value || busy.value || session.exitLocked || finishing.value) return;
  busy.value = true;
  try {
    if (composing.value) {
      toast.info("请先完成当前输入，再保存快速记录");
      return;
    }
    if (dailyMode.value) {
      if (!(await saveDaily())) return;
    } else {
      if (!inputReady() || session.conflict || !(await session.flushUntilClean())) {
        toast.error(session.saveError?.message ?? "仍有未保存的输入，请完成编辑后重试");
        return;
      }
      await emitWorkspaceChanged();
      if (!inputReady() || session.dirty || session.conflict || session.exitLocked) {
        toast.info("保存期间内容有变化，已保留快速记录，请再次确认");
        return;
      }
    }
    finishing.value = true;
    if (next) {
      if (!dailyMode.value) await createNoteInternal();
      focusEditorSoon();
    } else {
      await systemService.closeQuickWindow();
    }
  } catch (error) {
    toast.error(
      (next ? "继续记录失败：" : "关闭快速记录失败：") + normalizeApiError(error).message,
    );
  } finally {
    finishing.value = false;
    busy.value = false;
  }
}

function saveAndClose() {
  return finishCapture(false);
}

function saveAndContinue() {
  return finishCapture(true);
}

async function openMainWindow() {
  await emitWorkspaceChanged();
  await systemService.showMainWindow();
}

async function retrySave() {
  if (dailyMode.value) {
    if (canEdit.value && (await saveDaily())) toast.success("已保存");
    return;
  }
  if (busy.value || session.exitLocked || !inputReady()) return;
  if (session.conflict) {
    toast.error("保存已暂停，请先处理文件变化。");
    return;
  }
  const saved = await session.flushUntilClean();
  if (saved && !session.conflict && !session.dirty) toast.success("已保存");
  else if (session.saveError) toast.error(session.saveError.message);
}

function commitTableInput() {
  if (flushActiveTableEdit() !== false) return true;
  toast.error("请完成表格单元格编辑后再保存");
  return false;
}

function onKeydown(event: KeyboardEvent) {
  if (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.altKey &&
    !event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "s"
  ) {
    event.preventDefault();
    if (!event.repeat) void retrySave();
  }
}

function focusEditor() {
  if (dailyMode.value) {
    dailyInput.value?.focus();
    return;
  }
  if (session.path) editor.value?.focus();
}

/** 新窗口获得系统焦点可能晚于 Vue 挂载，补一次延迟聚焦。 */
function focusEditorSoon() {
  focusEditor();
  window.setTimeout(focusEditor, 250);
}

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("focus", focusEditor);
  try {
    unlistenQuit = await listenForWindowQuit(async () => {
      if (initializing.value || busy.value || composing.value) {
        return { ok: false, message: "快速记录正在处理，请稍后退出" };
      }
      if (dailyMode.value) {
        const ok = await saveDaily();
        return { ok, message: ok ? undefined : "每日快记保存失败" };
      }
      const result = await session.prepareExit();
      return {
        ok: result.ok,
        message: result.ok ? undefined : (result.failures[0]?.message ?? "快速记录保存失败"),
      };
    }, flushActiveTableEdit);
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }

  try {
    const { listen } = await import("@tauri-apps/api/event");
    unlistenFocus = await listen("quicknote-quick-focus", () => {
      if (!session.path && !dailyMode.value && !initializing.value && !busy.value) {
        void createNote();
      } else {
        focusEditorSoon();
      }
    });
    unlistenSync = await listen<number>("quicknote-request-sync-flush", async (event) => {
      const committed = !busy.value && inputReady();
      const saved =
        committed && (dailyMode.value ? await saveDaily() : await session.flushUntilClean());
      await systemService.syncFlushReady(
        event.payload,
        saved,
        saved
          ? undefined
          : committed
            ? (session.saveError?.message ?? "快速记录保存失败，已取消同步")
            : "请完成快速记录的表格编辑后重试同步",
      );
    });
  } catch {
    // 浏览器预览环境没有 Tauri 事件。
  }

  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    unlistenClose = await getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (session.exitLocked) return;
      await saveAndClose();
    });
  } catch {
    // 浏览器预览环境没有 Tauri 窗口 API。
  }

  await workspace.refreshStatus();
  if (targetWorkspaceId.value && targetWorkspaceId.value !== workspace.currentWorkspaceId)
    await workspace.refreshWorkspaces();
  if (!workspace.configured) {
    workspaceMissing.value = true;
    initializing.value = false;
  } else {
    await createNote();
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("focus", focusEditor);
  unlistenFocus?.();
  unlistenQuit?.();
  unlistenSync?.();
  unlistenClose?.();
});
</script>

<template>
  <div
    class="quick-capture"
    :inert="finishing"
    @compositionstart.capture="composing = true"
    @compositionend.capture="composing = false"
  >
    <header class="quick-header">
      <div class="quick-brand">
        <AppIcon name="capture" />
        <span>快速记录</span>
      </div>
      <div class="quick-meta">
        <span v-if="session.path" class="save-badge" :class="saveTone">
          <span class="save-dot" />
          {{ saveLabel }}
        </span>
        <span v-if="app.initialized" class="quick-shortcut" :title="app.quickCaptureShortcut">
          {{ app.quickCaptureShortcut }}
        </span>
      </div>
    </header>

    <p v-if="session.path" class="quick-path mono" :title="session.path">
      {{ session.path }}
    </p>

    <div v-if="workspaceMissing" class="quick-empty">
      <h2>还没有可用的笔记根目录</h2>
      <p class="muted">请先在主窗口选择笔记文件夹。</p>
      <div class="quick-empty-actions">
        <button class="btn btn-primary" type="button" @click="openMainWindow">打开主窗口</button>
        <button class="btn" type="button" :disabled="busy" @click="createNote">重新检测</button>
      </div>
    </div>

    <div v-else-if="initializing" class="quick-empty">
      <p class="muted">正在准备快速记录…</p>
    </div>

    <div v-else-if="dailyMode" class="quick-editor-wrap daily-capture">
      <label for="daily-capture-input">追加到 {{ daily.day.value }} 的每日笔记</label>
      <textarea
        id="daily-capture-input"
        ref="dailyInput"
        :value="daily.text.value"
        :readonly="!canEdit || daily.running.value"
        placeholder="记录此刻的想法…"
        @input="onDailyInput"
      />
    </div>
    <div v-else class="quick-editor-wrap">
      <div v-if="session.conflict" class="quick-banner danger">
        <AppIcon name="alert" />
        <span>
          {{
            session.conflict.reason === "deleted"
              ? "文件已在 QuickNote 外部被删除，内容仍保留。"
              : "笔记已被其他程序修改，自动保存已暂停，不会覆盖磁盘内容。"
          }}
        </span>
        <button class="btn btn-ghost" type="button" @click="openMainWindow">到主窗口处理</button>
      </div>
      <div v-else-if="session.saveState === 'error'" class="quick-banner danger">
        <AppIcon name="alert" />
        <span>{{ session.saveError?.message ?? "保存失败，内容仍保留在编辑器中。" }}</span>
        <button class="btn btn-ghost" type="button" @click="retrySave">重试保存</button>
      </div>

      <MarkdownEditor
        v-if="session.path"
        ref="editor"
        :key="session.path"
        :model-value="session.content"
        :note-path="session.path"
        :workspace-id="session.workspaceId"
        mode="inline"
        height="100%"
        :read-only="session.exitLocked || finishing"
        :paste-image="pasteImageMarkdown"
        @update:model-value="session.updateContent"
        @open-link="openLink"
      />
      <div v-else class="quick-empty">
        <p class="muted">当前没有打开的快速记录。</p>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="createNote">
          新建快速记录
        </button>
      </div>
    </div>

    <footer class="quick-footer">
      <button
        v-if="!dailyMode"
        class="btn"
        type="button"
        title="插入剪贴板图片"
        @click="insertClipboardImage"
      >
        粘贴图片
      </button>
      <div class="quick-actions">
        <button class="btn" type="button" @click="openMainWindow">打开主窗口</button>
        <button
          class="btn"
          type="button"
          :disabled="!canEdit"
          title="保存并创建下一条快速记录"
          @click="saveAndContinue"
        >
          保存并继续
        </button>
        <button
          class="btn btn-primary"
          type="button"
          :disabled="!canEdit"
          title="保存后关闭快速记录窗口"
          @click="saveAndClose"
        >
          保存并关闭
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.daily-capture {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}
.daily-capture textarea {
  flex: 1;
  min-height: 80px;
  resize: none;
  color: inherit;
  background: var(--color-bg);
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font: inherit;
}
.quick-capture {
  display: flex;
  height: 100vh;
  flex-direction: column;
  background: var(--color-surface);
}

.quick-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 8px var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.quick-brand {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 7px;
  color: var(--color-text);
  font-size: 13px;
  font-weight: 650;
}

.quick-brand :deep(svg) {
  width: 16px;
  height: 16px;
  color: var(--color-accent);
}

.quick-meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-3);
}

.save-badge {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: 12px;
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

.quick-shortcut {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}

@media (max-width: 360px) {
  .quick-header,
  .quick-meta {
    gap: var(--space-2);
  }
}

.quick-path {
  margin: 0;
  overflow: hidden;
  padding: 6px var(--space-4) 2px;
  color: var(--color-text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quick-editor-wrap {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}

.quick-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px var(--space-4);
  border-bottom: 1px solid var(--color-border);
  font-size: 12px;
}

.quick-banner.danger {
  border-bottom-color: var(--color-danger-border);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.quick-banner :deep(svg) {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.quick-banner span {
  flex: 1;
  line-height: 1.5;
}

.quick-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-5);
  text-align: center;
}

.quick-empty h2 {
  margin: 0;
  font-size: 16px;
}

.quick-empty p {
  margin: 0;
  max-width: 360px;
  line-height: 1.7;
}

.quick-empty-actions {
  display: flex;
  gap: var(--space-2);
}

.quick-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: 8px var(--space-4);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.quick-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-left: auto;
}

.mono {
  font-family: var(--font-mono);
}

.muted {
  color: var(--color-text-muted);
}
</style>

import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { ApiError, normalizeApiError } from "@/services/ipc";
import { SerialSaveQueue } from "@/services/save-queue";
import { useToastStore } from "./toast";
import type { NoteDocument, RecoveryDraft } from "@/types/api";

const AUTOSAVE_DELAY_MS = 600;
const RECOVERY_DELAY_MS = 1000;
const EXTERNAL_POLL_MS = 3000;

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict";

export interface ConflictState {
  reason: "modified" | "deleted";
  diskRevision: string;
}

/**
 * 当前编辑会话。所有正文保存在 Markdown 文件；本 Store 只持有内存缓冲区与保存状态。
 * 保存链路：600ms 防抖 -> 串行队列 -> Rust 文件写锁 + revision 校验 + 原子写入。
 */
export const useNoteSessionStore = defineStore("note-session", () => {
  const toast = useToastStore();

  const path = ref<string | null>(null);
  const title = computed(() => {
    if (!path.value) return "";
    const name = path.value.split("/").pop() ?? path.value;
    return name.replace(/\.md$/i, "");
  });
  const content = ref("");
  const persistedContent = ref("");
  const baseRevision = ref("");
  const saveState = ref<SaveState>("idle");
  const saveError = shallowRef<ApiError | null>(null);
  const conflict = ref<ConflictState | null>(null);
  const recoveryDraft = shallowRef<RecoveryDraft | null>(null);
  const loading = ref(false);
  const dirty = computed(() => path.value !== null && content.value !== persistedContent.value);

  let saveTimer: number | null = null;
  let recoveryTimer: number | null = null;
  let pollTimer: number | null = null;
  let pollBusy = false;
  let sessionId = 0;

  const queue = new SerialSaveQueue<string>(async (snapshot) => {
    const currentPath = path.value;
    if (!currentPath) return;
    const session = sessionId;
    saveState.value = "saving";
    saveError.value = null;
    try {
      const document = await noteService.write({
        relativePath: currentPath,
        content: snapshot,
        expectedRevision: baseRevision.value,
      });
      if (session !== sessionId) return;
      baseRevision.value = document.revision;
      persistedContent.value = snapshot;
      if (content.value === snapshot) {
        saveState.value = "saved";
        recoveryDraft.value = null;
        await recoveryService.remove(currentPath).catch(() => undefined);
      } else {
        saveState.value = "dirty";
      }
    } catch (error) {
      const apiError = normalizeApiError(error);
      if (session !== sessionId) return;
      saveError.value = apiError;
      if (apiError.code === "EXTERNAL_MODIFICATION_CONFLICT") {
        conflict.value = { reason: "modified", diskRevision: "" };
        saveState.value = "conflict";
        void writeRecoverySnapshot();
      } else {
        saveState.value = "error";
      }
      throw apiError;
    }
  });

  function clearSaveTimer() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function clearRecoveryTimer() {
    if (recoveryTimer !== null) {
      window.clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleRecovery() {
    clearRecoveryTimer();
    recoveryTimer = window.setTimeout(() => {
      recoveryTimer = null;
      void persistRecovery();
    }, RECOVERY_DELAY_MS);
  }

  async function writeRecoverySnapshot() {
    if (!path.value || !dirty.value) return;
    try {
      await recoveryService.put(path.value, content.value, baseRevision.value);
    } catch (error) {
      // 恢复草稿是辅助安全网，失败不阻塞正常保存；但必须留下日志线索。
      console.warn("恢复草稿写入失败", normalizeApiError(error).message);
    }
  }

  async function persistRecovery() {
    if (conflict.value) return;
    await writeRecoverySnapshot();
  }

  function scheduleSave() {
    clearSaveTimer();
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      void flush();
    }, AUTOSAVE_DELAY_MS);
  }

  async function flush(): Promise<boolean> {
    clearSaveTimer();
    if (!path.value) return true;
    if (conflict.value) {
      if (content.value === persistedContent.value) {
        conflict.value = null;
        saveState.value = "saved";
        return true;
      }
      return false;
    }
    if (!dirty.value && !queue.busy && !queue.waiting) return true;
    saveError.value = null;
    try {
      await queue.enqueue(content.value);
      return true;
    } catch {
      return false;
    }
  }

  function updateContent(value: string) {
    if (!path.value || loading.value) return;
    content.value = value;
    if (value === persistedContent.value) {
      saveState.value = "saved";
      clearSaveTimer();
      return;
    }
    saveState.value = "dirty";
    if (conflict.value) return;
    scheduleSave();
    scheduleRecovery();
  }

  function reset() {
    sessionId += 1;
    stopPolling();
    clearSaveTimer();
    clearRecoveryTimer();
    path.value = null;
    content.value = "";
    persistedContent.value = "";
    baseRevision.value = "";
    saveState.value = "idle";
    saveError.value = null;
    conflict.value = null;
    recoveryDraft.value = null;
    loading.value = false;
  }

  function applyDocument(document: NoteDocument) {
    sessionId += 1;
    path.value = document.relativePath;
    content.value = document.content;
    persistedContent.value = document.content;
    baseRevision.value = document.revision;
    saveState.value = "saved";
    saveError.value = null;
    conflict.value = null;
    recoveryDraft.value = null;
  }

  async function open(nextPath: string): Promise<boolean> {
    if (path.value === nextPath && !loading.value) {
      if (conflict.value && dirty.value) return false;
      return true;
    }
    const closed = await close();
    if (!closed) return false;

    const session = sessionId;
    loading.value = true;
    try {
      const document = await noteService.read(nextPath);
      if (session !== sessionId) return false;
      applyDocument(document);
      loading.value = false;
      startPolling();
      void noteService.markOpened(nextPath).catch(() => undefined);

      const draft = await recoveryService.get(nextPath).catch(() => null);
      if (draft && draft.content !== document.content) {
        recoveryDraft.value = draft;
      } else if (draft) {
        void recoveryService.remove(nextPath).catch(() => undefined);
      }
      return true;
    } catch (error) {
      loading.value = false;
      path.value = null;
      saveError.value = normalizeApiError(error);
      return false;
    }
  }

  async function close(): Promise<boolean> {
    if (!path.value) {
      reset();
      return true;
    }
    if (conflict.value && dirty.value) return false;
    const saved = await flush();
    if (!saved) return false;
    reset();
    return true;
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(() => {
      void pollExternal();
    }, EXTERNAL_POLL_MS);
  }

  async function pollExternal() {
    if (!path.value || pollBusy || loading.value || conflict.value) return;
    const currentPath = path.value;
    const session = sessionId;
    pollBusy = true;
    try {
      const stat = await noteService.stat(currentPath);
      if (session !== sessionId || path.value !== currentPath) return;
      if (stat.revision === baseRevision.value) return;
      if (!dirty.value) {
        const document = await noteService.read(currentPath);
        if (session !== sessionId) return;
        applyDocument(document);
        startPolling();
        toast.info("检测到外部修改，已载入磁盘最新内容");
      } else {
        conflict.value = { reason: "modified", diskRevision: stat.revision };
        saveState.value = "conflict";
        clearSaveTimer();
        void writeRecoverySnapshot();
        toast.error("笔记已被其他程序修改，自动保存已暂停");
      }
    } catch (error) {
      const apiError = normalizeApiError(error);
      if (session === sessionId && apiError.code === "NOTE_NOT_FOUND") {
        conflict.value = { reason: "deleted", diskRevision: "" };
        saveError.value = apiError;
        saveState.value = "conflict";
        clearSaveTimer();
      }
    } finally {
      pollBusy = false;
    }
  }

  /** 放弃本地缓冲区，载入磁盘版本；本地未保存内容先写入恢复草稿。 */
  async function useDiskVersion(): Promise<boolean> {
    const currentPath = path.value;
    if (!currentPath) return false;
    const localDirty = dirty.value;
    if (localDirty) {
      await recoveryService
        .put(currentPath, content.value, baseRevision.value)
        .catch(() => undefined);
    }
    try {
      const document = await noteService.read(currentPath);
      applyDocument(document);
      startPolling();
      if (localDirty) toast.info("本地未保存内容已保留为恢复草稿");
      return true;
    } catch (error) {
      saveError.value = normalizeApiError(error);
      toast.error("无法载入磁盘版本，请检查文件是否仍存在");
      return false;
    }
  }

  /** 把本地缓冲区另存为新笔记，随后原笔记载入磁盘版本。 */
  async function saveAsCopy(): Promise<string | null> {
    const currentPath = path.value;
    if (!currentPath) return null;
    const parts = currentPath.split("/");
    const fileName = parts.pop() ?? currentPath;
    const parent = parts.length > 0 ? parts.join("/") : null;
    const stem = fileName.replace(/\.md$/i, "");
    try {
      const copy = await noteService.create({
        parentRelativePath: parent,
        title: `${stem}（冲突副本）`,
        content: content.value,
      });
      toast.success(`已另存为副本：${copy.relativePath}`);
      try {
        const document = await noteService.read(currentPath);
        applyDocument(document);
        startPolling();
      } catch {
        reset();
      }
      return copy.relativePath;
    } catch (error) {
      saveError.value = normalizeApiError(error);
      toast.error("另存副本失败，本地缓冲区仍保留");
      return null;
    }
  }

  async function restoreRecoveryDraft(): Promise<boolean> {
    const draft = recoveryDraft.value;
    if (!draft) return false;
    content.value = draft.content;
    recoveryDraft.value = null;
    saveState.value = "dirty";
    return flush();
  }

  async function discardRecoveryDraft() {
    if (path.value) {
      await recoveryService.remove(path.value).catch(() => undefined);
    }
    recoveryDraft.value = null;
  }

  return {
    path,
    title,
    content,
    persistedContent,
    baseRevision,
    saveState,
    saveError,
    conflict,
    recoveryDraft,
    loading,
    dirty,
    updateContent,
    flush,
    open,
    close,
    reset,
    pollExternal,
    useDiskVersion,
    saveAsCopy,
    restoreRecoveryDraft,
    discardRecoveryDraft,
  };
});

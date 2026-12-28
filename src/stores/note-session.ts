import {
  applyOrganization,
  mappedPath,
  type OrganizationScope,
  type OrganizePlan,
  type OrganizeSnapshot,
} from "@/features/notes/organization";
import { tabViewFromDisk, type ResumeTab } from "@/features/notes/workspace-resume";
import { defineStore } from "pinia";
import { computed, reactive, ref, shallowRef } from "vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import {
  rebaseMovedNoteLinks,
  rebaseNoteLinks,
} from "@/features/editor/markdown/rebase-note-links";
import {
  createNoteNavigationHistory,
  type NoteNavigationLocation,
} from "@/features/editor/note-navigation";
import { createReadingPoints } from "@/features/editor/reading-points";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { ApiError, normalizeApiError } from "@/services/ipc";
import { SerialSaveQueue } from "@/services/save-queue";
import { workspaceService } from "@/services/workspace.service";
import { windowQuitGeneration } from "@/services/window-quit";
import { useToastStore } from "./toast";
import { useWorkspaceStore } from "./workspace";
import type { EditorPositionSnapshot, EditorRenderMode } from "@/features/editor/editor-adapter";
import type { EditorWritingView } from "@/features/editor/writing-view";
import type { WritingStatistics } from "@/features/editor/writing-statistics";
import type { NoteDocument, RecoveryDraft } from "@/types/api";

const AUTOSAVE_DELAY_MS = 600;
const RECOVERY_DELAY_MS = 1000;
const EXTERNAL_POLL_MS = 3000;
const CLOSED_TAB_LIMIT = 20;

function editorKey(workspaceId: string | null, root: string | null, path: string | null) {
  return JSON.stringify([workspaceId, root, path]);
}

function editorText(markdown: string) {
  return markdown.replace(/\r\n?/g, "\n");
}

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict";

export interface ConflictState {
  reason: "modified" | "deleted";
  diskRevision: string;
}

/** 已打开文档的界面条目；同一批次打开的文档都可从这里切回。 */
export interface OpenSessionInfo {
  tabPinned?: boolean;
  deferred?: ResumeTab;
  key: string;
  path: string;
  workspaceId: string | null;
  title: string;
  dirty: boolean;
  active: boolean;
}

export interface TabEditorView {
  reading?: boolean;
  mode: EditorRenderMode;
  writingView: EditorWritingView;
  position: EditorPositionSnapshot | null;
}

interface TabViewIdentity {
  documentKey: string;
  notePath: string;
  workspaceId: string | null;
}

interface ClosedTab {
  key: string;
  path: string;
  workspaceId: string;
  root: string;
  revision: string;
  viaWiki: boolean;
  view: TabEditorView;
}

interface ReopenRead {
  root: string;
  document: NoteDocument;
  view: TabEditorView;
}

interface OpenOptions {
  viaWiki?: true;
  activateWorkspace?: boolean;
}

export interface ExitFailure {
  path: string;
  workspaceId: string | null;
  message: string;
}

export interface ExitPreparation {
  ok: boolean;
  saved: number;
  drafts: number;
  failures: ExitFailure[];
}

export interface DuplicateNoteSource {
  session: number;
  path: string;
  workspaceId: string;
  workspaceRoot: string;
}

export interface MoveNoteSource {
  relativePath: string;
  workspaceId: string;
  workspaceRoot: string;
}

interface BufferedSession {
  writer: string;
  path: string;
  workspaceId: string | null;
  workspaceRoot: string | null;
  viaWiki: boolean;
  content: string;
  persistedContent: string;
  baseRevision: string;
  saveState: SaveState;
  saveError: ApiError | null;
  conflict: ConflictState | null;
  recoveryDraft: RecoveryDraft | null;
}

/**
 * 当前编辑会话。所有正文保存在 Markdown 文件；本 Store 只持有内存缓冲区与保存状态。
 * 保存链路：600ms 防抖 -> 串行队列 -> Rust 文件写锁 + revision 校验 + 原子写入。
 *
 * 单编辑器视图下同时保留多个文档会话：切换文档时把当前缓冲区放入内存快照，
 * 重新切回时恢复正文、revision 与未保存状态，不重新读取磁盘覆盖未落盘文本。
 */
export const useNoteSessionStore = defineStore("note-session", () => {
  const toast = useToastStore();

  const path = ref<string | null>(null);
  /** 会话打开时所属的工作区。切换工作区后仍写回原工作区，避免异步保存串写。 */
  const workspaceId = ref<string | null>(null);
  /** 会话打开时所属工作区的根目录。用于拒绝重定位后的迟到写入。 */
  const workspaceRoot = ref<string | null>(null);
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
  /** 退出协调等待期间锁定编辑，避免新输入落在已检查过的标签之外。 */
  const preparingExit = ref(false);
  const exitLocked = computed(() => preparingExit.value || windowQuitGeneration.value !== null);
  const dirty = computed(() => path.value !== null && content.value !== persistedContent.value);
  /** 单编辑器视图中的已打开文档列表，供界面切回任一文档会话。 */
  const openSessions = ref<OpenSessionInfo[]>([]);
  const navigationHistory = shallowRef(createNoteNavigationHistory());
  const readingPoints = createReadingPoints<NoteNavigationLocation>();
  const writingStatisticsMetric = ref<keyof WritingStatistics | "readingTime">("words");
  const outlineDisplayMode = ref<"tree" | "flat">("tree");
  const outlineCollapsedByDocument = reactive(new Map<string, Set<string>>());
  const closedTabs = shallowRef<ClosedTab[]>([]);
  const canReopenTab = computed(() => closedTabs.value.length > 0);
  const editorDocumentKey = computed(() =>
    editorKey(workspaceId.value, workspaceRoot.value, path.value),
  );
  const organizingKeys = shallowRef<Set<string> | null>(null);
  const movingPaths = shallowRef<{ source: string; target: string } | null>(null);
  const moveLocked = computed(() =>
    Boolean(path.value && pathIsMoving(sessionKey(workspaceId.value, path.value))),
  );
  const recoveryWrites = new Set<Promise<void>>();

  const buffered = new Map<string, BufferedSession>();
  const tabViews = new Map<string, { documentKey: string; source: string; view: TabEditorView }>();

  let saveTimer: number | null = null;
  let recoveryTimer: number | null = null;
  let pollTimer: number | null = null;
  let pollBusy = false;
  let sessionId = 0;
  let writer: string = crypto.randomUUID();
  let openedViaWiki = false;
  let closingBufferedKey: string | null = null;

  function sessionKey(targetWorkspace: string | null, targetPath: string): string {
    return `${targetWorkspace ?? "-"}::${targetPath.toLowerCase()}`;
  }

  function pathIsMoving(key: string): boolean {
    return (
      organizingKeys.value?.has(key) === true ||
      key === movingPaths.value?.source ||
      key === movingPaths.value?.target
    );
  }

  function titleOf(targetPath: string): string {
    const name = targetPath.split("/").pop() ?? targetPath;
    return name.replace(/\.md$/i, "");
  }

  /** 归一化工作区根目录，避免大小写与结尾分隔符造成误判。 */
  function normalizeRoot(value: string | null): string | null {
    if (!value) return null;
    return value.replace(/[\\/]+$/, "").toLowerCase();
  }

  function rootsEqual(left: string | null, right: string | null): boolean {
    return normalizeRoot(left) === normalizeRoot(right);
  }

  /** 当前工作区或注册表中该工作区的根目录。 */
  function workspaceRootOf(id: string | null): string | null {
    if (!id) return null;
    const workspace = useWorkspaceStore();
    if (workspace.currentWorkspaceId === id) return workspace.root;
    return workspace.workspaces.find((item) => item.id === id)?.root ?? null;
  }

  function snapshot(): BufferedSession | null {
    if (!path.value) return null;
    return {
      path: path.value,
      workspaceId: workspaceId.value,
      workspaceRoot: workspaceRoot.value,
      viaWiki: openedViaWiki,
      writer,
      content: content.value,
      persistedContent: persistedContent.value,
      baseRevision: baseRevision.value,
      saveState: saveState.value,
      saveError: saveError.value,
      conflict: conflict.value,
      recoveryDraft: recoveryDraft.value,
    };
  }

  function bufferedMarkdownFor(targetPath: string, targetWorkspace: string, targetRoot: string) {
    const key = sessionKey(targetWorkspace, targetPath);
    if (
      path.value &&
      sessionKey(workspaceId.value, path.value) === key &&
      rootsEqual(workspaceRoot.value, targetRoot)
    ) {
      return content.value;
    }
    const saved = buffered.get(key);
    return saved && rootsEqual(saved.workspaceRoot, targetRoot) ? saved.content : null;
  }

  // Activation history is separate from the visible (and draggable) tab order.
  let recentTabs: string[] = [];
  function recentTabKey() {
    return recentTabs[0] ?? null;
  }

  function upsertTab(info: OpenSessionInfo) {
    if (info.active && recentTabs[0] !== info.key) {
      recentTabs = [info.key, ...recentTabs.filter((key) => key !== info.key)];
    }
    if (closedTabs.value.some(({ key }) => key === info.key)) forgetClosedTab(info.key);
    const index = openSessions.value.findIndex((item) => item.key === info.key);
    const next = openSessions.value.map((item) => ({ ...item, active: false }));
    if (index >= 0) next[index] = next[index]?.tabPinned ? { ...info, tabPinned: true } : info;
    else next.push(info);
    openSessions.value = next;
  }

  // Startup restores only tab metadata. Each tab is read by the normal open path
  // when first activated (including revision, path and recovery draft checks).
  function seedSessionTabs(id: string, tabs: ResumeTab[]) {
    const workspace = useWorkspaceStore();
    if (
      !id ||
      workspace.currentWorkspaceId !== id ||
      path.value ||
      exitLocked.value ||
      loading.value ||
      openSessions.value.length
    )
      return false;
    openSessions.value = tabs.map((t) => ({
      key: sessionKey(id, t.path),
      path: t.path,
      title: titleOf(t.path),
      workspaceId: id,
      tabPinned: t.pinned,
      dirty: false,
      active: false,
      deferred: t,
    }));
    return true;
  }

  // Opening a named view is additive: never close or replace a live buffer.
  function addViewTabs(id: string, paths: readonly string[]) {
    const workspace = useWorkspaceStore();
    if (
      !id ||
      id !== workspace.currentWorkspaceId ||
      loading.value ||
      exitLocked.value ||
      moveLocked.value
    )
      return;
    const known = new Set(workspace.notes.map((n) => n.relativePath));
    const existing = new Set(openSessions.value.map((t) => t.key));
    const extra: OpenSessionInfo[] = [];
    for (const file of paths.slice(0, 48)) {
      const key = sessionKey(id, file);
      if (!known.has(file) || existing.has(key) || pathIsMoving(key)) continue;
      existing.add(key);
      extra.push({
        key,
        path: file,
        title: titleOf(file),
        workspaceId: id,
        active: false,
        dirty: false,
        deferred: { path: file, head: 0, top: 0, mode: "inline", active: false, pinned: false },
      });
    }
    if (extra.length) openSessions.value = [...openSessions.value, ...extra];
  }

  function savedTabEntries(id: string): ResumeTab[] {
    return openSessions.value
      .filter((t) => t.workspaceId === id)
      .map((t) => {
        const view = tabViews.get(t.key)?.view;
        return {
          path: t.path,
          active: t.active,
          pinned: !!t.tabPinned,
          head: view?.position?.selection.main.head ?? t.deferred?.head ?? 0,
          top: view?.position?.top ?? t.deferred?.top ?? 0,
          mode: view?.reading ? "reading" : (view?.mode ?? t.deferred?.mode ?? "inline"),
        };
      });
  }

  function pinTab(key: string) {
    if (exitLocked.value || loading.value || moveLocked.value || closingBufferedKey) return;
    const existing = openSessions.value.find((t) => t.key === key);
    if (!existing) return;
    const updated = { ...existing, tabPinned: !existing.tabPinned };
    const others = openSessions.value.filter((t) => t.key !== key);
    const index = others.filter((t) => t.tabPinned).length;
    others.splice(index, 0, updated);
    openSessions.value = others;
  }

  function reorderTab(sourceKey: string, targetKey: string) {
    if (
      sourceKey === targetKey ||
      exitLocked.value ||
      loading.value ||
      moveLocked.value ||
      closingBufferedKey
    )
      return;
    const next = [...openSessions.value];
    const from = next.findIndex((t) => t.key === sourceKey);
    const to = next.findIndex((t) => t.key === targetKey);
    if (from < 0 || to < 0 || !!next[from]?.tabPinned !== !!next[to]?.tabPinned) return;
    next.splice(to, 0, next.splice(from, 1)[0]!);
    openSessions.value = next;
  }

  function removeTab(key: string) {
    recentTabs = recentTabs.filter((item) => item !== key);
    openSessions.value = openSessions.value.filter((item) => item.key !== key);
    tabViews.delete(key);
  }

  function rememberTabView(identity: TabViewIdentity, source: string, view: TabEditorView) {
    const key = sessionKey(identity.workspaceId, identity.notePath);
    if (!openSessions.value.some((tab) => tab.key === key)) return;
    let current = content.value;
    if (identity.documentKey !== editorDocumentKey.value) {
      const saved = buffered.get(key);
      if (
        !saved ||
        identity.documentKey !== editorKey(saved.workspaceId, saved.workspaceRoot, saved.path)
      ) {
        return;
      }
      current = saved.content;
    }
    tabViews.set(key, {
      documentKey: identity.documentKey,
      source: current,
      view: source === current ? view : { ...view, position: null },
    });
  }

  function readTabView(): TabEditorView | null {
    if (!path.value) return null;
    const saved = tabViews.get(sessionKey(workspaceId.value, path.value));
    if (saved?.documentKey !== editorDocumentKey.value) return null;
    // Undo stores the original separators as well as the logical text.
    return {
      ...saved.view,
      position: saved.source === content.value ? saved.view.position : null,
    };
  }

  function invalidateTabPosition(markdown: string) {
    if (!path.value) return;
    const saved = tabViews.get(sessionKey(workspaceId.value, path.value));
    if (saved?.documentKey === editorDocumentKey.value && saved.source !== markdown) {
      saved.view = { ...saved.view, position: null };
    }
  }

  function forgetClosedTab(key: string) {
    closedTabs.value = closedTabs.value.filter((entry) => entry.key !== key);
  }

  function rememberClosedTab(key: string, note: BufferedSession, view: TabEditorView) {
    if (!note.workspaceId || !note.workspaceRoot) return;
    forgetClosedTab(key);
    closedTabs.value = [
      {
        key,
        path: note.path,
        workspaceId: note.workspaceId,
        root: note.workspaceRoot,
        revision: note.baseRevision,
        viaWiki: note.viaWiki,
        view,
      },
      ...closedTabs.value.slice(0, CLOSED_TAB_LIMIT - 1),
    ];
  }

  function writeBufferedNote(note: BufferedSession) {
    return noteService.write(
      {
        relativePath: note.path,
        content: note.content,
        expectedRevision: note.baseRevision,
        expectedWorkspaceRoot: note.workspaceRoot,
      },
      note.workspaceId,
    );
  }

  function refreshActiveTab() {
    if (!path.value) return;
    const key = sessionKey(workspaceId.value, path.value);
    upsertTab({
      key,
      path: path.value,
      workspaceId: workspaceId.value,
      title: titleOf(path.value),
      dirty: dirty.value,
      active: true,
    });
  }

  /** 把当前缓冲区放入快照，供稍后从界面切回时恢复。 */
  function stashActive() {
    const snap = snapshot();
    if (!snap) return;
    const key = sessionKey(snap.workspaceId, snap.path);
    buffered.set(key, snap);
    upsertTab({
      key,
      path: snap.path,
      workspaceId: snap.workspaceId,
      title: titleOf(snap.path),
      dirty: snap.content !== snap.persistedContent,
      active: true,
    });
  }

  function clearActive() {
    sessionId += 1;
    stopPolling();
    clearSaveTimer();
    clearRecoveryTimer();
    path.value = null;
    workspaceId.value = null;
    workspaceRoot.value = null;
    openedViaWiki = false;
    content.value = "";
    persistedContent.value = "";
    baseRevision.value = "";
    saveState.value = "idle";
    saveError.value = null;
    conflict.value = null;
    recoveryDraft.value = null;
    loading.value = false;
  }

  /** 一次保存的完整归属：路径、工作区、根目录、会话与写入时的 revision。 */
  interface SaveTarget {
    path: string;
    workspaceId: string | null;
    root: string | null;
    content: string;
    revision: string;
    session: number;
  }

  const queue = new SerialSaveQueue<SaveTarget>(async (target) => {
    // 写入始终落到捕获的归属（路径 + 工作区），绝不写到别处；
    // 界面状态只在会话仍然归属同一文件时才更新。
    const isSameSession = () =>
      target.session === sessionId &&
      path.value === target.path &&
      workspaceId.value === target.workspaceId;
    const isCurrent = () => isSameSession() && rootsEqual(workspaceRoot.value, target.root);
    // 工作区被重定位后，同一 UUID 指向新的根目录：旧会话的迟到写入必须停止，
    // 否则会把旧内容写进新目录。内容保留在缓冲区，等待用户显式处理。
    if (target.workspaceId && target.root) {
      const liveRoot = workspaceRootOf(target.workspaceId);
      if (liveRoot && !rootsEqual(liveRoot, target.root)) {
        const apiError = new ApiError({
          code: "WORKSPACE_INVALID",
          message: "工作区目录已变更，本次保存已暂停，内容仍保留在编辑器中",
          retryable: true,
        });
        if (isSameSession()) {
          saveError.value = apiError;
          saveState.value = "error";
        }
        throw apiError;
      }
    }
    if (isCurrent()) {
      saveState.value = "saving";
      saveError.value = null;
    }
    try {
      const document = await noteService.write(
        {
          relativePath: target.path,
          content: target.content,
          // 期望版本取“写入时刻”的会话基准：队列里的旧快照不应带着过期的版本号去写，
          // 否则同一会话的连续保存会被误判成外部修改冲突。
          // 会话已经切换时只能用快照里捕获的版本号。
          expectedRevision: isCurrent() ? baseRevision.value : target.revision,
          // 目标工作区根目录同样在入队时固定：重定位后 Rust 入口会拒绝旧根写入。
          expectedWorkspaceRoot: target.root,
        },
        target.workspaceId,
      );
      const bufferedTarget = buffered.get(sessionKey(target.workspaceId, target.path));
      if (!isCurrent()) {
        // 文档在保存期间被切走：更新快照里的版本与持久内容，切回时不会误判冲突。
        if (bufferedTarget && bufferedTarget.content === target.content) {
          bufferedTarget.baseRevision = document.revision;
          bufferedTarget.persistedContent = target.content;
          if (bufferedTarget.content === target.content) {
            bufferedTarget.saveState = "saved";
            if (bufferedTarget.recoveryDraft?.content === target.content)
              bufferedTarget.recoveryDraft = null;
          }
        }
        return;
      }
      baseRevision.value = document.revision;
      persistedContent.value = target.content;
      if (content.value === target.content) {
        saveState.value = "saved";
        if (recoveryDraft.value?.content === target.content) recoveryDraft.value = null;
        refreshActiveTab();
      } else {
        // 保存期间又有新输入：保持 dirty 并继续排队，避免丢失。
        saveState.value = "dirty";
        refreshActiveTab();
        scheduleSave();
      }
    } catch (error) {
      const apiError = normalizeApiError(error);
      if (!isSameSession()) return;
      saveError.value = apiError;
      if (apiError.code === "EXTERNAL_MODIFICATION_CONFLICT") {
        conflict.value = { reason: "modified", diskRevision: "" };
        saveState.value = "conflict";
        void writeRecoverySnapshot();
      } else {
        saveState.value = "error";
      }
      refreshActiveTab();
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
    if (!path.value || !dirty.value || moveLocked.value) return;
    const pending = recoveryService.put(
      path.value,
      content.value,
      baseRevision.value,
      workspaceId.value,
      writer,
    );
    recoveryWrites.add(pending);
    try {
      await pending;
    } catch (error) {
      // 恢复草稿是辅助安全网，失败不阻塞正常保存；但必须留下日志线索。
      console.warn("恢复草稿写入失败", normalizeApiError(error).message);
    } finally {
      recoveryWrites.delete(pending);
    }
  }

  async function persistRecovery() {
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
    if (moveLocked.value) return !dirty.value;
    // A clean tab may close, but that is not a successful disk write.
    if (conflict.value) return !dirty.value;
    if (!dirty.value && !queue.busy && !queue.waiting) return true;
    saveError.value = null;
    try {
      // 一次刷盘对应一次快照；归属（路径 + 工作区 + revision）在入队时固定。
      const target: SaveTarget = {
        path: path.value,
        workspaceId: workspaceId.value,
        root: workspaceRoot.value,
        content: content.value,
        revision: baseRevision.value,
        session: sessionId,
      };
      await queue.enqueue(target);
      return true;
    } catch {
      return false;
    }
  }

  /// 供切换工作区等场景使用：保存期间的新输入也必须一并落盘。
  async function flushUntilClean(maxRounds = 3): Promise<boolean> {
    for (let round = 0; round < maxRounds; round += 1) {
      const saved = await flush();
      if (!saved) return false;
      if (!dirty.value) return true;
    }
    return !dirty.value;
  }

  /**
   * 退出协调：覆盖当前文档和所有已打开标签。
   * 每个脏标签要么写入磁盘，要么保留为恢复草稿；任一标签两者都失败时阻止退出。
   */
  async function prepareExit(): Promise<ExitPreparation> {
    if (
      preparingExit.value ||
      loading.value ||
      movingPaths.value ||
      organizingKeys.value ||
      closingBufferedKey
    ) {
      return {
        ok: false,
        saved: 0,
        drafts: 0,
        failures: [
          {
            path: path.value ?? "",
            workspaceId: workspaceId.value,
            message: "文档正在处理，请稍后重试",
          },
        ],
      };
    }
    // 本地关闭只锁到保存结束。全局退出还持有主进程这一代的窗口锁。
    preparingExit.value = true;
    try {
      return await prepareExitInternal();
    } finally {
      preparingExit.value = false;
    }
  }

  async function prepareExitInternal(): Promise<ExitPreparation> {
    clearSaveTimer();
    clearRecoveryTimer();
    const result: ExitPreparation = { ok: true, saved: 0, drafts: 0, failures: [] };
    let activeFailed = false;
    // 当前文档先走正常队列；失败后仍会作为缓冲区统一处理。
    if (path.value) {
      const activeDirtyBefore = dirty.value;
      const activeSaved = await flushUntilClean(3);
      if (!activeSaved) activeFailed = true;
      if (activeDirtyBefore && !dirty.value) result.saved += 1;
      stashActive();
    }
    const activeKey = path.value ? sessionKey(workspaceId.value, path.value) : null;

    for (const [key, snap] of Array.from(buffered.entries())) {
      if (snap.content === snap.persistedContent) continue;
      const liveRoot = workspaceRootOf(snap.workspaceId);
      const rootMoved =
        snap.workspaceRoot !== null &&
        liveRoot !== null &&
        !rootsEqual(snap.workspaceRoot, liveRoot);
      let saveErrorForTab: ApiError | null;
      if (!rootMoved) {
        try {
          const document = await writeBufferedNote(snap);
          snap.baseRevision = document.revision;
          snap.persistedContent = snap.content;
          snap.saveState = "saved";
          snap.saveError = null;
          if (snap.recoveryDraft?.content === snap.content) snap.recoveryDraft = null;
          result.saved += 1;
          if (key === activeKey) {
            baseRevision.value = document.revision;
            persistedContent.value = snap.content;
            saveState.value = "saved";
            saveError.value = null;
            recoveryDraft.value = snap.recoveryDraft;
          }
          continue;
        } catch (error) {
          saveErrorForTab = normalizeApiError(error);
        }
      } else {
        saveErrorForTab = new ApiError({
          code: "WORKSPACE_INVALID",
          message: "工作区目录已变更，未保存内容已保留为恢复草稿",
          retryable: true,
        });
      }

      // 保存失败或根已变化：必须留下可恢复草稿，否则不能宣告退出成功。
      try {
        await recoveryService.put(
          snap.path,
          snap.content,
          snap.baseRevision,
          snap.workspaceId,
          snap.writer,
        );
        snap.saveState = "error";
        snap.saveError = saveErrorForTab;
        result.drafts += 1;
        if (key === activeKey) {
          // 当前文档保存失败时保留窗口，用户仍可处理；后台标签有草稿即可退出。
          activeFailed = true;
          saveError.value = saveErrorForTab;
          saveState.value = "error";
        }
      } catch (draftError) {
        const draftApiError = normalizeApiError(draftError);
        const message = saveErrorForTab?.message ?? draftApiError.message;
        result.ok = false;
        if (key === activeKey) activeFailed = true;
        result.failures.push({
          path: snap.path,
          workspaceId: snap.workspaceId,
          message,
        });
        snap.saveState = "error";
        snap.saveError = saveErrorForTab ?? draftApiError;
        if (key === activeKey) {
          saveError.value = snap.saveError;
          saveState.value = "error";
        }
      }
    }

    if (activeFailed) result.ok = false;

    openSessions.value = openSessions.value.map((tab) => {
      const snap = buffered.get(tab.key);
      return {
        ...tab,
        dirty: snap ? snap.content !== snap.persistedContent : tab.dirty,
      };
    });
    return result;
  }

  function updateContent(value: string) {
    if (!path.value || loading.value || exitLocked.value || moveLocked.value) return;
    content.value = value;
    if (value === persistedContent.value) {
      saveState.value = conflict.value ? "conflict" : "saved";
      clearSaveTimer();
      refreshActiveTab();
      return;
    }
    saveState.value = "dirty";
    refreshActiveTab();
    scheduleRecovery();
    if (conflict.value) {
      saveState.value = "conflict";
      return;
    }
    scheduleSave();
  }

  /** 清空当前编辑器视图，但保留其他文档的内存快照。 */
  function reset() {
    stashActive();
    clearActive();
    openSessions.value = openSessions.value.map((item) => ({ ...item, active: false }));
  }

  function applyDocument(document: NoteDocument) {
    sessionId += 1;
    writer = crypto.randomUUID();
    path.value = document.relativePath;
    invalidateTabPosition(document.content);
    content.value = document.content;
    persistedContent.value = document.content;
    baseRevision.value = document.revision;
    saveState.value = "saved";
    saveError.value = null;
    conflict.value = null;
    recoveryDraft.value = null;
    refreshActiveTab();
  }

  function open(nextPath: string, overrideWorkspaceId?: string | null, options?: OpenOptions) {
    return openDocument(nextPath, overrideWorkspaceId, options);
  }

  async function openDocument(
    nextPath: string,
    overrideWorkspaceId?: string | null,
    options?: OpenOptions,
    reopenRead?: ReopenRead,
  ): Promise<boolean> {
    if (exitLocked.value) return false;
    const workspace = useWorkspaceStore();
    const targetWorkspace = overrideWorkspaceId ?? workspace.currentWorkspaceId;
    let targetRoot = workspaceRootOf(targetWorkspace);
    if (targetWorkspace && !targetRoot) {
      // 快速记录窗口可能只持有目标工作区 ID：补一次注册表读取以获得根目录，
      // 用于识别重定位后同一 UUID 指向新目录的迟到写入。
      try {
        const list = await workspaceService.list();
        targetRoot = list.find((item) => item.id === targetWorkspace)?.root ?? null;
      } catch {
        targetRoot = null;
      }
    }
    if (exitLocked.value) return false;
    if (reopenRead && !rootsEqual(reopenRead.root, targetRoot)) return false;
    const key = sessionKey(targetWorkspace, nextPath);
    if (pathIsMoving(key) || closingBufferedKey === key) return false;
    const sameTarget = path.value && sessionKey(workspaceId.value, path.value) === key;
    const verifySource =
      Boolean(options?.viaWiki) || (sameTarget && openedViaWiki) || buffered.get(key)?.viaWiki;
    const deferred = openSessions.value.find((t) => t.key === key)?.deferred;
    let verifiedDocument = reopenRead?.document;
    if (verifySource && !verifiedDocument) {
      const session = sessionId;
      // 即使标签已经打开，也核验磁盘文件身份，验证失败时保持当前缓冲区。
      try {
        verifiedDocument = await noteService.read(nextPath, targetWorkspace, { viaWiki: true });
      } catch (error) {
        if (session === sessionId) saveError.value = normalizeApiError(error);
        return false;
      }
      if (session !== sessionId || exitLocked.value) return false;
    }
    if (
      options?.activateWorkspace &&
      targetWorkspace &&
      workspace.currentWorkspaceId !== targetWorkspace
    ) {
      if (!(await workspace.switchWorkspace(targetWorkspace))) {
        saveError.value = workspace.error;
        return false;
      }
      if (
        workspace.currentWorkspaceId !== targetWorkspace ||
        !rootsEqual(targetRoot, workspaceRootOf(targetWorkspace)) ||
        exitLocked.value
      ) {
        saveError.value = new ApiError({
          code: "UNSAVED_CHANGES",
          message: "来源工作区目录已变化，请重新打开来源",
          retryable: true,
        });
        return false;
      }
    }
    // 会话归属由工作区 + 路径共同决定：同路径但不同工作区不是同一个会话。
    // 工作区被重定位后根目录变化，也必须重新读取。
    if (pathIsMoving(key) || closingBufferedKey === key) return false;
    if (
      path.value === nextPath &&
      workspaceId.value === targetWorkspace &&
      rootsEqual(workspaceRoot.value, targetRoot) &&
      !loading.value
    ) {
      if (verifiedDocument) {
        openedViaWiki = true;
        if (!dirty.value && verifiedDocument.revision !== baseRevision.value) {
          applyDocument(verifiedDocument);
          startPolling();
        }
      }
      refreshActiveTab();
      if (conflict.value && dirty.value) return false;
      return true;
    }

    // 切走当前文档：不强制保存，先把未落盘文本放入内存快照，保证之后能切回。
    stashActive();
    clearActive();

    const restored = buffered.get(key);
    if (restored) {
      const liveRoot = workspaceRootOf(targetWorkspace);
      const staleRoot =
        restored.workspaceRoot !== null &&
        liveRoot !== null &&
        !rootsEqual(restored.workspaceRoot, liveRoot);
      if (!staleRoot) {
        path.value = restored.path;
        workspaceId.value = restored.workspaceId;
        workspaceRoot.value = restored.workspaceRoot;
        openedViaWiki = Boolean(verifySource);
        content.value = restored.content;
        persistedContent.value = restored.persistedContent;
        baseRevision.value = restored.baseRevision;
        saveState.value = restored.saveState;
        saveError.value = restored.saveError;
        conflict.value = restored.conflict;
        recoveryDraft.value = restored.recoveryDraft;
        writer = restored.writer;
        loading.value = false;
        if (verifiedDocument && !dirty.value && verifiedDocument.revision !== baseRevision.value) {
          applyDocument(verifiedDocument);
        }
        startPolling();
        upsertTab({
          key,
          path: restored.path,
          workspaceId: restored.workspaceId,
          title: titleOf(restored.path),
          dirty: restored.content !== restored.persistedContent,
          active: true,
        });
        workspace.recordOpened(nextPath, targetWorkspace, targetRoot);
        void noteService.markOpened(nextPath, targetWorkspace).catch(() => undefined);
        // 只有根目录仍一致时才恢复自动保存；重定位后的旧会话保持只读缓冲与错误提示。
        if (
          dirty.value &&
          !conflict.value &&
          rootsEqual(workspaceRootOf(targetWorkspace), restored.workspaceRoot)
        ) {
          scheduleSave();
        }
        return true;
      }
      // 工作区已重定位：旧根的干净缓存可以失效，脏缓冲区必须先保留为恢复草稿，
      // 否则直接读取新根会静默丢失未落盘文本。
      if (restored.content !== restored.persistedContent) {
        try {
          await recoveryService.put(
            restored.path,
            restored.content,
            restored.baseRevision,
            restored.workspaceId,
            restored.writer,
          );
          toast.info("旧工作区目录的未保存内容已保留为恢复草稿");
        } catch (error) {
          saveError.value = normalizeApiError(error);
          toast.error("旧工作区缓冲区的恢复草稿写入失败，已保留原缓冲区");
          return false;
        }
      }
      buffered.delete(key);
      removeTab(key);
    }

    const session = sessionId;
    loading.value = true;
    try {
      const document = verifiedDocument ?? (await noteService.read(nextPath, targetWorkspace));
      if (session !== sessionId) return false;
      workspaceId.value = targetWorkspace;
      workspaceRoot.value = targetRoot;
      openedViaWiki = Boolean(verifySource);
      applyDocument(document);
      if (reopenRead || deferred) {
        rememberTabView(
          {
            documentKey: editorDocumentKey.value,
            notePath: document.relativePath,
            workspaceId: targetWorkspace,
          },
          document.content,
          reopenRead?.view ?? tabViewFromDisk(deferred!, document.content),
        );
      }
      // applyDocument 会开启新会话，这里记录开启后的会话标识。
      const activeSession = sessionId;
      loading.value = false;
      startPolling();
      workspace.recordOpened(nextPath, targetWorkspace, targetRoot);
      void noteService.markOpened(nextPath, targetWorkspace).catch(() => undefined);

      // 恢复草稿是迟到响应：必须确认会话归属未变才可采用。
      const draft = await recoveryService.get(nextPath, targetWorkspace).catch(() => {
        toast.error("未能核对恢复草稿，请在恢复中心重试");
        return null;
      });
      if (
        activeSession !== sessionId ||
        path.value !== nextPath ||
        workspaceId.value !== targetWorkspace
      ) {
        return true;
      }
      if (draft && draft.content !== document.content) {
        recoveryDraft.value = draft;
        refreshActiveTab();
      } else if (draft) {
        void recoveryService
          .remove(draft, targetWorkspace)
          .catch(() => toast.error("重复草稿清理失败，已保留在恢复中心"));
      }
      return true;
    } catch (error) {
      if (session !== sessionId) return false;
      loading.value = false;
      path.value = null;
      workspaceRoot.value = null;
      saveError.value = normalizeApiError(error);
      return false;
    }
  }

  async function close(view?: TabEditorView): Promise<boolean> {
    if (exitLocked.value || loading.value || moveLocked.value) return false;
    if (!path.value) {
      clearActive();
      return true;
    }
    if (conflict.value && dirty.value) return false;
    const closingSession = sessionId;
    const saved = await flushUntilClean();
    if (
      !saved ||
      sessionId !== closingSession ||
      dirty.value ||
      exitLocked.value ||
      moveLocked.value
    )
      return false;
    const key = sessionKey(workspaceId.value, path.value);
    const note = snapshot();
    if (view && note) rememberClosedTab(key, note, view);
    buffered.delete(key);
    removeTab(key);
    clearActive();
    return true;
  }

  /** Close a background tab without changing the active editor or workspace. */
  async function closeInactiveTab(
    targetPath: string,
    targetWorkspace: string | null,
    fallbackView: TabEditorView,
  ): Promise<string | null> {
    const key = sessionKey(targetWorkspace, targetPath);
    const note = buffered.get(key);
    const busy = "文档正在处理，请稍后重试";
    const canClose = () =>
      !exitLocked.value &&
      !pathIsMoving(key) &&
      buffered.get(key) === note &&
      openSessions.value.some((tab) => tab.key === key && !tab.active);
    if (closingBufferedKey || loading.value || !canClose()) return busy;
    if (!note) {
      const deferred = openSessions.value.find((t) => t.key === key)?.deferred;
      if (!deferred || !targetWorkspace) return busy;
      const root = workspaceRootOf(targetWorkspace);
      if (root)
        closedTabs.value = [
          {
            key,
            path: targetPath,
            workspaceId: targetWorkspace,
            root,
            viaWiki: false,
            revision: "",
            view: tabViewFromDisk(deferred, ""),
          },
          ...closedTabs.value.slice(0, CLOSED_TAB_LIMIT - 1),
        ];
      removeTab(key);
      return null;
    }
    closingBufferedKey = key;
    try {
      await queue.flush();
      await Promise.allSettled(recoveryWrites);
      if (!canClose()) return busy;
      const needsSave = note.content !== note.persistedContent;
      if (needsSave) {
        if (note.conflict) return "文档存在冲突，请切回该标签处理后再关闭";
        if (
          !note.workspaceRoot ||
          !rootsEqual(note.workspaceRoot, workspaceRootOf(targetWorkspace))
        )
          return "工作区目录已变更，未保存内容仍保留在标签中";
        const saved = await writeBufferedNote(note);
        note.baseRevision = saved.revision;
        note.persistedContent = note.content;
        note.saveState = "saved";
        note.saveError = null;
        note.recoveryDraft = null;
      }
      if (!canClose()) return busy;
      rememberClosedTab(key, note, tabViews.get(key)?.view ?? fallbackView);
      buffered.delete(key);
      removeTab(key);
      return null;
    } catch (error) {
      return normalizeApiError(error).message;
    } finally {
      closingBufferedKey = null;
    }
  }

  async function reopenClosedTab(): Promise<
    { path: string; view: TabEditorView } | { error: string } | null
  > {
    if (exitLocked.value || loading.value || !canReopenTab.value) return null;
    const startSession = sessionId;
    const workspace = useWorkspaceStore();
    for (const entry of closedTabs.value) {
      if (pathIsMoving(entry.key)) return { error: "笔记正在移动，请稍后重试" };
      if (!rootsEqual(entry.root, workspaceRootOf(entry.workspaceId))) {
        forgetClosedTab(entry.key);
        continue;
      }
      let document: NoteDocument;
      try {
        document = entry.viaWiki
          ? await noteService.read(entry.path, entry.workspaceId, { viaWiki: true })
          : await noteService.read(entry.path, entry.workspaceId);
      } catch (error) {
        if (startSession !== sessionId || exitLocked.value) return null;
        const failed = normalizeApiError(error);
        if (
          ["NOTE_NOT_FOUND", "WORKSPACE_NOT_FOUND", "WORKSPACE_INVALID", "INVALID_PATH"].includes(
            failed.code,
          )
        ) {
          forgetClosedTab(entry.key);
          continue;
        }
        return { error: failed.message };
      }
      if (startSession !== sessionId || exitLocked.value || !closedTabs.value.includes(entry)) {
        return null;
      }
      if (
        !rootsEqual(entry.root, workspaceRootOf(entry.workspaceId)) ||
        sessionKey(entry.workspaceId, document.relativePath) !== entry.key
      ) {
        forgetClosedTab(entry.key);
        continue;
      }
      const view = {
        ...entry.view,
        position: document.revision === entry.revision ? entry.view.position : null,
      };
      const opened = await openDocument(
        document.relativePath,
        entry.workspaceId,
        { activateWorkspace: true, ...(entry.viaWiki ? { viaWiki: true } : {}) },
        { root: entry.root, document, view },
      );
      if (!opened) return { error: workspace.error?.message ?? "无法重新打开关闭的笔记" };
      if (
        path.value !== document.relativePath ||
        workspaceId.value !== entry.workspaceId ||
        workspace.currentWorkspaceId !== entry.workspaceId
      )
        return null;
      return { path: document.relativePath, view: readTabView() ?? view };
    }
    return { error: "最近关闭的笔记已移动、删除或不在原工作区" };
  }

  /** 同步范围收窄后，只关闭已不在本机范围且没有未保存内容的标签。 */
  function closeCleanTabsOutside(targetWorkspace: string, includesPath: (path: string) => boolean) {
    closedTabs.value = closedTabs.value.filter(
      (tab) => tab.workspaceId !== targetWorkspace || includesPath(tab.path),
    );
    for (const tab of openSessions.value) {
      if (tab.workspaceId !== targetWorkspace || includesPath(tab.path) || tab.dirty) continue;
      if (tab.active) {
        if (loading.value || dirty.value || queue.busy || queue.waiting) continue;
        clearActive();
      } else {
        const snap = buffered.get(tab.key);
        if (snap && snap.content !== snap.persistedContent) continue;
      }
      buffered.delete(tab.key);
      removeTab(tab.key);
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(() => {
      void pollExternal();
    }, EXTERNAL_POLL_MS);
  }

  function readCurrentDocument(currentPath: string): Promise<NoteDocument> {
    return openedViaWiki
      ? noteService.read(currentPath, workspaceId.value, { viaWiki: true })
      : noteService.read(currentPath, workspaceId.value);
  }

  async function pollExternal() {
    if (
      !path.value ||
      pollBusy ||
      loading.value ||
      conflict.value ||
      exitLocked.value ||
      moveLocked.value
    )
      return;
    const currentPath = path.value;
    const session = sessionId;
    const verifySource = openedViaWiki;
    const stillCurrent = () =>
      session === sessionId &&
      path.value === currentPath &&
      !loading.value &&
      !conflict.value &&
      !exitLocked.value &&
      !moveLocked.value;
    pollBusy = true;
    try {
      // 普通 stat 也会读取正文计算哈希，Wiki 来源用已核验的读取结果进行对比。
      const verifiedDocument = verifySource ? await readCurrentDocument(currentPath) : undefined;
      let revision =
        verifiedDocument?.revision ??
        (await noteService.stat(currentPath, workspaceId.value)).revision;
      if (!stillCurrent()) return;
      if (revision === baseRevision.value) return;
      // A table cell may still hold input outside the store's Markdown buffer.
      // If the IME has not finished, leave the editor in place and retry next poll.
      if (!flushActiveTableEdit()) return;
      if (!dirty.value) {
        const document = verifiedDocument ?? (await readCurrentDocument(currentPath));
        if (!stillCurrent() || !flushActiveTableEdit()) return;
        revision = document.revision;
        if (revision === baseRevision.value) return;
        if (!dirty.value) {
          applyDocument(document);
          startPolling();
          toast.info("检测到外部修改，已载入磁盘最新内容");
          return;
        }
      }
      conflict.value = { reason: "modified", diskRevision: revision };
      saveState.value = "conflict";
      clearSaveTimer();
      refreshActiveTab();
      void writeRecoverySnapshot();
      toast.error("笔记已被其他程序修改，自动保存已暂停");
    } catch (error) {
      const apiError = normalizeApiError(error);
      if (stillCurrent() && apiError.code === "NOTE_NOT_FOUND") {
        conflict.value = { reason: "deleted", diskRevision: "" };
        saveError.value = apiError;
        saveState.value = "conflict";
        clearSaveTimer();
        void writeRecoverySnapshot();
      } else if (
        stillCurrent() &&
        verifySource &&
        (apiError.code === "INVALID_PATH" || apiError.code === "PATH_OUTSIDE_WORKSPACE")
      ) {
        conflict.value = { reason: "modified", diskRevision: "" };
        saveError.value = apiError;
        saveState.value = "conflict";
        clearSaveTimer();
        toast.error("Wiki 来源文件身份已变化，自动保存已暂停");
      }
    } finally {
      pollBusy = false;
    }
  }

  /** 放弃本地缓冲区，载入磁盘版本；本地未保存内容先写入恢复草稿。 */
  async function useDiskVersion(): Promise<boolean> {
    const currentPath = path.value;
    const session = sessionId;
    const canReplace = () =>
      session === sessionId && !exitLocked.value && !moveLocked.value && flushActiveTableEdit();
    if (!currentPath || !canReplace()) return false;
    try {
      const document = await readCurrentDocument(currentPath);
      if (!canReplace()) return false;
      const draft = dirty.value ? content.value : null;
      if (draft !== null) {
        await recoveryService.put(
          currentPath,
          draft,
          baseRevision.value,
          workspaceId.value,
          writer,
        );
        if (!canReplace() || content.value !== draft) return false;
      }
      applyDocument(document);
      startPolling();
      if (draft !== null) toast.info("本地未保存内容已保留为恢复草稿");
      return true;
    } catch (error) {
      if (session === sessionId) {
        saveError.value = normalizeApiError(error);
        toast.error("无法安全载入磁盘版本，本地编辑仍保留");
      }
      return false;
    }
  }

  /** 把本地缓冲区另存为新笔记，随后原笔记载入磁盘版本。 */
  async function saveAsCopy(): Promise<string | null> {
    const currentPath = path.value;
    if (!currentPath || exitLocked.value || moveLocked.value || !flushActiveTableEdit())
      return null;
    const session = sessionId;
    const draft = content.value;
    const canReplace = () =>
      session === sessionId &&
      !exitLocked.value &&
      !moveLocked.value &&
      flushActiveTableEdit() &&
      content.value === draft;
    const parts = currentPath.split("/");
    const fileName = parts.pop() ?? currentPath;
    const parent = parts.length > 0 ? parts.join("/") : null;
    const stem = fileName.replace(/\.md$/i, "");
    try {
      const copy = await noteService.create(
        {
          parentRelativePath: parent,
          title: `${stem}（冲突副本）`,
          content: draft,
        },
        workspaceId.value,
      );
      toast.success(`已另存为副本：${copy.relativePath}`);
      if (!canReplace()) return null;
      try {
        const document = await readCurrentDocument(currentPath);
        if (!canReplace()) return null;
        applyDocument(document);
        startPolling();
      } catch {
        if (!canReplace()) return null;
        reset();
      }
      return copy.relativePath;
    } catch (error) {
      if (session === sessionId) {
        saveError.value = normalizeApiError(error);
        toast.error("另存副本失败，本地缓冲区仍保留");
      }
      return null;
    }
  }

  function duplicateSource(): DuplicateNoteSource | null {
    const workspace = useWorkspaceStore();
    const sourcePath = path.value;
    const sourceId = workspaceId.value;
    const sourceRoot = workspaceRoot.value;
    if (
      !sourcePath ||
      !sourceId ||
      !sourceRoot ||
      exitLocked.value ||
      moveLocked.value ||
      loading.value ||
      workspace.currentWorkspaceId !== sourceId ||
      !rootsEqual(sourceRoot, workspace.root)
    ) {
      return null;
    }
    return {
      session: sessionId,
      path: sourcePath,
      workspaceId: sourceId,
      workspaceRoot: sourceRoot,
    };
  }

  async function duplicateNote(
    source: DuplicateNoteSource,
    targetParent: string,
    title: string,
    markdown: string,
  ): Promise<{ relativePath: string; opened: boolean }> {
    const current = () => {
      const active = duplicateSource();
      return (
        active?.session === source.session &&
        active.path === source.path &&
        active.workspaceId === source.workspaceId &&
        active.workspaceRoot === source.workspaceRoot
      );
    };
    if (!current()) {
      throw new ApiError({
        code: "WORKSPACE_INVALID",
        message: "原笔记或工作区已切换，请重新打开另存窗口",
        retryable: true,
      });
    }
    const tableCommitted = flushActiveTableEdit();
    const buffer = content.value;
    // CodeMirror normalizes line separators for editing. Preserve an untouched
    // buffer's original line endings when the logical contents still match.
    if (!tableCommitted || editorText(buffer) !== markdown) {
      throw new ApiError({
        code: "UNSAVED_CHANGES",
        message: "原笔记内容已变化，请重新打开另存窗口",
        retryable: true,
      });
    }
    const document = await noteService.duplicate({
      workspaceId: source.workspaceId,
      expectedWorkspaceRoot: source.workspaceRoot,
      sourceRelativePath: source.path,
      targetParent,
      title,
      content: rebaseNoteLinks(buffer, source.path, targetParent),
    });

    const key = sessionKey(source.workspaceId, document.relativePath);
    // Saving the copy does not close or save the original. Opening the new tab
    // uses the already-written document, leaving the original buffer available.
    if (current() && flushActiveTableEdit() && !buffered.has(key)) {
      stashActive();
      clearActive();
      workspaceId.value = source.workspaceId;
      workspaceRoot.value = source.workspaceRoot;
      applyDocument(document);
      startPolling();
      return { relativePath: document.relativePath, opened: true };
    }
    return { relativePath: document.relativePath, opened: false };
  }

  /** Remove a tab only after its precise disk version was safely recycled. */
  async function trashDocument(relativePath: string, id: string, root: string) {
    const workspace = useWorkspaceStore();
    const key = sessionKey(id, relativePath);
    const current = () =>
      workspace.currentWorkspaceId === id &&
      rootsEqual(workspace.root, root) &&
      !exitLocked.value &&
      !loading.value;
    const isActive = () => !!path.value && sessionKey(workspaceId.value, path.value) === key;
    if (!current() || movingPaths.value || organizingKeys.value || closingBufferedKey)
      throw new Error("工作区或编辑状态已变化，请重新确认");
    if (isActive() && (!flushActiveTableEdit() || !(await flushUntilClean())))
      throw new Error("当前笔记尚未保存，请保存后重试");
    if (!current() || movingPaths.value || organizingKeys.value || closingBufferedKey)
      throw new Error("工作区或编辑状态已变化，请重新确认");
    movingPaths.value = { source: key, target: key };
    try {
      await queue.flush();
      await Promise.allSettled(recoveryWrites);
      const own = isActive() ? snapshot() : buffered.get(key);
      if (
        !current() ||
        (own &&
          (!rootsEqual(own.workspaceRoot, root) ||
            own.content !== own.persistedContent ||
            own.conflict ||
            own.recoveryDraft))
      ) {
        throw new Error("请先处理未保存的内容、草稿或文件冲突");
      }
      const revision = own?.baseRevision ?? (await noteService.stat(relativePath, id)).revision;
      if (!current()) throw new Error("工作区已变化");
      await workspace.trashNote(relativePath, revision);
      if (isActive()) clearActive();
      buffered.delete(key);
      removeTab(key);
      forgetClosedTab(key);
    } finally {
      movingPaths.value = null;
    }
  }

  async function moveNote(source: MoveNoteSource, targetParent: string): Promise<NoteDocument> {
    const workspace = useWorkspaceStore();
    const { relativePath, workspaceId: sourceId, workspaceRoot: sourceRoot } = source;
    const sourceKey = sessionKey(sourceId, relativePath);
    const filename = relativePath.slice(relativePath.lastIndexOf("/") + 1);
    const targetPath = targetParent ? `${targetParent}/${filename}` : filename;
    const targetKey = sessionKey(sourceId, targetPath);
    const currentWorkspace = () =>
      workspace.currentWorkspaceId === sourceId && rootsEqual(workspace.root, sourceRoot);
    const requireWorkspace = () => {
      if (currentWorkspace() && !exitLocked.value) return;
      throw new ApiError({
        code: "WORKSPACE_INVALID",
        message: "来源工作区已切换，请重新打开移动窗口",
        retryable: true,
      });
    };
    const requireCleanDraft = (condition: boolean, message: string) => {
      if (!condition) throw new ApiError({ code: "UNSAVED_CHANGES", message, retryable: true });
    };
    const isActive = (key: string) =>
      path.value !== null && sessionKey(workspaceId.value, path.value) === key;
    const savedSession = (key: string) => (isActive(key) ? snapshot() : buffered.get(key));
    requireWorkspace();
    requireCleanDraft(
      !organizingKeys.value && !movingPaths.value && !loading.value && !closingBufferedKey,
      "笔记正在处理，请稍后重试",
    );
    if (sourceKey === targetKey) return noteService.read(relativePath, sourceId);
    requireCleanDraft(!isActive(sourceKey) || flushActiveTableEdit(), "请先完成当前表格输入");

    movingPaths.value = { source: sourceKey, target: targetKey };
    try {
      // An autosave already sent to the source must complete before we take a revision.
      await queue.flush();
      await Promise.allSettled(recoveryWrites);
      requireWorkspace();
      const [disk, savedDraft, targetDraft] = await Promise.all([
        noteService.read(relativePath, sourceId),
        recoveryService.get(relativePath, sourceId),
        recoveryService.get(targetPath, sourceId),
      ]);
      requireWorkspace();
      const initial = savedSession(sourceKey);
      const target = savedSession(targetKey);
      requireCleanDraft(
        !targetDraft &&
          (!target || (target.content === target.persistedContent && !target.recoveryDraft)),
        "目标路径有未保存内容或恢复草稿，请选择其他位置",
      );
      requireCleanDraft(
        !initial || (rootsEqual(initial.workspaceRoot, sourceRoot) && !initial.conflict),
        "源笔记有待处理的冲突或旧工作区缓冲，请先处理再移动",
      );
      const unsaved = initial && initial.content !== initial.persistedContent;
      if (unsaved && initial.baseRevision !== disk.revision) {
        throw new ApiError({
          code: "EXTERNAL_MODIFICATION_CONFLICT",
          message: "源笔记已被其他程序修改，移动已取消，未保存内容仍保留",
          retryable: true,
        });
      }
      const markdown = unsaved ? initial.content : disk.content;
      requireCleanDraft(
        [savedDraft, initial?.recoveryDraft].every(
          (draft) => !draft || draft.content === markdown || draft.content === disk.content,
        ),
        "源笔记有待处理的恢复草稿，请先恢复或删除草稿再移动",
      );
      const { content, rewriteExtensionlessSelfLinks } = rebaseMovedNoteLinks(
        markdown,
        relativePath,
        targetParent,
      );
      const document = await noteService.move(relativePath, targetParent, sourceId, {
        expectedWorkspaceRoot: sourceRoot,
        expectedRevision: disk.revision,
        content,
        ...(rewriteExtensionlessSelfLinks ? { rewriteExtensionlessSelfLinks } : {}),
        ...(savedDraft
          ? {
              expectedRecovery: {
                content: savedDraft.content,
                baseRevision: savedDraft.baseRevision,
              },
            }
          : {}),
      });

      remapMovedNote(source, sourceKey, document, isActive(sourceKey) && currentWorkspace());
      void workspace.refreshMovedNote(sourceId, sourceRoot, relativePath, document.relativePath);
      return document;
    } finally {
      movingPaths.value = null;
      if (isActive(sourceKey) && dirty.value && !conflict.value && !exitLocked.value) {
        scheduleSave();
        scheduleRecovery();
      }
    }
  }

  function previewBufferedOrganization(
    scope: OrganizationScope,
    disk: OrganizeSnapshot,
  ): OrganizeSnapshot {
    const notes = disk.notes.map((note) => {
      const k = sessionKey(scope.workspaceId, note.relativePath);
      const tab =
        path.value && sessionKey(workspaceId.value, path.value) === k
          ? snapshot()
          : buffered.get(k);
      if (!tab || tab.content === tab.persistedContent) return note;
      if (
        !rootsEqual(tab.workspaceRoot, scope.expectedWorkspaceRoot) ||
        tab.baseRevision !== note.revision ||
        tab.conflict
      )
        throw new Error("有未保存笔记与磁盘版本不一致，请先处理：" + note.relativePath);
      return { ...note, diskContent: note.content, content: tab.content };
    });
    return { ...disk, notes };
  }

  async function commitOrganization(
    scope: OrganizationScope,
    initial: OrganizeSnapshot,
    plan: OrganizePlan,
  ) {
    const workspace = useWorkspaceStore();
    const inScope = () =>
      workspace.currentWorkspaceId === scope.workspaceId &&
      rootsEqual(workspace.root, scope.expectedWorkspaceRoot);
    const remap = (p: string) => mappedPath(p, plan.moves, plan.folder);
    const edited = new Set(plan.edits.map((edit) => edit.from));
    const affected = initial.notes.filter(
      (n) => edited.has(n.relativePath) || remap(n.relativePath) !== n.relativePath,
    );
    const key = (p: string) => sessionKey(scope.workspaceId, p);
    if (
      !inScope() ||
      movingPaths.value ||
      organizingKeys.value ||
      loading.value ||
      exitLocked.value ||
      closingBufferedKey ||
      !flushActiveTableEdit()
    )
      throw new Error("工作区或编辑状态已改变，请重新预览");
    const keys = new Set(
      affected.flatMap((n) => [key(n.relativePath), key(remap(n.relativePath))]),
    );
    organizingKeys.value = new Set([...initial.notes.map((n) => key(n.relativePath)), ...keys]);
    try {
      await queue.flush();
      await Promise.allSettled(recoveryWrites);
      if (!inScope() || exitLocked.value) throw new Error("工作区或编辑状态已改变，请重新预览");
      for (const note of initial.notes) {
        const k = key(note.relativePath);
        const tab =
          path.value && sessionKey(workspaceId.value, path.value) === k
            ? snapshot()
            : buffered.get(k);
        const latest =
          tab && tab.content !== tab.persistedContent
            ? tab.content
            : (note.diskContent ?? note.content);
        if (latest !== note.content)
          throw new Error("预览后编辑内容已变化，请重新预览：" + note.relativePath);
        if (
          keys.has(k) &&
          tab &&
          (!rootsEqual(tab.workspaceRoot, scope.expectedWorkspaceRoot) ||
            tab.conflict ||
            (tab.recoveryDraft && tab.recoveryDraft.content !== note.content))
        )
          throw new Error("请先处理冲突或恢复草稿：" + note.relativePath);
      }
      for (const note of affected) {
        const to = remap(note.relativePath);
        if (to !== note.relativePath && openSessions.value.some((tab) => tab.key === key(to)))
          throw new Error("目标位置已有打开的标签，请先关闭：" + to);
      }
      const documents = await applyOrganization(scope, plan);
      const byPath = new Map(documents.map((d) => [d.relativePath, d]));
      for (const note of affected) {
        const document = byPath.get(remap(note.relativePath));
        if (!document) continue;
        const sourceKey = key(note.relativePath);
        const active =
          path.value !== null && sessionKey(workspaceId.value, path.value) === sourceKey;
        remapMovedNote(
          {
            relativePath: note.relativePath,
            workspaceId: scope.workspaceId,
            workspaceRoot: scope.expectedWorkspaceRoot,
          },
          sourceKey,
          document,
          active && inScope(),
        );
      }
      if (inScope()) {
        if (plan.folder && workspace.selectedFolder)
          workspace.selectedFolder = remap(workspace.selectedFolder);
        const selected = workspace.selectedPath ?? "";
        await workspace.refreshMovedNote(
          scope.workspaceId,
          scope.expectedWorkspaceRoot,
          selected,
          remap(selected),
        );
      }
    } finally {
      organizingKeys.value = null;
      if (dirty.value && !conflict.value && !exitLocked.value) {
        scheduleSave();
        scheduleRecovery();
      }
    }
  }

  function remapMovedNote(
    source: MoveNoteSource,
    sourceKey: string,
    document: NoteDocument,
    keepActive: boolean,
  ) {
    const { workspaceId: sourceId, workspaceRoot: sourceRoot, relativePath } = source;
    const { relativePath: targetPath, content: markdown, revision } = document;
    const targetKey = sessionKey(sourceId, targetPath);
    const active = path.value !== null && sessionKey(workspaceId.value, path.value) === sourceKey;
    const previous = active ? snapshot() : buffered.get(sourceKey);
    const previousView = tabViews.get(sourceKey);
    const sourceDocument = editorKey(sourceId, sourceRoot, relativePath);
    const targetDocument = editorKey(sourceId, sourceRoot, targetPath);
    const updatedView = (view: TabEditorView, unchanged: boolean) =>
      unchanged ? view : { ...view, position: null };
    if (active) {
      clearSaveTimer();
      clearRecoveryTimer();
      if (!keepActive) clearActive();
    }
    buffered.delete(sourceKey);
    buffered.delete(targetKey);
    tabViews.delete(sourceKey);
    tabViews.delete(targetKey);
    recentTabs = recentTabs.map((key) => (key === sourceKey ? targetKey : key));
    openSessions.value = openSessions.value
      .filter((tab) => sourceKey === targetKey || tab.key !== targetKey)
      .map((tab) =>
        tab.key === sourceKey
          ? {
              ...tab,
              key: targetKey,
              path: targetPath,
              title: titleOf(targetPath),
              dirty: false,
              active: keepActive,
            }
          : tab,
      );
    if (previousView?.documentKey === sourceDocument) {
      tabViews.set(targetKey, {
        documentKey: targetDocument,
        source: markdown,
        view: updatedView(previousView.view, previousView.source === markdown),
      });
    }
    closedTabs.value = closedTabs.value
      .filter((tab) => sourceKey === targetKey || tab.key !== targetKey)
      .map((tab) =>
        tab.key === sourceKey && rootsEqual(tab.root, sourceRoot)
          ? {
              ...tab,
              key: targetKey,
              path: targetPath,
              revision,
              view: updatedView(tab.view, tab.revision === revision),
            }
          : tab,
      );
    if (keepActive) {
      applyDocument(document);
      startPolling();
    } else if (previous) {
      buffered.set(targetKey, {
        ...previous,
        path: targetPath,
        content: markdown,
        persistedContent: markdown,
        baseRevision: revision,
        saveState: "saved",
        saveError: null,
        conflict: null,
        recoveryDraft: null,
      });
    }
  }

  async function restoreRecoveryDraft(
    draft: RecoveryDraft | null = recoveryDraft.value,
  ): Promise<boolean> {
    if (
      !draft ||
      draft.relativePath !== path.value ||
      moveLocked.value ||
      exitLocked.value ||
      loading.value ||
      conflict.value ||
      !flushActiveTableEdit() ||
      dirty.value ||
      draft.baseRevision !== baseRevision.value ||
      queue.busy ||
      queue.waiting
    )
      return false;
    invalidateTabPosition(draft.content);
    content.value = draft.content;
    saveState.value = "dirty";
    refreshActiveTab();
    return flushUntilClean();
  }

  function forgetRecoveryDraft(draft: RecoveryDraft, id: string) {
    if (
      workspaceId.value === id &&
      draft.draftId &&
      recoveryDraft.value?.draftId === draft.draftId
    ) {
      recoveryDraft.value = null;
    }
    const note = buffered.get(sessionKey(id, draft.relativePath));
    if (note && draft.draftId && note.recoveryDraft?.draftId === draft.draftId)
      note.recoveryDraft = null;
  }

  return {
    path,
    workspaceId,
    workspaceRoot,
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
    exitLocked,
    moveLocked,
    openSessions,
    recentTabKey,
    seedSessionTabs,
    savedTabEntries,
    addViewTabs,
    pinTab,
    reorderTab,
    navigationHistory,
    rememberReadingPoint: readingPoints.remember,
    peekReadingPoint: readingPoints.peek,
    forgetReadingPoint: readingPoints.forget,
    writingStatisticsMetric,
    outlineDisplayMode,
    outlineCollapsedByDocument,
    canReopenTab,
    editorDocumentKey,
    rememberTabView,
    readTabView,
    bufferedMarkdownFor,
    updateContent,
    flush,
    flushUntilClean,
    prepareExit,
    open,
    close,
    closeInactiveTab,
    trashDocument,
    reopenClosedTab,
    closeCleanTabsOutside,
    reset,
    pollExternal,
    useDiskVersion,
    saveAsCopy,
    duplicateSource,
    duplicateNote,
    moveNote,
    commitOrganization,
    previewBufferedOrganization,
    restoreRecoveryDraft,
    forgetRecoveryDraft,
  };
});

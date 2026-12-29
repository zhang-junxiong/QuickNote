<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { activeAgent, agentService } from "@/services/agent.service";
import { windowQuitGeneration } from "@/services/window-quit";
import { useAppStore } from "@/stores/app";
import { useNoteSessionStore } from "@/stores/note-session";
import { useOpenFilesStore } from "@/stores/open-files";
import { useWorkspaceStore } from "@/stores/workspace";
import { useToastStore } from "@/stores/toast";
import AppIcon from "@/components/ui/AppIcon.vue";
import ActionMenu from "@/components/ui/ActionMenu.vue";
import VaultDialog from "@/features/vault/VaultDialog.vue";
import EditorPane from "@/features/editor/EditorPane.vue";
import FirstSteps from "./FirstSteps.vue";
import EditorCommandPalette from "@/features/editor/EditorCommandPalette.vue";
import { recordCommand, type WindowCommand } from "@/features/editor/command-history";
import type { EditorLineTarget } from "@/features/editor/editor-line-jump";
import WritingStatisticsButton from "@/features/editor/WritingStatisticsButton.vue";
import type { WritingStatisticsSnapshot } from "@/features/editor/writing-statistics";
import WindowZoomIndicator from "@/features/settings/WindowZoomIndicator.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import type { SearchHit } from "@/types/api";
import NoteListPane from "./NoteListPane.vue";
import QuickOpenDialog from "./QuickOpenDialog.vue";
import WorkspaceTasksDialog from "./WorkspaceTasksDialog.vue";
import DailyNoteActions from "./DailyNoteActions.vue";
import LocalSyncBadge from "@/features/sync/LocalSyncBadge.vue";
import { useWorkspaceSession } from "./use-workspace-session";
import { defineAsyncComponent } from "vue";
import { evidenceVisit, evidenceRange } from "@/features/ai/evidence-visit";
import type { ProjectView } from "./project-views";
import SidebarNav from "./SidebarNav.vue";
import PanelDivider from "./PanelDivider.vue";
import { usePanelLayout } from "./panel-layout";
import {
  describeDocumentHeadings,
  documentHeadingAt,
  documentHeadings,
  parseDocumentOutline,
  type QuickOpenHeading,
} from "./document-outline";
import { outlineSectionSiblings, type OutlineSectionMove } from "./outline-section-move";
import type { CreatedFromTemplate } from "./note-templates";

const app = useAppStore();
const workspace = useWorkspaceStore();
const session = useNoteSessionStore();
const openFiles = useOpenFilesStore();
const toast = useToastStore();
const router = useRouter();
const noteList = ref<InstanceType<typeof NoteListPane> | null>(null);
const sidebar = ref<InstanceType<typeof SidebarNav> | null>(null);
const editorPane = ref<InstanceType<typeof EditorPane> | null>(null);
const unlisteners: Array<() => void> = [];
let disposed = false;
function trackListener(remove: () => void) {
  if (disposed) remove();
  else unlisteners.push(remove);
}
const defaultAppsPrompt = ref(false);
const dismissedWorkspaceError = shallowRef<typeof workspace.error>(null);
const visibleWorkspaceError = computed(() =>
  workspace.error === dismissedWorkspaceError.value ? null : workspace.error,
);
const quickOpenTarget = ref<{ workspaceId: string; root: string } | null>(null);
const quickHeadingNavigation =
  shallowRef<ReturnType<InstanceType<typeof EditorPane>["prepareHeadingNavigation"]>>(null);
const quickOpening = ref(false);
const globalCommandsOpen = ref(false);
const ProjectViews = defineAsyncComponent(() => import("./ProjectViews.vue"));
const showingViews = ref(false);
const applyingView = ref(false);
function showViews() {
  if (workspace.configured && !session.exitLocked && !applyingView.value && finishTableEdit())
    showingViews.value = true;
}
async function openProjectView(view: ProjectView) {
  const id = workspace.currentWorkspaceId,
    base = workspace.root;
  if (!id || !base || applyingView.value || session.exitLocked || !finishTableEdit()) return;
  const same = () =>
    id === workspace.currentWorkspaceId && base === workspace.root && !session.exitLocked;
  showingViews.value = false;
  applyingView.value = true;
  try {
    if (session.loading || session.moveLocked || !(await session.flushUntilClean()) || !same()) {
      toast.error("当前编辑尚未保存或工作区已变化，未打开视图。");
      return;
    }
    const known = new Set(workspace.notes.map((item) => item.relativePath));
    const paths = view.paths.filter((p) => known.has(p));
    const target = paths.includes(view.active) ? view.active : paths[0];
    if (
      view.folder &&
      !workspace.scan?.entries.some((f) => f.isDir && f.relativePath === view.folder)
    ) {
      toast.error("视图的目录已不存在。请重新选择范围。");
      return;
    }
    if (target) {
      const opened = await session.open(target, id);
      if (!same()) return;
      if (
        !opened ||
        session.workspaceId !== id ||
        session.workspaceRoot !== base ||
        session.path !== target
      ) {
        toast.error(session.saveError?.message ?? "未能打开所选视图的笔记");
        return;
      }
      workspace.selectNote(target);
      session.addViewTabs(id, paths);
    }
    workspace.selectFolder(view.folder);
    await nextTick();
    if (!same()) return;
    if (view.query) {
      workspace.searchOptions = { ...view.options };
      revealNoteList();
      await noteList.value?.restoreSearch(view.query);
    } else if (target) showCompactEditor();
    else revealNoteList();
    if (same() && paths.length !== view.paths.length)
      toast.info("已跳过 " + (view.paths.length - paths.length) + " 篇缺失的笔记");
  } finally {
    applyingView.value = false;
  }
}

const AttachmentManager = defineAsyncComponent(() => import("./AttachmentManager.vue"));
const attachments = ref<{ id: string; root: string } | null>(null);
function showAttachments() {
  const { currentWorkspaceId: id, root } = workspace;
  if (!id || !root || session.exitLocked || !finishTableEdit()) return;
  attachments.value = { id, root };
}
async function openAttachmentNote(path: string) {
  const before = attachments.value;
  if (!before || before.id !== workspace.currentWorkspaceId || before.root !== workspace.root)
    return;
  if (!workspace.notes.some((n) => n.relativePath === path)) await workspace.refreshNotes();
  if (
    before !== attachments.value ||
    before.id !== workspace.currentWorkspaceId ||
    before.root !== workspace.root
  )
    return;
  attachments.value = null;
  await nextTick();
  if (before.id === workspace.currentWorkspaceId && before.root === workspace.root)
    await openTreeNote(path);
}
const commands = computed<WindowCommand[]>(() => {
  const entries: WindowCommand[] = [
    { id: "app.settings", label: "打开设置", run: () => void openWorkspaceTool("/settings") },
    { id: "app.folder", label: "打开文件夹", run: () => void openFolder() },
  ];
  if (workspace.configured)
    entries.push(
      { id: "app.projectViews", label: "项目视图", run: showViews },
      { id: "app.new", label: "新建笔记", shortcut: "Ctrl+N", run: () => createNote() },
      { id: "app.open", label: "快速打开笔记", shortcut: "Ctrl+P", run: openQuickOpen },
      {
        id: "app.search",
        label: "搜索工作区",
        shortcut: "Ctrl+Shift+F",
        run: () => void showWorkspaceSearch(),
      },
      { id: "app.sync", label: "打开云同步", run: () => void openWorkspaceTool("/sync") },
      {
        id: "app.inbox",
        label: "收件箱待整理",
        run: () => {
          workspace.setView("inbox");
          revealNoteList();
        },
      },
      { id: "app.daily", label: "打开今日笔记", run: () => void daily.value?.openToday() },
      { id: "app.attachments", label: "附件管理", run: showAttachments },
      { id: "app.tasks", label: "查看待办事项", run: showTasks },
      { id: "app.wiki", label: "打开 Wiki 知识库", run: () => void openWorkspaceTool("/wiki") },
      { id: "app.ai", label: "打开 AI 助手", run: () => void openWorkspaceTool("/ai") },
      {
        id: "app.folders",
        label: "聚焦文件夹树",
        shortcut: "Ctrl+Shift+3",
        run: () => void showFolders(),
      },
      {
        id: "app.list",
        label: "聚焦笔记列表",
        shortcut: "Ctrl+Shift+2",
        run: () => void showArticles(),
      },
    );
  if (session.path && !session.loading)
    entries.push(
      { id: "app.export", label: "导出当前笔记", run: () => editorPane.value?.output("export") },
      { id: "app.print", label: "打印当前笔记", run: () => editorPane.value?.output("print") },
      { id: "app.outline", label: "切换文档大纲", shortcut: "Ctrl+Shift+1", run: toggleOutline },
      { id: "app.reading", label: "切换阅读与编辑", run: () => editorPane.value?.toggleReading() },
      {
        id: "app.immerse",
        label: "切换沉浸模式",
        shortcut: "F7",
        run: () => editorPane.value?.toggleImmersive(),
      },
      { id: "app.compare", label: "对照阅读", run: () => editorPane.value?.toggleReference() },
      { id: "app.history", label: "查看历史版本", run: () => editorPane.value?.showHistory() },
      {
        id: "app.locate",
        label: "在文件树中定位",
        run: () => {
          if (session.path) void locateNote(session.path);
        },
      },
    );
  return entries;
});
async function runGlobalCommand(id: string, query?: string) {
  const key = session.editorDocumentKey;
  const target = workspace.currentWorkspaceId;
  globalCommandsOpen.value = false;
  if (quickOpenTarget.value) await closeQuickOpen();
  await nextTick();
  if (
    session.exitLocked ||
    switchingWorkspace.value ||
    key !== session.editorDocumentKey ||
    target !== workspace.currentWorkspaceId
  )
    return;
  if (id === "editor-all") {
    editorPane.value?.showPalette(query);
    return;
  }
  const command = commands.value.find((c) => c.id === id);
  if (!command) return;
  if (query !== undefined) recordCommand(id);
  command.run();
}
const taskTarget = ref<{ id: string; root: string } | null>(null);
const vaultTarget = ref<{ id: string; root: string } | null>(null);
function openVault() {
  const { currentWorkspaceId, root } = workspace;
  if (currentWorkspaceId && root && !session.exitLocked && finishTableEdit()) {
    vaultTarget.value = { id: currentWorkspaceId, root };
  }
}
const daily = ref<InstanceType<typeof DailyNoteActions> | null>(null);
function showTasks() {
  if (workspace.currentWorkspaceId && workspace.root && finishTableEdit())
    taskTarget.value = { id: workspace.currentWorkspaceId, root: workspace.root };
}
async function revealWorkflowNote(path: string, position?: number) {
  const key = session.editorDocumentKey;
  compactPane.value = "editor";
  await nextTick();
  if (session.path !== path || session.editorDocumentKey !== key) return;
  if (position !== undefined) editorPane.value?.jumpToHeading(position);
  else await editorPane.value?.focus();
}
const recentVisits = ref(new Map<string, string>());
let quickOpenFocus: HTMLElement | null = null;
const quickOpenNotes = computed(() => {
  if (!quickOpenTarget.value) return [];
  return workspace.notes.map((note) => {
    const opened = recentVisits.value.get(note.relativePath);
    return opened ? { ...note, lastOpenedAt: opened } : note;
  });
});
const quickOpenHeadings = computed(() => {
  const navigation = quickHeadingNavigation.value;
  return navigation ? describeDocumentHeadings(documentHeadings(navigation.markdown)) : undefined;
});
function quickOpenDraft(path: string, id: string, root: string) {
  const dirtyTab = session.openSessions.some(
    (tab) => tab.dirty && tab.workspaceId === id && tab.path === path,
  );
  return dirtyTab ? session.bufferedMarkdownFor(path, id, root) : null;
}
const outlineOpen = ref(false);
const reading = ref(false);
const immersive = ref(false);
const revealOutline = computed(() => outlineOpen.value && !!session.path);
const compactMedia =
  typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 700px)") : null;
const compactLayout = ref(compactMedia?.matches ?? false);
const firstSteps = computed(
  () => workspace.status !== null && !workspace.configured && !session.path,
);
const compactPane = ref<"navigation" | "notes" | "editor">("editor");
const visibleCompactPane = computed(() =>
  compactPane.value === "editor" && !session.path ? "notes" : compactPane.value,
);
watch(
  () => openFiles.pendingNoteAnchor,
  (target) => {
    if (compactLayout.value && target?.documentKey === session.editorDocumentKey) {
      compactPane.value = "editor";
    }
  },
  { immediate: true },
);
watch(
  () => !compactLayout.value || visibleCompactPane.value === "editor",
  (visible) => {
    if (!visible) editorPane.value?.rememberVisiblePosition();
  },
  { flush: "sync" },
);
const sidebarCollapsed = computed(
  () => app.sidebarCollapsed && !leftOutline.value && !compactLayout.value,
);
// 列表专属视图可临时展开，不覆盖用户选定的桌面布局。
const listRevealed = ref(false);
const noteListCollapsed = computed(
  () =>
    !compactLayout.value && workspace.configured && app.noteListCollapsed && !listRevealed.value,
);
const outlineTarget = ref<HTMLElement | null>(null);
const { panels, resize } = usePanelLayout(
  computed(() => app.sidebarCollapsed),
  noteListCollapsed,
  revealOutline,
);
const rightOutline = computed(() => panels.value.dock && !compactLayout.value);
const leftOutline = computed(() => revealOutline.value && !rightOutline.value);
const outlineDocumentKey = computed(() =>
  session.path && !session.loading
    ? JSON.stringify([session.workspaceId, session.workspaceRoot, session.path])
    : null,
);
const writingStatistics = shallowRef<WritingStatisticsSnapshot | null>(null);
watch(
  outlineDocumentKey,
  () => {
    writingStatistics.value = null;
  },
  { flush: "sync" },
);

function updateWritingStatistics(snapshot: WritingStatisticsSnapshot, documentKey: string) {
  if (documentKey === outlineDocumentKey.value) writingStatistics.value = snapshot;
}
const outlineIndex = computed(() =>
  revealOutline.value && outlineDocumentKey.value ? parseDocumentOutline(session.content) : null,
);
const outline = computed(() => outlineIndex.value?.headings ?? null);
const outlineSiblings = computed(() =>
  outlineIndex.value?.headings.length &&
  !reading.value &&
  !session.exitLocked &&
  !session.moveLocked
    ? outlineSectionSiblings(session.content, outlineIndex.value)
    : undefined,
);
const outlineOffset = ref<number | null>(null);
const activeOutlinePosition = computed(() => {
  if (!outline.value || outlineOffset.value === null) return null;
  return documentHeadingAt(outline.value, outlineOffset.value)?.position ?? null;
});

watch(
  outlineDocumentKey,
  () => {
    outlineOffset.value = null;
  },
  { flush: "sync" },
);
let refreshTimer: number | null = null;

watch([() => workspace.currentWorkspaceId, () => workspace.root], () => {
  vaultTarget.value = null;
  attachments.value = null;
  globalCommandsOpen.value = false;
  listRevealed.value = false;
  quickOpenTarget.value = null;
  quickHeadingNavigation.value = null;
  quickOpenFocus = null;
  recentVisits.value = new Map();
});

watch(
  [() => session.path, () => session.workspaceId],
  ([path, workspaceId]) => {
    if (path && workspaceId === workspace.currentWorkspaceId) {
      recentVisits.value.set(path, new Date().toISOString());
      if (compactLayout.value) compactPane.value = "editor";
    }
  },
  { immediate: true },
);

async function openDefaultApps() {
  try {
    await systemService.openDefaultApps();
  } catch (error) {
    toast.error(`无法打开系统设置：${normalizeApiError(error).message}`);
  }
}

async function dismissDefaultApps() {
  try {
    await systemService.dismissDefaultAppsPrompt();
    defaultAppsPrompt.value = false;
  } catch {
    defaultAppsPrompt.value = false;
  }
}

const openingFolder = ref(false);
const switchingWorkspace = ref(false);
const openingTreeNote = ref(false);

function finishTableEdit(): boolean {
  if (flushActiveTableEdit()) return true;
  toast.error("表格单元格仍有未提交的编辑，请完成输入后重试。");
  return false;
}

async function onWorkspaceChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  const id = target.value;
  if (!id || id === workspace.currentWorkspaceId) return;
  if (
    switchingWorkspace.value ||
    openingFolder.value ||
    openingTreeNote.value ||
    session.exitLocked
  ) {
    target.value = workspace.currentWorkspaceId ?? "";
    return;
  }
  if (!finishTableEdit()) {
    target.value = workspace.currentWorkspaceId ?? "";
    return;
  }
  switchingWorkspace.value = true;
  try {
    const switched = await workspace.switchWorkspace(id);
    if (!switched) {
      target.value = workspace.currentWorkspaceId ?? "";
      toast.error(workspace.error?.message ?? "切换工作区失败");
    }
  } finally {
    switchingWorkspace.value = false;
  }
}

async function openFolder() {
  if (
    openingFolder.value ||
    switchingWorkspace.value ||
    openingTreeNote.value ||
    session.exitLocked ||
    !finishTableEdit()
  )
    return;
  openingFolder.value = true;
  try {
    const selected = await workspace.chooseRoot();
    if (!selected && workspace.error) toast.error(workspace.error.message);
  } finally {
    openingFolder.value = false;
  }
}

async function openTreeNote(relativePath: string) {
  const workspaceId = workspace.currentWorkspaceId;
  const root = workspace.root;
  if (
    !workspaceId ||
    !root ||
    openingTreeNote.value ||
    openingFolder.value ||
    switchingWorkspace.value ||
    session.loading ||
    session.exitLocked ||
    !workspace.notes.some((note) => note.relativePath === relativePath) ||
    !finishTableEdit()
  )
    return;
  openingTreeNote.value = true;
  const currentSession = () =>
    workspace.currentWorkspaceId === workspaceId &&
    workspace.root === root &&
    session.workspaceId === workspaceId &&
    session.workspaceRoot === root &&
    session.path === relativePath &&
    !session.loading &&
    !session.exitLocked;
  try {
    const opened = await session.open(relativePath, workspaceId);
    if (workspace.currentWorkspaceId !== workspaceId || workspace.root !== root) return;
    if (!opened) {
      toast.error(session.saveError?.message ?? "无法打开目标笔记");
      return;
    }
    if (!currentSession()) return;
    workspace.selectNote(relativePath);
    const separator = relativePath.lastIndexOf("/");
    workspace.selectFolder(separator < 0 ? null : relativePath.slice(0, separator));
    listRevealed.value = false;
    if (compactLayout.value) compactPane.value = "editor";
    await nextTick();
    if (currentSession()) await editorPane.value?.focus();
  } catch (error) {
    if (workspace.currentWorkspaceId === workspaceId && workspace.root === root) {
      toast.error(normalizeApiError(error).message);
    }
  } finally {
    openingTreeNote.value = false;
  }
}

const saveLabel = computed(() => {
  switch (session.saveState) {
    case "dirty":
      return "未保存";
    case "saving":
      return "正在保存";
    case "saved":
      return "已保存到本机";
    case "error":
      return "保存失败";
    case "conflict":
      return "保存暂停";
    default:
      return "空闲";
  }
});

const returningFromAI = computed(
  () =>
    evidenceVisit.value?.workspaceId === workspace.currentWorkspaceId &&
    evidenceVisit.value?.root === workspace.root,
);
onMounted(async () => {
  const visit = evidenceVisit.value;
  if (!visit) return;
  if (!returningFromAI.value) {
    evidenceVisit.value = null;
    return;
  }
  const { source } = visit;
  if (source.kind !== "note" || session.path !== source.relativePath) return;
  if (compactLayout.value) compactPane.value = "editor";
  await nextTick();
  if (
    evidenceVisit.value !== visit ||
    !returningFromAI.value ||
    session.path !== source.relativePath ||
    session.workspaceId !== visit.workspaceId
  )
    return;
  if (session.baseRevision !== source.revision || session.dirty) {
    toast.info("证据版本已变化，请返回问答重新核对。");
    return;
  }
  const match = evidenceRange(session.content, source.lineStart, source.lineEnd, visit.question);
  if (!match || !editorPane.value?.revealSearchMatch(match))
    toast.info("未能定位该片段，请返回问答重新核对。");
});
watch([() => workspace.currentWorkspaceId, () => workspace.root], () => {
  if (!returningFromAI.value) evidenceVisit.value = null;
});

const workspaceReady = useWorkspaceSession(() => editorPane.value?.rememberVisiblePosition());
function scheduleWorkspaceRefresh() {
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void workspace.refreshNotes();
    void workspace.refreshScan();
  }, 250);
}

onMounted(async () => {
  // The list may be interactive before the native prompt and event subscriptions finish.
  window.addEventListener("keydown", onKeydown, true);
  compactMedia?.addEventListener("change", onCompactLayout);
  void workspace.refreshAll().then(workspaceReady);
  void app.refreshShortcutStatus();
  const prior = activeAgent.value;
  void agentService
    .status()
    .then((access) => {
      if (!disposed && activeAgent.value === prior) activeAgent.value = access ?? null;
    })
    .catch(() => {
      if (!disposed && prior) toast.info("命令行权限状态未能刷新，请在工作区管理中核对。");
    });
  try {
    defaultAppsPrompt.value = await systemService.defaultAppsPrompt();
  } catch {
    defaultAppsPrompt.value = false;
  }

  if (disposed) return;
  try {
    const { listen } = await import("@tauri-apps/api/event");
    trackListener(
      await listen("quicknote-agent-closed", () => {
        activeAgent.value = null;
      }),
    );
    trackListener(
      await listen("quicknote-workspace-changed", () => {
        scheduleWorkspaceRefresh();
      }),
    );
    trackListener(
      await listen("quicknote-workspace-switched", () => {
        void workspace.refreshAll();
      }),
    );
    trackListener(
      await listen<string>("quicknote-window-error", (event) => {
        toast.error(event.payload);
      }),
    );
    trackListener(
      await listen("quicknote-open-sync", () => {
        if (finishTableEdit()) void router.push("/sync");
      }),
    );
    trackListener(
      await listen<string>("quicknote-sync-flush-failed", (event) => {
        toast.error(event.payload);
      }),
    );
  } catch {
    // 浏览器预览环境没有 Tauri 窗口 API。
  }
});

onBeforeUnmount(() => {
  disposed = true;
  compactMedia?.removeEventListener("change", onCompactLayout);
  for (const unlisten of unlisteners) unlisten();
  unlisteners.length = 0;
  window.removeEventListener("keydown", onKeydown, true);
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
});

function onKeydown(event: KeyboardEvent) {
  if (
    windowQuitGeneration.value !== null ||
    session.exitLocked ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    !(event.ctrlKey || event.metaKey)
  )
    return;

  const key = event.key.toLowerCase();
  if (quickOpenTarget.value && key === "p" && !event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) void closeQuickOpen();
    return;
  }
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;

  if (immersive.value && event.shiftKey && ["1", "2", "3", "l", "f"].includes(key))
    editorPane.value?.exitImmersion();
  if (key === "p" && event.shiftKey) {
    if (document.querySelector('dialog[open], [role="menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !switchingWorkspace.value && !openingFolder.value) {
      if (!editorPane.value?.showPalette()) globalCommandsOpen.value = true;
    }
    return;
  }
  if (key === "t" && event.shiftKey) {
    if (document.querySelector('dialog[open], [role="menu"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void editorPane.value?.reopenClosedTab();
    return;
  }
  if (key === "l" && event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) toggleSidebar();
  }
  if (key === "p" && !event.shiftKey && workspace.configured) {
    event.preventDefault();
    if (!event.repeat) openQuickOpen();
  }
  if (key === "f" && event.shiftKey && workspace.configured) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void showWorkspaceSearch();
    return;
  }
  if (key === "s" && event.shiftKey && session.path && !session.loading && editorPane.value) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) editorPane.value.openSaveAs();
    return;
  }
  if (
    (key === "f" || key === "h") &&
    !event.shiftKey &&
    !(
      event.target instanceof Element &&
      event.target.closest("input, textarea, select, [contenteditable]")
    ) &&
    session.path &&
    !session.loading &&
    editorPane.value
  ) {
    event.preventDefault();
    if (!event.repeat) void showDocumentSearch(key === "h");
  }
  if ((event.code === "Digit1" || key === "1") && event.shiftKey && session.path) {
    event.preventDefault();
    if (!event.repeat) toggleOutline();
  }
  if (event.shiftKey && workspace.configured) {
    const articles = event.code === "Digit2" || key === "2";
    const folders = event.code === "Digit3" || key === "3";
    if (articles || folders) {
      if (document.querySelector('dialog[open], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        if (articles) void showArticles();
        else void showFolders();
      }
      return;
    }
  }
  if (key === "n" && !event.shiftKey && workspace.configured) {
    event.preventDefault();
    if (!event.repeat) createNote();
  }
}

function openQuickOpen() {
  const workspaceId = workspace.currentWorkspaceId;
  const root = workspace.root;
  if (
    !workspaceId ||
    !root ||
    !workspace.configured ||
    quickOpenTarget.value ||
    session.exitLocked ||
    switchingWorkspace.value ||
    openingFolder.value
  )
    return;
  quickOpenFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Capture native table selection before flushing a draft or moving focus into the dialog.
  const editorHidden = compactLayout.value && visibleCompactPane.value !== "editor";
  const navigation = editorPane.value?.prepareHeadingNavigation(editorHidden) ?? null;
  if (!finishTableEdit()) {
    quickOpenFocus = null;
    return;
  }
  quickHeadingNavigation.value = navigation;
  quickOpenTarget.value = { workspaceId, root };
}

async function closeQuickOpen() {
  if (quickOpening.value) return;
  const navigation = quickHeadingNavigation.value;
  quickOpenTarget.value = null;
  quickHeadingNavigation.value = null;
  const restoreFocus = quickOpenFocus;
  quickOpenFocus = null;
  await nextTick();
  if (quickOpenTarget.value || navigation?.restoreFocus()) return;
  if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
  else void editorPane.value?.focus();
}

async function jumpToQuickHeading(heading: QuickOpenHeading | EditorLineTarget) {
  const target = quickOpenTarget.value;
  const navigation = quickHeadingNavigation.value;
  if (!target || !navigation || quickOpening.value || session.exitLocked) return;
  if (
    "position" in heading &&
    !quickOpenHeadings.value?.some(({ position }) => position === heading.position)
  )
    return;
  if (compactLayout.value && visibleCompactPane.value !== "editor") {
    compactPane.value = "editor";
    await nextTick();
  }
  if (quickOpenTarget.value !== target || quickHeadingNavigation.value !== navigation) return;
  if (!("position" in heading ? navigation.jump(heading.position) : navigation.jumpLine(heading))) {
    toast.info("当前笔记已变化，请重新打开快速定位");
    void closeQuickOpen();
    return;
  }
  quickOpenTarget.value = null;
  quickHeadingNavigation.value = null;
  quickOpenFocus = null;
}

async function openQuickNote(relativePath: string, match?: SearchHit["contentMatch"]) {
  const target = quickOpenTarget.value;
  const sameWorkspace = () =>
    target?.workspaceId === workspace.currentWorkspaceId && target.root === workspace.root;
  if (
    !target ||
    !sameWorkspace() ||
    quickOpening.value ||
    session.loading ||
    session.exitLocked ||
    !workspace.notes.some((note) => note.relativePath === relativePath) ||
    !finishTableEdit()
  )
    return;
  quickOpening.value = true;
  try {
    const opened = await session.open(relativePath, target.workspaceId);
    if (quickOpenTarget.value !== target || !sameWorkspace()) return;
    if (!opened) {
      toast.error(session.saveError?.message ?? "无法打开目标笔记");
      return;
    }
    if (
      session.path !== relativePath ||
      session.workspaceId !== target.workspaceId ||
      session.workspaceRoot !== target.root ||
      session.loading ||
      session.exitLocked
    )
      return;
    workspace.followNote(relativePath);
    quickOpenTarget.value = null;
    quickHeadingNavigation.value = null;
    quickOpenFocus = null;
    if (compactLayout.value) {
      compactPane.value = "editor";
      await nextTick();
    }
    await editorPane.value?.focus();
    if (
      match &&
      sameWorkspace() &&
      session.path === relativePath &&
      !editorPane.value?.revealSearchMatch(match)
    )
      toast.info("匹配位置已变化，请重新搜索");
  } catch (error) {
    if (quickOpenTarget.value === target && sameWorkspace()) {
      toast.error(normalizeApiError(error).message);
    }
  } finally {
    quickOpening.value = false;
  }
}

function toggleSidebar() {
  if (compactLayout.value) {
    if (visibleCompactPane.value === "navigation") {
      if (session.path) showCompactEditor();
      else showCompactNotes();
    } else showCompactNavigation();
    return;
  }
  const showOutline = leftOutline.value;
  if (showOutline) outlineOpen.value = false;
  if (!showOutline || !app.sidebarCollapsed) void app.toggleSidebar();
}

function toggleOutline() {
  if (!session.path || session.exitLocked || !finishTableEdit()) return;
  if (compactLayout.value) {
    if (visibleCompactPane.value !== "navigation") {
      outlineOpen.value = true;
      showCompactNavigation();
    } else {
      outlineOpen.value = !outlineOpen.value;
      if (!outlineOpen.value) showCompactEditor();
      else void sidebar.value?.focusOutline();
    }
    return;
  }
  outlineOpen.value = !outlineOpen.value;
}

function onCompactLayout(event: MediaQueryListEvent) {
  compactLayout.value = event.matches;
  if (event.matches) compactPane.value = "editor";
}

function selectCompactPane(pane: typeof compactPane.value) {
  if (visibleCompactPane.value === "editor" && pane !== "editor" && !finishTableEdit())
    return false;
  compactPane.value = pane;
  return true;
}

function showCompactEditor() {
  if (compactLayout.value) compactPane.value = "editor";
  const key = session.editorDocumentKey;
  void nextTick(() => {
    if (
      key === session.editorDocumentKey &&
      !session.exitLocked &&
      !document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')
    )
      void editorPane.value?.focus();
  });
}

async function focusCreatedTemplate({
  path,
  workspaceId,
  root,
  markdown,
  cursor,
}: CreatedFromTemplate) {
  const current = () =>
    workspace.currentWorkspaceId === workspaceId &&
    workspace.root === root &&
    session.workspaceId === workspaceId &&
    session.workspaceRoot === root &&
    session.path === path &&
    !session.loading &&
    !session.exitLocked;
  if (!current()) return;
  compactPane.value = "editor";
  await nextTick();
  if (current()) editorPane.value?.focusTemplateCursor(cursor, markdown);
}

async function focusScreenshot(
  match: NonNullable<SearchHit["contentMatch"]>,
  path: string,
  id: string,
  root: string,
) {
  await nextTick();
  if (
    id !== workspace.currentWorkspaceId ||
    id !== session.workspaceId ||
    root !== workspace.root ||
    root !== session.workspaceRoot ||
    path !== session.path ||
    session.loading ||
    session.exitLocked
  )
    return;
  if (!editorPane.value?.revealSearchMatch(match)) toast.info("图片引用已变化，请重新搜索");
}

async function focusSearchResult(
  hit: SearchHit,
  workspaceId: string,
  root: string,
  generation: number,
) {
  await nextTick();
  if (
    workspace.viewMode !== "search" ||
    workspace.searchGeneration !== generation ||
    workspace.currentWorkspaceId !== workspaceId ||
    workspace.root !== root ||
    session.workspaceId !== workspaceId ||
    session.workspaceRoot !== root ||
    session.path !== hit.relativePath ||
    session.loading ||
    session.exitLocked
  )
    return;
  const editor = editorPane.value;
  if (!editor) return;
  if (hit.contentMatch) {
    if (editor.revealSearchMatch(hit.contentMatch)) return;
    toast.info("正文匹配位置已变化，可按 Ctrl+F 重新定位");
  }
  void editor.focus();
}

function showCompactNavigation() {
  if (!selectCompactPane("navigation")) return;
  if (revealOutline.value) void sidebar.value?.focusOutline();
  else void sidebar.value?.focusFileTree();
}

function showCompactNotes() {
  if (compactLayout.value && selectCompactPane("notes")) void noteList.value?.focusArticleList();
}

function toggleNoteList() {
  if (listRevealed.value) {
    listRevealed.value = false;
    return;
  }
  void app.toggleNoteList();
}

function revealNoteList() {
  if (compactLayout.value) showCompactNotes();
  else if (app.noteListCollapsed) listRevealed.value = true;
}

function selectTreeFolder() {
  listRevealed.value = false;
  showCompactNotes();
}

async function showWorkspaceSearch() {
  if (compactLayout.value) {
    if (!selectCompactPane("notes")) return;
    await nextTick();
  } else if (noteListCollapsed.value) listRevealed.value = true;
  await noteList.value?.focusSearch();
}

async function showDocumentSearch(replace: boolean) {
  if (compactLayout.value && visibleCompactPane.value !== "editor") {
    const key = outlineDocumentKey.value;
    compactPane.value = "editor";
    await nextTick();
    if (key !== outlineDocumentKey.value || session.exitLocked) return;
  }
  editorPane.value?.openSearch(replace);
}

async function showArticles() {
  if (switchingWorkspace.value || openingFolder.value || !finishTableEdit()) return;
  if (!rightOutline.value) outlineOpen.value = false;
  compactPane.value = "notes";
  if (noteListCollapsed.value) listRevealed.value = true;
  if (workspace.viewMode === "trash" || workspace.viewMode === "recovery") {
    workspace.selectFolder(workspace.selectedFolder);
  }
  await noteList.value?.focusArticleList();
}

async function showFolders() {
  if (switchingWorkspace.value || openingFolder.value || !finishTableEdit()) return;
  if (!rightOutline.value) outlineOpen.value = false;
  compactPane.value = "navigation";
  if (app.sidebarCollapsed && !compactLayout.value) void app.toggleSidebar();
  await sidebar.value?.focusFileTree();
}

async function jumpToOutlineHeading(index: number) {
  if (!session.path || session.loading || session.exitLocked || !finishTableEdit()) return;
  const heading = outline.value?.[index];
  const documentKey = outlineDocumentKey.value;
  if (compactLayout.value) {
    compactPane.value = "editor";
    await nextTick();
    if (documentKey !== outlineDocumentKey.value || session.exitLocked) return;
  }
  if (heading) editorPane.value?.jumpToHeading(heading.position);
}

function moveOutlineSection(request: OutlineSectionMove, markdown: string, documentKey: string) {
  if (!outline.value || documentKey !== outlineDocumentKey.value || markdown !== session.content) {
    toast.info("文档内容已变化，请重新选择要移动的章节。");
    return;
  }
  const result = editorPane.value?.moveOutlineSection(request, markdown, documentKey);
  if (result?.status === "ok") return;
  if (result?.status === "links-changed") {
    toast.info("移动会改变现有章节链接的目标，请先区分重名标题或锚点。");
  } else if (result?.status === "would-change-markdown") {
    toast.info("移动会改变正文的 Markdown 结构，请检查两个章节边界处的格式。");
  } else if (!result || result.status === "stale") {
    toast.info("文档内容已变化或仍在编辑，请完成当前输入后重试。");
  }
}

function onOutlinePosition(location: {
  position: number;
  path: string;
  workspaceId: string | null;
  workspaceRoot: string | null;
}) {
  if (
    outlineDocumentKey.value &&
    location.path === session.path &&
    location.workspaceId === session.workspaceId &&
    location.workspaceRoot === session.workspaceRoot
  ) {
    outlineOffset.value = location.position;
  }
}

function createNote(parent?: string) {
  if (switchingWorkspace.value || openingFolder.value || openingTreeNote.value) return;
  const active =
    session.path &&
    session.workspaceId === workspace.currentWorkspaceId &&
    session.workspaceRoot === workspace.root
      ? session.path.split("/").slice(0, -1).join("/")
      : undefined;
  void noteList.value?.promptCreate(parent ?? active);
}

async function locateNote(path: string) {
  if (!workspace.notes.some((item) => item.relativePath === path) || !finishTableEdit()) return;
  if (!rightOutline.value) outlineOpen.value = false;
  if (compactLayout.value) compactPane.value = "navigation";
  else if (app.sidebarCollapsed) void app.toggleSidebar();
  await sidebar.value?.locateNote(path, true);
}

async function openWorkspaceTool(
  path:
    "/wiki" | "/ai" | "/settings" | "/sync" | "/workspaces?tab=import" | "/workspaces?tab=agent",
) {
  if (!finishTableEdit()) return;
  if (!(await session.flushUntilClean())) {
    toast.error(session.saveError?.message ?? "请先保存当前笔记");
    return;
  }
  await router.push(path);
}
</script>

<template>
  <div class="app-shell" :class="{ immersive }" :inert="!!vaultTarget">
    <header v-if="!firstSteps" class="topbar">
      <div class="brand">
        <span class="brand-mark">Q</span>
        <span class="brand-name">QuickNote</span>
      </div>

      <button
        class="icon-btn"
        :title="
          compactLayout
            ? '切换导航（Ctrl+Shift+L）'
            : sidebarCollapsed
              ? '展开侧栏（Ctrl+Shift+L）'
              : '收起侧栏（Ctrl+Shift+L）'
        "
        @click="toggleSidebar"
      >
        <AppIcon name="panel" />
      </button>
      <button
        v-if="!compactLayout && workspace.configured"
        class="btn btn-ghost note-list-toggle"
        type="button"
        aria-controls="note-list"
        :aria-expanded="!noteListCollapsed"
        :aria-label="noteListCollapsed ? '展开笔记列表' : '收起笔记列表'"
        :title="noteListCollapsed ? '展开笔记列表（Ctrl+Shift+2）' : '收起笔记列表'"
        @click="toggleNoteList"
      >
        <AppIcon name="list" :size="16" />
        笔记列表
      </button>

      <button
        type="button"
        v-if="returningFromAI"
        class="btn btn-ghost"
        @click="openWorkspaceTool('/ai')"
      >
        <AppIcon name="back" :size="14" />返回问答
      </button>
      <div class="topbar-spacer" />

      <button
        class="btn btn-ghost quick-open-trigger"
        type="button"
        :disabled="!workspace.configured || switchingWorkspace || openingFolder"
        aria-label="快速打开笔记"
        title="快速打开笔记（Ctrl+P）"
        @click="openQuickOpen"
      >
        <AppIcon name="search" />
        <span>快速打开</span>
        <kbd>Ctrl+P</kbd>
      </button>
      <ActionMenu
        label="工具"
        :disabled="switchingWorkspace || openingFolder || session.exitLocked"
      >
        <button
          type="button"
          role="menuitem"
          :disabled="!workspace.configured || applyingView"
          @click="showViews"
        >
          <AppIcon name="panel" :size="15" />项目视图
        </button>
        <button type="button" role="menuitem" @click="openWorkspaceTool('/workspaces?tab=import')">
          <AppIcon name="folder-open" :size="15" />导入 Obsidian 库
        </button>
        <button type="button" role="menuitem" title="打开 Wiki" @click="openWorkspaceTool('/wiki')">
          <AppIcon name="file" :size="15" />Wiki 知识库
        </button>
        <button type="button" role="menuitem" @click="openWorkspaceTool('/workspaces?tab=agent')">
          <AppIcon name="lock" :size="15" />命令行授权
        </button>
        <button type="button" role="menuitem" title="打开 AI" @click="openWorkspaceTool('/ai')">
          <AppIcon name="sparkles" :size="15" />AI 助手
        </button>
      </ActionMenu>
      <button
        class="btn btn-primary create-note"
        :disabled="!workspace.configured || switchingWorkspace || openingFolder"
        title="新建 Markdown 笔记"
        @click="createNote()"
      >
        <AppIcon name="file-plus" :size="16" />
        新建
      </button>
    </header>

    <div v-if="visibleWorkspaceError" class="app-error">
      <div class="app-error-message" role="alert">
        <AppIcon name="alert" />
        <span>{{ visibleWorkspaceError.message }}</span>
        <code>{{ visibleWorkspaceError.code }}</code>
      </div>
      <div class="app-error-actions">
        <button
          v-if="visibleWorkspaceError.retryable"
          class="btn btn-ghost"
          type="button"
          @click="workspace.refreshAll()"
        >
          重试
        </button>
        <button
          class="btn btn-ghost"
          type="button"
          @click="dismissedWorkspaceError = visibleWorkspaceError"
        >
          关闭
        </button>
      </div>
    </div>

    <div v-if="defaultAppsPrompt && !firstSteps" class="app-notice">
      <AppIcon name="alert" />
      <span>将 QuickNote 设为 .md / .markdown 的打开方式？</span>
      <button class="btn" @click="openDefaultApps">打开系统设置</button>
      <button class="btn btn-ghost" @click="dismissDefaultApps">不再提示</button>
    </div>

    <nav v-if="compactLayout && !firstSteps" class="compact-panes" aria-label="窄窗口面板">
      <button
        class="btn btn-ghost"
        type="button"
        aria-controls="note-navigation"
        :aria-pressed="visibleCompactPane === 'navigation'"
        @click="showCompactNavigation"
      >
        导航
      </button>
      <button
        class="btn btn-ghost"
        type="button"
        aria-controls="note-list"
        :aria-pressed="visibleCompactPane === 'notes'"
        @click="showCompactNotes"
      >
        笔记
      </button>
      <button
        class="btn btn-ghost"
        type="button"
        aria-controls="note-editor"
        :aria-pressed="visibleCompactPane === 'editor'"
        :disabled="!session.path"
        @click="showCompactEditor"
      >
        正文
      </button>
    </nav>
    <FirstSteps
      v-if="firstSteps"
      :busy="openingFolder || switchingWorkspace || session.exitLocked"
      @choose="openFolder"
    />
    <div
      v-else
      class="main-grid"
      :class="{
        'sidebar-collapsed': sidebarCollapsed,
        'note-list-collapsed': noteListCollapsed,
        'compact-layout': compactLayout,
      }"
      :data-compact-pane="visibleCompactPane"
      :style="panels.style"
    >
      <SidebarNav
        id="note-navigation"
        ref="sidebar"
        v-model:outline-display-mode="session.outlineDisplayMode"
        :collapsed="sidebarCollapsed"
        :folder-busy="openingFolder || switchingWorkspace || openingTreeNote || session.exitLocked"
        :outline="outline"
        :outline-target="rightOutline ? outlineTarget : null"
        @close-outline="outlineOpen = false"
        :active-outline-position="activeOutlinePosition"
        :outline-document-key="outlineDocumentKey"
        :outline-collapsed-by-document="session.outlineCollapsedByDocument"
        :outline-markdown="outline ? session.content : undefined"
        :outline-section-siblings="outlineSiblings"
        @show-folders="showFolders"
        @open-folder="openFolder"
        @change-folder="onWorkspaceChange"
        @open-note="openTreeNote"
        @insert-link="editorPane?.insertTreeLink($event)"
        @new-note="createNote"
        @note-action="(event, note) => noteList?.handleNoteAction(event, note)"
        @organize="(request) => noteList?.organizeRequest(request)"
        @show-tasks="showTasks"
        @open-vault="openVault"
        @open-attachments="showAttachments"
        @open-daily="daily?.openToday()"
        @daily-settings="daily?.settings()"
        @show-note-list="revealNoteList"
        @select-folder="selectTreeFolder"
        @jump-to-heading="jumpToOutlineHeading"
        @outline-focus-origin="editorPane?.rememberOutlineOrigin($event)"
        @move-outline-section="moveOutlineSection"
      />
      <NoteListPane
        v-show="!noteListCollapsed"
        :rows-hidden="noteListCollapsed || (compactLayout && visibleCompactPane !== 'notes')"
        id="note-list"
        ref="noteList"
        @opened-note="showCompactEditor"
        @locate="locateNote"
        @duplicate="editorPane?.openSaveAs()"
        @history="editorPane?.showHistory()"
        @opened-from-search="focusSearchResult"
        @opened-screenshot="focusScreenshot"
        @created-from-template="focusCreatedTemplate"
      />
      <EditorPane
        id="note-editor"
        ref="editorPane"
        :outline-open="revealOutline"
        :commands="commands"
        @first-note="createNote()"
        @toggle-outline="toggleOutline"
        @reading-change="reading = $event"
        @tab-action="(path, id, action) => noteList?.tabAction(path, id, action)"
        @immersion-change="immersive = $event"
        @locate="locateNote"
        :track-outline="
          outlineDocumentKey !== null &&
          (compactLayout ? visibleCompactPane === 'editor' : revealOutline)
        "
        @outline-position="onOutlinePosition"
        @statistics="updateWritingStatistics"
      />
      <aside
        v-show="rightOutline"
        ref="outlineTarget"
        class="outline-dock"
        aria-label="当前文档大纲"
      />
      <PanelDivider
        v-if="!compactLayout && !sidebarCollapsed"
        label="导航栏宽度"
        :size="panels.sidebar"
        :max="panels.sidebarMax"
        :min="180"
        :offset="panels.sidebar"
        @resize="resize('sidebar', $event)"
      />
      <PanelDivider
        v-if="!compactLayout && !noteListCollapsed"
        label="笔记列表宽度"
        :size="panels.list"
        :max="panels.listMax"
        :min="222"
        :offset="panels.sidebar + panels.list"
        @resize="resize('list', $event)"
      />
    </div>

    <footer v-if="!firstSteps" class="statusbar">
      <span class="status-item status-workspace">
        <span class="status-dot" :class="{ ok: workspace.configured }" />
        {{ workspace.configured ? "本地文件夹" : "未选择文件夹" }}
      </span>
      <span class="status-item status-note-count">{{ workspace.notes.length }} 篇笔记</span>
      <span v-if="session.path" class="status-item save-badge">
        <span class="save-dot" :class="session.saveState" />
        {{ saveLabel }}
      </span>
      <WritingStatisticsButton
        v-if="writingStatistics"
        :key="outlineDocumentKey ?? undefined"
        v-model="session.writingStatisticsMetric"
        :statistics="writingStatistics"
      />
      <span class="status-spacer">
        <span
          v-if="workspace.selectedPath"
          class="mono status-path"
          :title="workspace.selectedPath"
        >
          {{ workspace.selectedPath }}
        </span>
      </span>
      <LocalSyncBadge
        v-if="workspace.configured"
        @click.capture="!finishTableEdit() && $event.preventDefault()"
      />
      <WindowZoomIndicator />
      <button
        v-if="activeAgent && activeAgent.workspaceId === workspace.currentWorkspaceId"
        type="button"
        class="agent-badge"
        :title="'查看或撤销命令行授权 · ' + (activeAgent.folder || '整个工作区')"
        @click="openWorkspaceTool('/workspaces?tab=agent')"
      >
        CLI {{ activeAgent.allowCreate ? "可新建" : "只读" }}
      </button>
      <span v-else class="status-item status-version">v{{ app.version }}</span>
    </footer>
    <ProjectViews v-if="showingViews" @close="showingViews = false" @apply="openProjectView" />
    <AttachmentManager
      v-if="attachments"
      :workspace-id="attachments.id"
      :root="attachments.root"
      @close="attachments = null"
      @open="openAttachmentNote"
    />
    <VaultDialog
      v-if="vaultTarget"
      :workspace-id="vaultTarget.id"
      :root="vaultTarget.root"
      @close="vaultTarget = null"
    />
    <WorkspaceTasksDialog
      v-if="taskTarget"
      :target="taskTarget"
      :finish-editing="finishTableEdit"
      @close="taskTarget = null"
      @reveal="revealWorkflowNote"
    />
    <DailyNoteActions ref="daily" :finish-editing="finishTableEdit" @reveal="revealWorkflowNote" />
    <EditorCommandPalette
      v-if="globalCommandsOpen"
      global-only
      :items="commands"
      @select="runGlobalCommand"
      @close="globalCommandsOpen = false"
    />
    <QuickOpenDialog
      :key="workspace.currentWorkspaceId ?? ''"
      :commands="commands"
      :line-count="quickHeadingNavigation?.lineCount"
      @select-match="openQuickNote"
      @select-line="jumpToQuickHeading"
      @select-command="runGlobalCommand"
      :open="quickOpenTarget !== null"
      :busy="quickOpening"
      :notes="quickOpenNotes"
      :preview-target="quickOpenTarget"
      :read-draft="quickOpenDraft"
      :headings="quickOpenHeadings"
      @select="openQuickNote"
      @select-heading="jumpToQuickHeading"
      @close="closeQuickOpen"
    />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  flex-direction: column;
  background: var(--color-bg);
}

.app-shell.immersive > :is(.topbar, .statusbar, .compact-panes, .app-notice),
.app-shell.immersive .main-grid > :not(#note-editor) {
  display: none;
}
.app-shell.immersive .main-grid {
  grid-template-columns: minmax(0, 1fr);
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

/* 顶栏按钮不换行、不被压缩，窄窗口下优先隐藏冗余信息。 */
.topbar .btn,
.topbar .icon-btn {
  flex-shrink: 0;
  white-space: nowrap;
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
  color: var(--color-on-accent);
  font-size: 13px;
  font-weight: 700;
}

.brand-name {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.topbar-spacer {
  flex: 1;
}

.create-note :deep(svg) {
  width: 16px;
  height: 16px;
}

.note-list-toggle[aria-expanded="true"] {
  color: var(--color-text);
}

.note-list-toggle {
  color: var(--color-text-muted);
  padding-inline: 7px;
}

.quick-open-trigger {
  padding: 5px 9px;
  color: var(--color-text-muted);
  background: var(--color-surface-muted);
  min-width: clamp(150px, 16vw, 238px);
}

.quick-open-trigger kbd {
  margin-left: auto;
  font-size: 11px;
  font-family: var(--font-ui);
  color: var(--color-text-muted);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  border-radius: 4px;
  padding: 0 4px;
}

.create-note {
  min-height: 32px;
  padding: 5px 12px;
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
  flex-shrink: 0;
}

.app-error-message,
.app-error-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.app-error-message {
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}

.app-error-actions {
  flex-shrink: 0;
  margin-left: auto;
}

.app-error code {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgb(0 0 0 / 6%);
  font-size: 11px;
}

.app-error .btn {
  color: var(--color-danger);
}

.app-notice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 12px;
}

.app-notice :deep(svg) {
  width: 15px;
  height: 15px;
}

.app-notice .btn {
  margin-left: auto;
}

.app-notice .btn + .btn {
  margin-left: 0;
}

.main-grid {
  position: relative;
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: var(--sidebar-width) var(--list-width) minmax(0, 1fr) var(--outline-width);
}

.main-grid.note-list-collapsed {
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr) var(--outline-width);
}

.outline-dock {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--color-surface-muted);
  border-left: 1px solid var(--color-border);
  padding: 12px;
}

.compact-panes {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-1);
  padding: 2px var(--space-3);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.compact-panes .btn {
  min-height: 26px;
  padding-block: 2px;
}

.compact-panes [aria-pressed="true"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.main-grid.compact-layout {
  grid-template-columns: minmax(0, 1fr);
}

.compact-layout[data-compact-pane="navigation"] > :not(#note-navigation),
.compact-layout[data-compact-pane="notes"] > :not(#note-list),
.compact-layout[data-compact-pane="editor"] > :not(#note-editor) {
  display: none;
}

.statusbar {
  display: flex;
  align-items: center;
  white-space: nowrap;
  gap: var(--space-3);
  height: 28px;
  flex-shrink: 0;
  padding: 0 var(--space-3);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 12px;
}

.agent-badge {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  border: 0;
  border-radius: 4px;
  font: inherit;
  cursor: pointer;
  padding: 1px 5px;
  white-space: nowrap;
}
.status-item {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.statusbar :deep(.writing-statistics) {
  flex-shrink: 1;
  min-width: 0;
}

.statusbar :deep(.writing-statistics-trigger) {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-path {
  display: block;
  overflow: hidden;
  max-width: 360px;
  text-overflow: ellipsis;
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
  min-width: 0;
}

@media (max-width: 1024px) {
  .brand-name {
    display: none;
  }

  .status-path {
    max-width: 220px;
  }
}

@media (max-width: 700px) {
  .topbar {
    height: 40px;
    overflow-x: auto;
    scrollbar-width: thin;
  }

  .quick-open-trigger span,
  .quick-open-trigger kbd {
    display: none;
  }

  .quick-open-trigger {
    min-width: 30px;
    padding-inline: 7px;
    background: transparent;
  }

  .statusbar {
    gap: var(--space-2);
  }

  .status-path,
  .status-version {
    display: none;
  }

  .compact-layout :deep(.sidebar) {
    overflow-y: auto;
  }

  .compact-layout :deep(.sidebar-section),
  .compact-layout :deep(.document-outline) {
    flex: 1 0 auto;
  }
}

@media (max-width: 540px) {
  .statusbar {
    gap: var(--space-1);
    padding-inline: var(--space-2);
  }

  .status-workspace,
  .status-note-count {
    display: none;
  }
}

@media (max-height: 240px) {
  .app-shell:has([data-compact-pane="editor"] .editor-notices) > .topbar {
    display: none;
  }
}

@media (max-width: 700px) and (max-height: 340px) {
  .app-notice {
    display: none;
  }

  .statusbar {
    height: 22px;
  }
}
</style>

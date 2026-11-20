import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { searchService } from "@/services/search.service";
import { workspaceService } from "@/services/workspace.service";
import { ApiError, normalizeApiError } from "@/services/ipc";
import type {
  NoteDocument,
  NoteSummary,
  RecoveryDraft,
  SearchHit,
  TrashItem,
  WorkspaceInspection,
  WorkspaceScan,
  WorkspaceStatus,
} from "@/types/api";

export type ViewMode = "folder" | "recent" | "pinned" | "trash" | "search" | "recovery";

export interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
}

export const useWorkspaceStore = defineStore("workspace", () => {
  const status = ref<WorkspaceStatus | null>(null);
  const notes = ref<NoteSummary[]>([]);
  const scan = ref<WorkspaceScan | null>(null);
  const trashItems = ref<TrashItem[]>([]);
  const recoveryDrafts = ref<RecoveryDraft[]>([]);
  const selectedPath = ref<string | null>(null);
  const viewMode = ref<ViewMode>("folder");
  const selectedFolder = ref<string | null>(null);
  const pendingInspection = ref<WorkspaceInspection | null>(null);
  const statusLoading = ref(false);
  const notesLoading = ref(false);
  const error = ref<ApiError | null>(null);

  const searchQuery = ref("");
  const searchHits = ref<SearchHit[]>([]);
  const searchPending = ref(false);
  const searchError = ref<ApiError | null>(null);
  let searchToken = 0;

  const configured = computed(() => status.value?.configured === true && status.value.exists);
  const root = computed(() => status.value?.root ?? null);
  const selectedSummary = computed(
    () => notes.value.find((note) => note.relativePath === selectedPath.value) ?? null,
  );

  const pinnedCount = computed(() => notes.value.filter((note) => note.pinned).length);

  /** 由扫描结果构建文件夹树。只包含真实存在的目录。 */
  const folderTree = computed<FolderNode[]>(() => {
    const directories = (scan.value?.entries ?? []).filter((entry) => entry.isDir);
    const nodes = new Map<string, FolderNode>();
    for (const entry of directories) {
      nodes.set(entry.relativePath, {
        path: entry.relativePath,
        name: entry.name,
        children: [],
      });
    }
    const roots: FolderNode[] = [];
    for (const entry of directories) {
      const node = nodes.get(entry.relativePath);
      if (!node) continue;
      const parentPath = entry.relativePath.includes("/")
        ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf("/"))
        : "";
      const parent = parentPath ? nodes.get(parentPath) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    const sortNodes = (items: FolderNode[]) => {
      items.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
      items.forEach((item) => sortNodes(item.children));
    };
    sortNodes(roots);
    return roots;
  });

  const recentNotes = computed(() => {
    return notes.value
      .filter((note) => note.lastOpenedAt)
      .slice()
      .sort((left, right) => (right.lastOpenedAt ?? "").localeCompare(left.lastOpenedAt ?? ""))
      .slice(0, 50);
  });

  const pinnedNotes = computed(() => notes.value.filter((note) => note.pinned));

  const folderNotes = computed(() => {
    const folder = selectedFolder.value;
    if (!folder) return notes.value;
    const prefix = `${folder}/`;
    return notes.value.filter((note) => note.relativePath.startsWith(prefix));
  });

  const visibleNotes = computed(() => {
    switch (viewMode.value) {
      case "recent":
        return recentNotes.value;
      case "pinned":
        return pinnedNotes.value;
      case "folder":
        return folderNotes.value;
      default:
        return [];
    }
  });

  const viewTitle = computed(() => {
    if (viewMode.value === "search") {
      return searchQuery.value ? `搜索“${searchQuery.value}”` : "搜索";
    }
    switch (viewMode.value) {
      case "recent":
        return "最近编辑";
      case "pinned":
        return "置顶笔记";
      case "trash":
        return "回收站";
      case "recovery":
        return "恢复中心";
      default:
        return selectedFolder.value
          ? (selectedFolder.value.split("/").pop() ?? selectedFolder.value)
          : "全部笔记";
    }
  });

  const viewSubtitle = computed(() => {
    switch (viewMode.value) {
      case "search":
        return searchPending.value
          ? "正在搜索…"
          : `${searchHits.value.length} 条匹配结果（标题与正文）`;
      case "trash":
        return `${trashItems.value.length} 条可恢复笔记`;
      case "recovery":
        return `${recoveryDrafts.value.length} 份未保存草稿`;
      case "recent":
        return `${recentNotes.value.length} 篇最近打开`;
      case "pinned":
        return `${pinnedNotes.value.length} 篇置顶`;
      default:
        return selectedFolder.value
          ? `${folderNotes.value.length} 篇 Markdown 笔记`
          : `${notes.value.length} 篇 Markdown 笔记`;
    }
  });

  function captureError(unknownError: unknown) {
    const apiError = normalizeApiError(unknownError);
    error.value = apiError;
    return apiError;
  }

  async function refreshStatus() {
    statusLoading.value = true;
    try {
      status.value = await workspaceService.getStatus();
      error.value = null;
    } catch (unknownError) {
      captureError(unknownError);
    } finally {
      statusLoading.value = false;
    }
  }

  async function refreshNotes() {
    if (!configured.value) {
      notes.value = [];
      return;
    }
    notesLoading.value = true;
    try {
      notes.value = await noteService.list();
      if (
        selectedPath.value &&
        !notes.value.some((note) => note.relativePath === selectedPath.value)
      ) {
        selectedPath.value = null;
      }
      error.value = null;
    } catch (unknownError) {
      notes.value = [];
      captureError(unknownError);
    } finally {
      notesLoading.value = false;
    }
  }

  async function refreshScan() {
    if (!configured.value) {
      scan.value = null;
      return;
    }
    try {
      scan.value = await workspaceService.scan();
    } catch (unknownError) {
      captureError(unknownError);
    }
  }

  async function refreshTrash() {
    if (!configured.value) {
      trashItems.value = [];
      return;
    }
    try {
      trashItems.value = await noteService.listTrash();
    } catch (unknownError) {
      trashItems.value = [];
      captureError(unknownError);
    }
  }

  async function refreshRecoveryDrafts() {
    if (!configured.value) {
      recoveryDrafts.value = [];
      return;
    }
    try {
      recoveryDrafts.value = await recoveryService.list();
    } catch {
      recoveryDrafts.value = [];
    }
  }

  async function refreshAll() {
    await refreshStatus();
    if (configured.value) {
      await Promise.all([refreshNotes(), refreshScan(), refreshTrash(), refreshRecoveryDrafts()]);
    } else {
      notes.value = [];
      scan.value = null;
      trashItems.value = [];
      recoveryDrafts.value = [];
      selectedPath.value = null;
      viewMode.value = "folder";
      selectedFolder.value = null;
    }
  }

  /** 原生目录选择后只得到预览，必须由用户确认才会切换工作区。 */
  async function chooseRoot(): Promise<boolean> {
    try {
      const inspection = await workspaceService.selectRoot();
      if (!inspection) return false;
      pendingInspection.value = inspection;
      error.value = null;
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  async function cancelPendingInspection() {
    pendingInspection.value = null;
  }

  async function confirmPendingInspection(): Promise<boolean> {
    const inspection = pendingInspection.value;
    if (!inspection) return false;
    try {
      status.value = await workspaceService.setRoot(inspection.path);
      pendingInspection.value = null;
      selectedPath.value = null;
      viewMode.value = "folder";
      selectedFolder.value = null;
      searchQuery.value = "";
      searchHits.value = [];
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  async function setRoot(path: string): Promise<boolean> {
    try {
      status.value = await workspaceService.setRoot(path);
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  function selectNote(relativePath: string) {
    selectedPath.value = relativePath;
  }

  function selectFolder(folder: string | null) {
    selectedFolder.value = folder;
    viewMode.value = "folder";
  }

  function setView(mode: ViewMode) {
    viewMode.value = mode;
    if (mode !== "folder") selectedFolder.value = null;
    if (mode === "trash") void refreshTrash();
    if (mode === "recovery") void refreshRecoveryDrafts();
    if (mode !== "search") {
      searchQuery.value = "";
      searchHits.value = [];
    }
  }

  async function runSearch(keyword: string): Promise<void> {
    const trimmed = keyword.trim();
    searchQuery.value = trimmed;
    if (!trimmed) {
      searchToken += 1;
      searchHits.value = [];
      searchPending.value = false;
      if (viewMode.value === "search") viewMode.value = "folder";
      return;
    }
    viewMode.value = "search";
    const token = ++searchToken;
    searchPending.value = true;
    searchError.value = null;
    try {
      const folder = selectedFolder.value;
      const hits = await searchService.query(trimmed, folder, 50);
      if (token !== searchToken) return;
      searchHits.value = hits;
    } catch (unknownError) {
      if (token !== searchToken) return;
      searchHits.value = [];
      searchError.value = normalizeApiError(unknownError);
    } finally {
      if (token === searchToken) searchPending.value = false;
    }
  }

  async function rebuildSearchIndex(): Promise<number> {
    const count = await searchService.rebuildIndex();
    if (searchQuery.value) await runSearch(searchQuery.value);
    return count;
  }

  async function createNote(parent: string | null, title: string): Promise<NoteDocument> {
    const document = await noteService.create({
      parentRelativePath: parent,
      title,
      content: `# ${title}\n\n`,
    });
    await Promise.all([refreshNotes(), refreshScan()]);
    selectedFolder.value = parent ?? "Inbox";
    viewMode.value = "folder";
    selectedPath.value = document.relativePath;
    return document;
  }

  async function renameNote(relativePath: string, newName: string): Promise<NoteDocument> {
    const document = await noteService.rename(relativePath, newName);
    if (selectedPath.value === relativePath) selectedPath.value = document.relativePath;
    await Promise.all([refreshNotes(), refreshScan()]);
    return document;
  }

  async function moveNote(
    relativePath: string,
    newParentRelativePath: string,
  ): Promise<NoteDocument> {
    const document = await noteService.move(relativePath, newParentRelativePath);
    if (selectedPath.value === relativePath) selectedPath.value = document.relativePath;
    await Promise.all([refreshNotes(), refreshScan()]);
    return document;
  }

  async function trashNote(relativePath: string): Promise<TrashItem> {
    const item = await noteService.trash(relativePath);
    if (selectedPath.value === relativePath) selectedPath.value = null;
    await Promise.all([refreshNotes(), refreshScan(), refreshTrash()]);
    return item;
  }

  async function restoreNote(trashId: string): Promise<NoteDocument> {
    const document = await noteService.restore(trashId);
    await Promise.all([refreshNotes(), refreshScan(), refreshTrash()]);
    selectedPath.value = document.relativePath;
    return document;
  }

  async function setPinned(relativePath: string, pinned: boolean): Promise<void> {
    await noteService.setPinned(relativePath, pinned);
    await refreshNotes();
  }

  async function deleteRecoveryDraft(relativePath: string): Promise<void> {
    await recoveryService.remove(relativePath);
    await refreshRecoveryDrafts();
  }

  function clearSelection() {
    selectedPath.value = null;
  }

  return {
    status,
    notes,
    scan,
    trashItems,
    recoveryDrafts,
    selectedPath,
    selectedSummary,
    viewMode,
    selectedFolder,
    pendingInspection,
    statusLoading,
    notesLoading,
    error,
    searchQuery,
    searchHits,
    searchPending,
    searchError,
    configured,
    root,
    pinnedCount,
    folderTree,
    recentNotes,
    pinnedNotes,
    folderNotes,
    visibleNotes,
    viewTitle,
    viewSubtitle,
    refreshStatus,
    refreshNotes,
    refreshScan,
    refreshTrash,
    refreshRecoveryDrafts,
    refreshAll,
    chooseRoot,
    cancelPendingInspection,
    confirmPendingInspection,
    setRoot,
    selectNote,
    selectFolder,
    setView,
    runSearch,
    rebuildSearchIndex,
    createNote,
    renameNote,
    moveNote,
    trashNote,
    restoreNote,
    setPinned,
    deleteRecoveryDraft,
    clearSelection,
  };
});

import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { noteService } from "@/services/note.service";
import { recoveryService } from "@/services/recovery.service";
import { searchKeyword, searchService } from "@/services/search.service";
import { workspaceService } from "@/services/workspace.service";
import { ApiError, normalizeApiError } from "@/services/ipc";
import type {
  NoteDocument,
  NoteSummary,
  RecoveryDraft,
  SearchHit,
  SearchOptions,
  TrashItem,
  WorkspaceDeletePreview,
  WorkspaceInspection,
  WorkspaceRecord,
  WorkspaceScan,
  WorkspaceStatus,
} from "@/types/api";

export type ViewMode = "folder" | "inbox" | "recent" | "pinned" | "trash" | "search" | "recovery";

export interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
}

export const useWorkspaceStore = defineStore("workspace", () => {
  const status = ref<WorkspaceStatus | null>(null);
  const workspaces = ref<WorkspaceRecord[]>([]);
  // Large IPC batches are snapshots. Replace them explicitly so rendering a
  // directory does not create reactive proxies for every file and entry.
  const notes = shallowRef<NoteSummary[]>([]);
  const scan = shallowRef<WorkspaceScan | null>(null);
  let scanToken = 0;
  let listToken = 0;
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
  const searchOptions = ref<SearchOptions>({
    caseSensitive: false,
    wholeWord: false,
    regexp: false,
  });
  const searchHits = ref<SearchHit[]>([]);
  const searchPending = ref(false);
  const morePending = ref(false);
  const hasMore = ref(false);
  let nextOffset = 0;
  const searchError = ref<ApiError | null>(null);
  const searchGeneration = ref(0);

  const configured = computed(() => status.value?.configured === true && status.value.exists);
  const root = computed(() => status.value?.root ?? null);
  /** 当前工作区的本机 UUID；所有带 `workspaceId` 的命令都使用它。 */
  const currentWorkspaceId = computed(() => status.value?.id ?? null);
  const currentWorkspaceName = computed(() => status.value?.name ?? null);
  const missingWorkspaces = computed(() =>
    workspaces.value.filter((item) => item.state !== "active"),
  );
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

  const inboxNotes = computed(() => notes.value.filter((n) => /^Inbox\//i.test(n.relativePath)));
  function recordOpened(relativePath: string, id: string | null, base: string | null) {
    if (!isCurrentWorkspace(id, base)) return;
    const index = notes.value.findIndex((n) => n.relativePath === relativePath);
    if (index < 0) return;
    const next = notes.value.slice();
    next[index] = { ...next[index]!, lastOpenedAt: new Date().toISOString() };
    notes.value = next;
  }

  const recentNotes = computed(() => {
    return notes.value
      .filter((note) => note.lastOpenedAt)
      .slice()
      .sort((left, right) => Date.parse(right.lastOpenedAt!) - Date.parse(left.lastOpenedAt!))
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
      case "inbox":
        return inboxNotes.value;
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
      case "inbox":
        return "收件箱待整理";
      case "recent":
        return "最近打开";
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
          : hasMore.value
            ? `已显示 ${searchHits.value.length} 条，仍有更多结果`
            : `${searchHits.value.length} 条匹配结果（标题与正文）`;
      case "trash":
        return `${trashItems.value.length} 条可恢复笔记`;
      case "recovery":
        return `${recoveryDrafts.value.length} 份未保存草稿`;
      case "inbox":
        return `${inboxNotes.value.length} 篇 · Inbox 及子目录`;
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

  function isCurrentWorkspace(workspaceId: string | null, workspaceRoot: string | null) {
    return currentWorkspaceId.value === workspaceId && root.value === workspaceRoot;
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

  async function refreshNotes(silent = false) {
    const request = ++listToken;
    if (!configured.value) {
      notes.value = [];
      notesLoading.value = false;
      return;
    }
    const workspaceId = currentWorkspaceId.value;
    const workspaceRoot = root.value;
    if (!silent) notesLoading.value = true;
    try {
      const result = await noteService.list(workspaceId);
      if (request !== listToken || !isCurrentWorkspace(workspaceId, workspaceRoot)) return;
      notes.value = result;
      if (
        !silent &&
        selectedPath.value &&
        !notes.value.some((note) => note.relativePath === selectedPath.value)
      ) {
        // The disk listing may arrive before the editor detects an external move.
        // Keep that editor mounted until the user resolves or closes its buffer.
        const missing = selectedPath.value;
        const { useNoteSessionStore } = await import("./note-session");
        if (request !== listToken || !isCurrentWorkspace(workspaceId, workspaceRoot)) return;
        const session = useNoteSessionStore();
        if (
          selectedPath.value === missing &&
          (session.path !== missing ||
            session.workspaceId !== workspaceId ||
            session.workspaceRoot !== workspaceRoot)
        )
          selectedPath.value = null;
      }
      if (!silent) error.value = null;
    } catch (unknownError) {
      if (silent || request !== listToken || !isCurrentWorkspace(workspaceId, workspaceRoot))
        return false;
      notes.value = [];
      captureError(unknownError);
    } finally {
      if (request === listToken && isCurrentWorkspace(workspaceId, workspaceRoot))
        notesLoading.value = false;
    }
    return true;
  }

  // The editor separately checks its revision. Do not clear its selection just
  // because another program renamed or removed the underlying file.
  async function pollListing() {
    const id = currentWorkspaceId.value,
      base = root.value;
    if (!configured.value || !id || !base || notesLoading.value || statusLoading.value) return;
    const token = scanToken;
    const before = scan.value;
    try {
      const result = await workspaceService.scan(id);
      const current = () =>
        isCurrentWorkspace(id, base) && token === scanToken && before === scan.value;
      if (!current() || notesLoading.value || result.truncated || result.warnings.length) return;
      if (
        before &&
        before.entries.length === result.entries.length &&
        before.entries.every((entry, index) => {
          const next = result.entries[index];
          return (
            entry.relativePath === next?.relativePath &&
            entry.isDir === next.isDir &&
            entry.size === next.size &&
            entry.modifiedAt === next.modifiedAt
          );
        })
      )
        return;
      if ((await refreshNotes(true)) && current()) {
        scan.value = result;
        if (
          selectedFolder.value &&
          !result.entries.some(
            (entry) => entry.isDir && entry.relativePath === selectedFolder.value,
          )
        )
          selectedFolder.value = null;
        if (viewMode.value === "search" && searchQuery.value) void runSearch(searchQuery.value);
      }
    } catch {
      /* Retry on the next visible focus or interval. Never blank the editor on failure. */
    }
  }

  async function refreshScan() {
    const token = ++scanToken;
    if (!configured.value) {
      scan.value = null;
      return;
    }
    const workspaceId = currentWorkspaceId.value;
    const workspaceRoot = root.value;
    try {
      const result = await workspaceService.scan(workspaceId);
      if (token === scanToken && isCurrentWorkspace(workspaceId, workspaceRoot))
        scan.value = result;
    } catch (unknownError) {
      if (token === scanToken && isCurrentWorkspace(workspaceId, workspaceRoot)) {
        captureError(unknownError);
      }
    }
  }

  async function refreshTrash() {
    if (!configured.value) {
      trashItems.value = [];
      return;
    }
    try {
      trashItems.value = await noteService.listTrash(currentWorkspaceId.value);
    } catch (unknownError) {
      trashItems.value = [];
      captureError(unknownError);
    }
  }

  let draftListToken = 0;
  async function refreshRecoveryDrafts() {
    if (!configured.value) {
      recoveryDrafts.value = [];
      return;
    }
    const id = currentWorkspaceId.value;
    const base = root.value;
    const request = ++draftListToken;
    try {
      const drafts = await recoveryService.list(id);
      if (request === draftListToken && isCurrentWorkspace(id, base)) recoveryDrafts.value = drafts;
    } catch (error) {
      if (request === draftListToken && isCurrentWorkspace(id, base)) captureError(error);
    }
  }

  async function refreshAll() {
    await refreshStatus();
    await refreshWorkspaces();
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

  /** 读取本机工作区注册表；离线工作区以 Missing 状态保留。 */
  async function refreshWorkspaces() {
    try {
      workspaces.value = await workspaceService.list();
    } catch (unknownError) {
      captureError(unknownError);
    }
  }

  /** 切换/注册/重定位前的统一保存流程。 */
  async function flushBeforeWorkspaceChange(label: string) {
    const { useNoteSessionStore } = await import("./note-session");
    const session = useNoteSessionStore();
    // 保存期间的新输入也要落盘，否则切换会丢失这段内容。
    const saved = await session.flushUntilClean();
    if (!saved) {
      error.value = new ApiError({
        code: "UNSAVED_CHANGES",
        message: `存在未保存内容，已取消${label}`,
        retryable: false,
      });
      return null;
    }
    return session;
  }

  /**
   * 工作区切换命令返回后再次刷盘：切换等待期间的输入仍写回原工作区。
   * 仍未清空时保留原会话，不清空缓冲区。
   */
  async function finishWorkspaceChange(
    session: Awaited<ReturnType<typeof flushBeforeWorkspaceChange>>,
    message: string,
  ): Promise<boolean> {
    if (!session) return false;
    if (!(await session.flushUntilClean())) {
      error.value = new ApiError({
        code: "UNSAVED_CHANGES",
        message,
        retryable: true,
      });
      return false;
    }
    session.reset();
    return true;
  }

  function resetWorkspaceView() {
    selectedPath.value = null;
    scan.value = null;
    viewMode.value = "folder";
    selectedFolder.value = null;
    clearSearch();
  }

  /** 切换工作区。切换前与切换返回后都必须保存当前会话，未保存内容会阻止切换。 */
  async function switchWorkspace(workspaceId: string): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("切换工作区");
    if (!session) return false;
    try {
      status.value = await workspaceService.switchTo(workspaceId);
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
    // 切换 IPC 等待期间的新输入：再次刷盘仍写回原工作区；失败则保留原会话与错误提示，
    // 不能清空缓冲区并误报切换完全成功。
    const message = "工作区已切换，但新输入仍保留在原会话";
    const finished = await finishWorkspaceChange(session, message);
    resetWorkspaceView();
    await refreshAll();
    if (!finished) {
      // refreshAll 会清空常规错误；这里必须重新保留未保存提示，不能误报切换成功。
      error.value = new ApiError({ code: "UNSAVED_CHANGES", message, retryable: true });
      return false;
    }
    error.value = null;
    return true;
  }

  /** 注册并切换到新工作区；磁盘目录不变，只增加本机注册。 */
  async function addWorkspace(path: string): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("添加工作区");
    if (!session) return false;
    try {
      status.value = await workspaceService.addRoot(path);
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
    // 注册新库会切换当前库：原会话必须关闭，不能留在新库上。
    const message = "工作区已添加，但新输入仍保留在原会话";
    const finished = await finishWorkspaceChange(session, message);
    resetWorkspaceView();
    await refreshAll();
    if (!finished) {
      error.value = new ApiError({ code: "UNSAVED_CHANGES", message, retryable: true });
      return false;
    }
    error.value = null;
    return true;
  }

  async function relocateWorkspace(workspaceId: string, path: string): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("重定位工作区");
    if (!session) return false;
    try {
      const wasCurrent = currentWorkspaceId.value === workspaceId;
      const next = await workspaceService.relocate(workspaceId, path);
      // X3：只更新被重定位记录的状态；当前工作区状态由随后的 refreshStatus 更新。
      if (wasCurrent) status.value = next;
      const finished =
        session.workspaceId === workspaceId
          ? await finishWorkspaceChange(
              session,
              "工作区已重定位，但旧会话的未保存内容仍保留，请保存或复制后再关闭",
            )
          : true;
      await refreshAll();
      if (!finished) {
        error.value = new ApiError({
          code: "UNSAVED_CHANGES",
          message: "工作区已重定位，但旧会话的未保存内容仍保留，请保存或复制后再关闭",
          retryable: true,
        });
        return false;
      }
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  /** 解除注册：只删除本机记录，磁盘笔记全部保留。 */
  async function removeWorkspace(workspaceId: string): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("移除工作区");
    if (!session) return false;
    try {
      status.value = await workspaceService.remove(workspaceId);
      if (session.workspaceId === workspaceId) session.reset();
      resetWorkspaceView();
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
  }

  async function previewDeleteWorkspace(
    workspaceId: string,
  ): Promise<WorkspaceDeletePreview | null> {
    try {
      return await workspaceService.deletePreview(workspaceId);
    } catch (unknownError) {
      captureError(unknownError);
      return null;
    }
  }

  /** 永久删除工作区目录。必须传入预览给出的真实根路径与删除令牌。 */
  async function deleteWorkspace(
    workspaceId: string,
    expectedRoot: string,
    expectedToken: string,
  ): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("永久删除工作区");
    if (!session) return false;
    try {
      await workspaceService.deletePermanently(workspaceId, expectedRoot, expectedToken);
      if (session.workspaceId === workspaceId) session.reset();
      resetWorkspaceView();
      await refreshAll();
      return true;
    } catch (unknownError) {
      captureError(unknownError);
      return false;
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
    // 设置页的目录确认与工作区切换必须走同一保存流程。
    return setRoot(inspection.path);
  }

  async function setRoot(path: string): Promise<boolean> {
    const session = await flushBeforeWorkspaceChange("切换笔记根目录");
    if (!session) return false;
    try {
      status.value = await workspaceService.setRoot(path);
    } catch (unknownError) {
      captureError(unknownError);
      return false;
    }
    const message = "根目录已切换，但新输入仍保留在原会话";
    const finished = await finishWorkspaceChange(session, message);
    pendingInspection.value = null;
    resetWorkspaceView();
    await refreshAll();
    if (!finished) {
      error.value = new ApiError({ code: "UNSAVED_CHANGES", message, retryable: true });
      return false;
    }
    error.value = null;
    return true;
  }

  function selectNote(relativePath: string) {
    selectedPath.value = relativePath;
  }

  function followNote(relativePath: string) {
    // A search is a result set, independent of the editor. A directory filter
    // must not silently exclude the file we just opened via a tab or Ctrl+P.
    if (
      relativePath &&
      viewMode.value === "folder" &&
      selectedFolder.value &&
      !relativePath.startsWith(selectedFolder.value + "/")
    ) {
      selectedFolder.value = relativePath.split("/").slice(0, -1).join("/") || null;
    }
    selectedPath.value = relativePath;
  }

  function selectFolder(folder: string | null) {
    selectedFolder.value = folder;
    viewMode.value = "folder";
    clearSearch();
  }

  async function createFolder(
    name: string,
    parent: string | null,
    workspaceId: string,
    workspaceRoot: string,
  ) {
    if (!isCurrentWorkspace(workspaceId, workspaceRoot)) {
      throw new Error("工作区已变更，请重新打开新建文件夹");
    }
    const path = await workspaceService.createFolder(name, parent, workspaceId, workspaceRoot);
    if (isCurrentWorkspace(workspaceId, workspaceRoot)) {
      await refreshScan();
      if (isCurrentWorkspace(workspaceId, workspaceRoot)) selectFolder(path);
    }
    return path;
  }

  function setView(mode: ViewMode) {
    viewMode.value = mode;
    if (mode !== "folder") selectedFolder.value = null;
    if (mode === "trash") void refreshTrash();
    if (mode === "recovery") void refreshRecoveryDrafts();
    if (mode !== "search") clearSearch();
  }

  function invalidateSearchResults() {
    searchGeneration.value += 1;
    searchHits.value = [];
    morePending.value = false;
    hasMore.value = false;
    nextOffset = 0;
    searchPending.value = false;
    searchError.value = null;
  }

  function clearSearch() {
    searchQuery.value = "";
    invalidateSearchResults();
  }

  function toggleSearchOption(option: keyof SearchOptions, keyword = searchQuery.value) {
    searchOptions.value = { ...searchOptions.value, [option]: !searchOptions.value[option] };
    return runSearch(keyword);
  }

  async function runSearch(keyword: string): Promise<void> {
    const options = searchOptions.value;
    const query = searchKeyword(keyword, options);
    invalidateSearchResults();
    searchQuery.value = query;
    if (!query) {
      if (viewMode.value === "search") viewMode.value = "folder";
      return;
    }
    viewMode.value = "search";
    await fetchPage(false);
  }

  async function fetchPage(more: boolean) {
    if (more && (!hasMore.value || morePending.value || searchPending.value)) return;
    const options = searchOptions.value;
    const query = searchQuery.value;
    const generation = searchGeneration.value;
    const workspaceId = currentWorkspaceId.value;
    const workspaceRoot = root.value;
    const folder = selectedFolder.value;
    const isCurrentSearch = () =>
      searchGeneration.value === generation &&
      isCurrentWorkspace(workspaceId, workspaceRoot) &&
      selectedFolder.value === folder &&
      searchOptions.value === options &&
      viewMode.value === "search" &&
      searchQuery.value === query;
    if (more) morePending.value = true;
    else searchPending.value = true;
    searchError.value = null;
    const pageSize = 50;
    try {
      const hits = await searchService.query(
        query,
        folder,
        pageSize + 1,
        workspaceId,
        more ? { ...options, offset: nextOffset } : options,
      );
      if (!isCurrentSearch()) return;
      const items = hits.slice(0, pageSize);
      const seen = new Set(searchHits.value.map((hit) => hit.relativePath));
      searchHits.value = more
        ? [...searchHits.value, ...items.filter((hit) => !seen.has(hit.relativePath))]
        : items;
      nextOffset += items.length;
      hasMore.value = hits.length > pageSize;
    } catch (unknownError) {
      if (!isCurrentSearch()) return;
      if (!more) searchHits.value = [];
      searchError.value = normalizeApiError(unknownError);
    } finally {
      if (searchGeneration.value === generation) {
        searchPending.value = false;
        morePending.value = false;
      }
    }
  }

  async function rebuildSearchIndex(): Promise<number> {
    const workspaceId = currentWorkspaceId.value;
    const workspaceRoot = root.value;
    const generation = searchGeneration.value;
    const count = await searchService.rebuildIndex(workspaceId);
    if (
      isCurrentWorkspace(workspaceId, workspaceRoot) &&
      searchGeneration.value === generation &&
      viewMode.value === "search" &&
      searchQuery.value
    ) {
      await runSearch(searchQuery.value);
    }
    return count;
  }

  async function createNote(
    parent: string | null,
    title: string,
    content?: string,
  ): Promise<NoteDocument> {
    const workspaceId = currentWorkspaceId.value;
    const workspaceRoot = root.value;
    const document = await noteService.create(
      {
        parentRelativePath: parent,
        title,
        content: content ?? `# ${title}\n\n`,
      },
      workspaceId,
      workspaceRoot,
    );
    if (!isCurrentWorkspace(workspaceId, workspaceRoot)) return document;
    await Promise.all([refreshNotes(), refreshScan()]);
    if (isCurrentWorkspace(workspaceId, workspaceRoot)) {
      selectFolder(parent === null ? "Inbox" : parent || null);
      selectedPath.value = document.relativePath;
    }
    return document;
  }

  async function renameNote(relativePath: string, newName: string): Promise<NoteDocument> {
    const document = await noteService.rename(relativePath, newName, currentWorkspaceId.value);
    if (selectedPath.value === relativePath) selectedPath.value = document.relativePath;
    await Promise.all([refreshNotes(), refreshScan()]);
    return document;
  }

  async function refreshMovedNote(
    sourceWorkspaceId: string,
    sourceWorkspaceRoot: string,
    sourcePath: string,
    targetPath: string,
  ) {
    if (!isCurrentWorkspace(sourceWorkspaceId, sourceWorkspaceRoot)) return;
    if (selectedPath.value === sourcePath) followNote(targetPath);
    const keyword = searchQuery.value;
    await Promise.all([refreshNotes(), refreshScan()]);
    if (
      keyword &&
      isCurrentWorkspace(sourceWorkspaceId, sourceWorkspaceRoot) &&
      searchQuery.value === keyword &&
      viewMode.value === "search"
    ) {
      await runSearch(keyword);
    }
  }

  async function trashNote(relativePath: string, expectedRevision?: string): Promise<TrashItem> {
    const id = currentWorkspaceId.value;
    const previousRoot = root.value;
    if (!id || !previousRoot) throw new Error("请选择工作区");
    const item = await noteService.trash(relativePath, id, previousRoot, expectedRevision);
    if (!isCurrentWorkspace(id, previousRoot)) return item;
    if (selectedPath.value === relativePath) selectedPath.value = null;
    await Promise.all([refreshNotes(), refreshScan(), refreshTrash()]);
    return item;
  }

  async function restoreNote(trashId: string): Promise<NoteDocument> {
    const document = await noteService.restore(trashId, currentWorkspaceId.value);
    await Promise.all([refreshNotes(), refreshScan(), refreshTrash()]);
    selectedPath.value = document.relativePath;
    return document;
  }

  async function setPinned(relativePath: string, pinned: boolean): Promise<void> {
    await noteService.setPinned(relativePath, pinned, currentWorkspaceId.value);
    await refreshNotes();
  }

  async function deleteRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    await recoveryService.remove(draft, currentWorkspaceId.value);
    await refreshRecoveryDrafts();
  }

  function clearSelection() {
    selectedPath.value = null;
  }

  return {
    status,
    workspaces,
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
    searchOptions,
    searchHits,
    searchPending,
    hasMore,
    morePending,
    loadMoreHits: () => fetchPage(true),
    searchError,
    searchGeneration,
    configured,
    root,
    currentWorkspaceId,
    currentWorkspaceName,
    missingWorkspaces,
    pinnedCount,
    folderTree,
    recordOpened,
    inboxNotes,
    recentNotes,
    pinnedNotes,
    folderNotes,
    visibleNotes,
    viewTitle,
    viewSubtitle,
    refreshStatus,
    refreshWorkspaces,
    refreshNotes,
    pollListing,
    refreshScan,
    refreshTrash,
    refreshRecoveryDrafts,
    refreshAll,
    switchWorkspace,
    addWorkspace,
    relocateWorkspace,
    removeWorkspace,
    previewDeleteWorkspace,
    deleteWorkspace,
    chooseRoot,
    cancelPendingInspection,
    confirmPendingInspection,
    setRoot,
    selectNote,
    followNote,
    selectFolder,
    createFolder,
    setView,
    invalidateSearchResults,
    toggleSearchOption,
    runSearch,
    rebuildSearchIndex,
    createNote,
    renameNote,
    refreshMovedNote,
    trashNote,
    restoreNote,
    setPinned,
    deleteRecoveryDraft,
    clearSelection,
  };
});

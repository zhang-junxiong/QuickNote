import { computed, nextTick, type Ref } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { externalService } from "@/services/open-files.service";
import type { useNoteSessionStore, TabEditorView } from "@/stores/note-session";
import type { useOpenFilesStore } from "@/stores/open-files";
import type { useToastStore } from "@/stores/toast";
import type { useWorkspaceStore } from "@/stores/workspace";

export type TabAction =
  "pin" | "closeOthers" | "closeRight" | "closeAll" | "reveal" | "locate" | "reader" | "compare";
export interface EditorTab {
  tabPinned?: boolean;
  key: string;
  label: string;
  workspaceName: string;
  dirty: boolean;
  active: boolean;
  kind: "workspace" | "external";
  workspaceId: string | null;
  relativePath: string | null;
  absolutePath: string | null;
  externalId: string | null;
}

export interface EditorDocumentActionLock {
  busy: boolean;
}

interface EditorDocumentTabPorts {
  workspace: ReturnType<typeof useWorkspaceStore>;
  session: ReturnType<typeof useNoteSessionStore>;
  openFiles: ReturnType<typeof useOpenFilesStore>;
  toast: ReturnType<typeof useToastStore>;
  // The same lock is also held by cross-workspace reading navigation.
  actionLock: EditorDocumentActionLock;
  editingLocked: Ref<boolean>;
  finishInput(): boolean;
  captureView(active: boolean): TabEditorView;
  focus(): void;
}

/** Tab orchestration; editor capture/flush stays with the editor that owns the input. */
export function useEditorDocumentTabs(ports: EditorDocumentTabPorts) {
  const { workspace, session, openFiles, toast, actionLock, editingLocked } = ports;
  function workspaceNameOf(id: string | null): string {
    if (!id) return "";
    const owner = workspace.workspaces.find((item) => item.id === id);
    if (!owner) return "";
    return workspace.workspaces.some((item) => item.id !== id && item.name === owner.name)
      ? `${owner.name}（${owner.root}）`
      : owner.name;
  }

  function titleOfPath(value: string): string {
    const name = value.split(/[\\/]/).pop() ?? value;
    return name.replace(/\.md$/i, "");
  }

  /** 单编辑器视图中的已打开文档；同一批次的每个请求都保留独立会话入口。 */
  const docTabs = computed<EditorTab[]>(() => {
    const workspaceTabs: EditorTab[] = session.openSessions.map((item) => ({
      key: `ws:${item.key}`,
      label: item.title,
      tabPinned: item.tabPinned,
      workspaceName: workspaceNameOf(item.workspaceId),
      dirty: item.dirty,
      active: item.active,
      kind: "workspace",
      workspaceId: item.workspaceId,
      relativePath: item.path,
      absolutePath: null,
      externalId: null,
    }));
    const externalTabs: EditorTab[] = openFiles.openedDocuments
      .filter((item) => item.kind === "external")
      .map((item) => ({
        key: `ext:${item.externalId ?? item.absolutePath}`,
        label: titleOfPath(item.absolutePath),
        workspaceName: "外部文件",
        dirty: false,
        active: false,
        kind: "external" as const,
        workspaceId: null,
        relativePath: null,
        absolutePath: item.absolutePath,
        externalId: item.externalId,
      }));
    return [...workspaceTabs, ...new Map(externalTabs.map((tab) => [tab.key, tab])).values()];
  });

  /** 从界面切回任一文档：工作区文件切换归属后恢复原缓冲区，外部文件聚焦原窗口。 */
  async function activateTab(tab: EditorTab) {
    if (actionLock.busy || session.loading || session.exitLocked || tab.active) return;
    actionLock.busy = true;
    try {
      if (!ports.finishInput()) return;
      editingLocked.value = true;
      await nextTick();
      await openTab(tab);
    } finally {
      editingLocked.value = false;
      actionLock.busy = false;
    }
    if (
      tab.kind === "workspace" &&
      session.path === tab.relativePath &&
      session.workspaceId === tab.workspaceId &&
      !session.exitLocked
    )
      ports.focus();
  }

  async function openTab(tab: EditorTab) {
    if (tab.kind === "external" && tab.absolutePath) {
      try {
        await externalService.open(tab.absolutePath);
      } catch (error) {
        toast.error(`无法聚焦外部文档：${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    if (!tab.relativePath) return;
    if (tab.workspaceId && tab.workspaceId !== workspace.currentWorkspaceId) {
      const switched = await workspace.switchWorkspace(tab.workspaceId);
      if (!switched) {
        toast.error(workspace.error?.message ?? "无法切换到该文档所属工作区");
        return;
      }
    }
    const opened = await session.open(tab.relativePath, tab.workspaceId);
    if (!opened) toast.error(session.saveError?.message ?? "无法打开目标文档");
    else if (
      session.workspaceId === workspace.currentWorkspaceId &&
      session.workspaceId === tab.workspaceId &&
      session.workspaceRoot === workspace.root &&
      session.path === tab.relativePath
    )
      workspace.followNote(tab.relativePath);
  }

  async function closeActiveTab() {
    if (actionLock.busy || editingLocked.value || session.loading || session.exitLocked) return;
    if (!session.path) return;
    actionLock.busy = true;
    try {
      if (!ports.finishInput()) return;
      editingLocked.value = true;
      await nextTick();
      const remaining = docTabs.value.filter((tab) => tab.kind === "workspace" && !tab.active);
      const closed = await session.close(ports.captureView(true));
      if (!closed) {
        toast.error(session.saveError?.message ?? "当前文档尚有未保存的内容，未关闭");
        return;
      }
      workspace.clearSelection();
      const recent = session.recentTabKey();
      const next = remaining.find((tab) => tab.key === "ws:" + recent) ?? remaining.at(-1);
      if (next) await openTab(next);
    } finally {
      editingLocked.value = false;
      actionLock.busy = false;
    }
  }

  async function closeTab(tab: EditorTab) {
    if (
      tab.kind === "workspace" &&
      tab.relativePath === session.path &&
      tab.workspaceId === session.workspaceId
    ) {
      await closeActiveTab();
      return;
    }
    if (actionLock.busy || editingLocked.value || session.loading || session.exitLocked) return;
    actionLock.busy = true;
    try {
      if (tab.kind === "external" && tab.externalId) {
        await openFiles.closeExternalTab(tab.externalId);
      } else if (tab.relativePath) {
        const error = await session.closeInactiveTab(
          tab.relativePath,
          tab.workspaceId,
          ports.captureView(false),
        );
        if (error) toast.error(`无法关闭「${tab.label}」：${error}`);
      }
    } catch (error) {
      toast.error(`无法关闭「${tab.label}」：${normalizeApiError(error).message}`);
    } finally {
      actionLock.busy = false;
    }
  }

  // Take a snapshot of the close targets. A new tab opened by Explorer while a
  // save is in flight must not be swept up by this action. Close the writer last.
  async function closeGroup(anchor: EditorTab, action: "closeAll" | "closeRight" | "closeOthers") {
    if (
      actionLock.busy ||
      editingLocked.value ||
      session.loading ||
      session.exitLocked ||
      session.moveLocked
    )
      return;
    const tabs = docTabs.value;
    const index = tabs.findIndex((tab) => tab.key === anchor.key);
    if (index < 0 || anchor.kind !== "workspace" || !ports.finishInput()) return;
    const targets = tabs.filter(
      (tab, i) =>
        tab.kind === "workspace" &&
        !tab.tabPinned &&
        (action === "closeAll" || (action === "closeRight" ? i > index : i !== index)),
    );
    const active = targets.find((t) => t.active);
    actionLock.busy = true;
    editingLocked.value = true;
    const key = session.editorDocumentKey;
    try {
      await nextTick();
      for (const tab of targets) {
        if (tab.active || !tab.relativePath) continue;
        if (session.exitLocked || session.editorDocumentKey !== key || session.loading) return;
        const error = await session.closeInactiveTab(
          tab.relativePath,
          tab.workspaceId,
          ports.captureView(false),
        );
        if (error) {
          toast.error("已停止批量关闭。「" + tab.label + "」" + error);
          return;
        }
      }
    } finally {
      editingLocked.value = false;
      actionLock.busy = false;
    }
    if (
      active &&
      session.editorDocumentKey === key &&
      docTabs.value.some((tab) => tab.key === active.key && tab.active && !tab.tabPinned)
    )
      await closeActiveTab();
  }

  async function reopenClosedTab() {
    if (actionLock.busy || session.loading || session.exitLocked || !session.canReopenTab) return;
    actionLock.busy = true;
    try {
      if (!ports.finishInput()) return;
      editingLocked.value = true;
      await nextTick();
      const reopened = await session.reopenClosedTab();
      if (!reopened) return;
      if ("error" in reopened) {
        toast.error(reopened.error);
        return;
      }
      const { workspaceId, workspaceRoot } = session;
      workspace.followNote(reopened.path);
      await nextTick();
      if (
        session.path !== reopened.path ||
        session.workspaceId !== workspaceId ||
        session.workspaceRoot !== workspaceRoot ||
        workspace.currentWorkspaceId !== workspaceId ||
        session.exitLocked
      ) {
        return;
      }
      ports.focus();
    } finally {
      editingLocked.value = false;
      actionLock.busy = false;
    }
  }

  return { docTabs, activateTab, closeActiveTab, closeTab, closeGroup, reopenClosedTab };
}

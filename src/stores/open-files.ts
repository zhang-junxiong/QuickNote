import { defineStore } from "pinia";
import { nextTick, ref, shallowRef, watch } from "vue";
import { isNavigationFailure, NavigationFailureType } from "vue-router";
import { workspaceMarkdownPath } from "@/features/editor/markdown/link-utils";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import {
  sameReadingWorkspace,
  type NoteNavigationLocation,
} from "@/features/editor/note-navigation";
import { normalizeApiError } from "@/services/ipc";
import { externalService } from "@/services/open-files.service";
import { systemService } from "@/services/system.service";
import { windowQuitGeneration } from "@/services/window-quit";
import { workspaceService } from "@/services/workspace.service";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import { wikiWorkBlockReason } from "@/features/wiki/wiki-editor-guard";
import type { ExternalReadingPoint, WorkspaceOpenRequest } from "@/types/api";

/**
 * 系统传入的待打开文件队列。
 *
 * 只有一个消费者（主窗口），并且同一时刻只允许一条消费链：
 * 并发请求会交错切换工作区，导致文件被打开到错误的库。
 */
export interface OpenedDocument {
  /** workspace 或 external。 */
  kind: "workspace" | "external";
  workspaceId: string | null;
  relativePath: string | null;
  externalId: string | null;
  absolutePath: string;
}

interface PendingNoteAnchor {
  documentKey: string;
  workspaceId: string;
  relativePath: string;
  fragment: string | null;
  origin?: ExternalReadingPoint;
  restore?: ReadingRestore;
}

interface ReadingRestore {
  request: Extract<WorkspaceOpenRequest, { kind: "restore" }>;
  location: NoteNavigationLocation;
}

type QueuedOpen = WorkspaceOpenRequest | { kind: "os"; path: string };

export const useOpenFilesStore = defineStore("open-files", () => {
  const draining = ref(false);
  const queued = ref(false);
  const openedCount = ref(0);
  // The normal cold-start restore must wait for both OS activation queues.
  const startup = ref<"pending" | "ordinary" | "explicit">("pending");
  let startupClaimed = false;
  function claimStartup() {
    if (startup.value === "pending" || startupClaimed) return false;
    startupClaimed = true;
    return (
      startup.value === "ordinary" &&
      !draining.value &&
      !queued.value &&
      !pendingPaths.length &&
      !openedCount.value
    );
  }
  const pendingPaths: QueuedOpen[] = [];
  const pendingNoteAnchor = shallowRef<PendingNoteAnchor | null>(null);
  const readingEditorBlocked = ref(false);
  /** 每个打开请求对应的文档会话，批量打开时逐条保留归属。 */
  const openedDocuments = ref<OpenedDocument[]>([]);
  const watchingExternalTabs = new Set<string>();

  async function externalTabWindow(id: string) {
    const { Window } = await import("@tauri-apps/api/window");
    return Window.getByLabel(`external-${id.slice(0, 8)}`);
  }

  function removeExternalTab(id: string) {
    watchingExternalTabs.delete(id);
    openedDocuments.value = openedDocuments.value.filter((tab) => tab.externalId !== id);
  }

  async function watchExternalTab(id: string) {
    if (watchingExternalTabs.has(id)) return;
    watchingExternalTabs.add(id);
    try {
      const target = await externalTabWindow(id);
      if (target) await target.once("tauri://destroyed", () => removeExternalTab(id));
      else watchingExternalTabs.delete(id);
    } catch {
      // The window may already have closed. The close action rechecks its presence.
      watchingExternalTabs.delete(id);
    }
  }

  async function closeExternalTab(id: string) {
    const target = await externalTabWindow(id);
    if (target) {
      await watchExternalTab(id);
      // A normal close request lets the external editor handle unsaved changes.
      await target.close();
    }
    if (!(await externalTabWindow(id))) removeExternalTab(id);
  }

  /** 把主窗口切到笔记页并呈现刚打开的文档。 */
  async function presentNotesView(): Promise<boolean> {
    try {
      const { router } = await import("@/app/router");
      if (router.currentRoute.value.path !== "/") {
        if (pathOpeningBlocked()) return false;
        const failure = await router.push("/");
        if (failure && pathOpeningBlocked()) return false;
      }
    } catch {
      // 单元测试或浏览器预览环境可能没有路由。
    }
    return true;
  }

  function pathOpeningBlocked(): boolean {
    return windowQuitGeneration.value !== null || Boolean(wikiWorkBlockReason());
  }

  function readingHandoffBlocked(): boolean {
    return (
      readingEditorBlocked.value ||
      (typeof document !== "undefined" && Boolean(document.querySelector(".qn-table-insert[open]")))
    );
  }

  /** 打开一个系统传入的文件：工作区内文件回到所属工作区，外部文件独立开窗。 */
  async function openPath(
    path: string,
    fragment?: string | null,
    link?: Extract<WorkspaceOpenRequest, { kind: "link" }>,
    restore?: ReadingRestore,
  ): Promise<boolean> {
    const workspace = useWorkspaceStore();
    const session = useNoteSessionStore();
    const toast = useToastStore();
    const openingBlocked = () =>
      pathOpeningBlocked() || (Boolean(link?.origin || restore) && readingHandoffBlocked());
    try {
      if (openingBlocked()) return false;
      const route = await workspaceService.resolveFile(path);
      if (openingBlocked()) return false;
      const fromNoteLink = fragment !== undefined;
      const expectedWorkspace = restore?.location.workspaceId ?? link?.workspaceId;
      if (
        fromNoteLink &&
        (route.kind !== "workspace" ||
          !route.workspaceId ||
          !route.relativePath ||
          (expectedWorkspace && route.workspaceId !== expectedWorkspace) ||
          (restore && route.relativePath.toLowerCase() !== restore.location.path.toLowerCase()))
      ) {
        toast.error("链接笔记已移动或不在已注册工作区");
        return true;
      }
      if (fromNoteLink && !flushActiveTableEdit()) {
        toast.error("请完成表格单元格编辑后重新打开链接");
        return true;
      }
      if (route.kind === "workspace" && route.workspaceId) {
        // A shell launch starts hidden. External files must never raise or navigate main.
        if (!fromNoteLink) {
          await systemService.showMainWindow();
          if (openingBlocked()) return false;
        }
        if (route.workspaceId !== workspace.currentWorkspaceId) {
          const switched = await workspace.switchWorkspace(route.workspaceId);
          if (!switched) {
            toast.error("无法切换到该文件所属工作区");
            return true;
          }
          if (openingBlocked()) return false;
          if (fromNoteLink) {
            const current = await workspaceService.resolveFile(path);
            if (openingBlocked()) return false;
            if (
              current.kind !== "workspace" ||
              current.workspaceId !== route.workspaceId ||
              current.relativePath !== route.relativePath
            ) {
              toast.error("链接笔记的位置已变化，请重新打开链接");
              return true;
            }
          }
        }
        if (route.relativePath) {
          if (
            restore &&
            (!workspace.root ||
              session.peekReadingPoint(restore.request.point) !== restore.location ||
              !sameReadingWorkspace(restore.location, {
                workspaceId: route.workspaceId,
                workspaceRoot: workspace.root,
              }) ||
              !workspaceMarkdownPath(route.relativePath))
          ) {
            toast.info("原阅读位置已失效，请重新打开链接");
            return true;
          }
          const segments = route.relativePath.split("/");
          const wikiIndex = segments.findIndex((part) => part.toLowerCase() === ".quicknote-wiki");
          if (wikiIndex !== -1) {
            if (!(await session.flushUntilClean())) {
              toast.error("请先处理当前未保存的笔记");
              return true;
            }
            const { router } = await import("@/app/router");
            if (pathOpeningBlocked()) return false;
            const sourceRoot = segments.slice(0, wikiIndex).join("/");
            const document = segments.slice(wikiIndex + 1).join("/");
            const current = router.currentRoute.value;
            const reopen =
              current.path === "/wiki" &&
              current.query.workspaceId === route.workspaceId &&
              current.query.sourceRoot === sourceRoot &&
              current.query.document === document;
            const failure = await router.push({
              path: "/wiki",
              query: { workspaceId: route.workspaceId, sourceRoot, document },
              ...(reopen ? { force: true, replace: true } : {}),
            });
            if (isNavigationFailure(failure)) {
              if (pathOpeningBlocked()) return false;
              if (!isNavigationFailure(failure, NavigationFailureType.duplicated)) {
                toast.error("无法呈现 Wiki 文件");
                return true;
              }
            }
            openedDocuments.value.push({
              kind: "workspace",
              workspaceId: route.workspaceId,
              relativePath: route.relativePath,
              externalId: null,
              absolutePath: route.absolutePath,
            });
            return true;
          }
          if (link?.origin && !workspaceMarkdownPath(route.relativePath)) {
            toast.error("链接目标不是可打开的工作区笔记");
            return true;
          }
          const previousSelection = workspace.selectedPath;
          const previousPath = session.path;
          const opened = fromNoteLink
            ? await session.open(route.relativePath, route.workspaceId)
            : await session.open(route.relativePath);
          if (opened) {
            const expectedKey = session.editorDocumentKey;
            const targetIsCurrent = () =>
              session.editorDocumentKey === expectedKey &&
              session.workspaceId === route.workspaceId &&
              workspace.currentWorkspaceId === route.workspaceId &&
              session.workspaceRoot === workspace.root &&
              session.path?.toLowerCase() === route.relativePath?.toLowerCase() &&
              !session.loading &&
              !session.exitLocked;
            if (
              fromNoteLink &&
              (!targetIsCurrent() || workspace.selectedPath !== previousSelection)
            ) {
              return true;
            }
            workspace.selectNote(route.relativePath);
            if (!(await presentNotesView())) return false;
            if (fromNoteLink && !targetIsCurrent()) return true;
            openedDocuments.value.push({
              kind: "workspace",
              workspaceId: route.workspaceId,
              relativePath: route.relativePath,
              externalId: null,
              absolutePath: route.absolutePath,
            });
            if (fragment !== undefined) {
              pendingNoteAnchor.value = {
                documentKey: expectedKey,
                workspaceId: route.workspaceId,
                relativePath: route.relativePath,
                fragment,
                ...(link?.origin ? { origin: link.origin } : {}),
                ...(restore ? { origin: restore.request.origin, restore } : {}),
              };
              await nextTick();
            }
          } else {
            const message = session.saveError?.message ?? "无法打开目标文档";
            if (
              (link?.origin || restore) &&
              previousPath &&
              !session.path &&
              !session.loading &&
              !openingBlocked() &&
              workspace.currentWorkspaceId === route.workspaceId &&
              workspace.selectedPath === previousSelection
            ) {
              await session.open(previousPath, route.workspaceId);
            }
            toast.error(message);
          }
        }
        return true;
      }
      const external = await externalService.open(path);
      openedDocuments.value.push({
        kind: "external",
        workspaceId: null,
        relativePath: null,
        externalId: external.id,
        absolutePath: path,
      });
      void watchExternalTab(external.id);
    } catch (error) {
      // If no document window could be opened, make the error visible on cold start.
      if (fragment === undefined) {
        await systemService.showMainWindow().catch((showError) => {
          toast.error(`无法显示主窗口：${normalizeApiError(showError).message}`);
        });
      }
      toast.error(`无法打开文件：${normalizeApiError(error).message}`);
    }
    return true;
  }

  function queueBlocked(): boolean {
    const pending = pendingPaths[0];
    return (
      pathOpeningBlocked() ||
      Boolean(pendingNoteAnchor.value?.origin) ||
      (readingHandoffBlocked() &&
        (pending?.kind === "restore" || (pending?.kind === "link" && !!pending.origin)))
    );
  }

  async function openRequest(request: QueuedOpen): Promise<boolean> {
    if (request.kind === "os") return openPath(request.path);
    if (request.kind === "link") return openPath(request.path, request.fragment, request);
    const session = useNoteSessionStore();
    const location = session.peekReadingPoint(request.point);
    if (!location) {
      useToastStore().info("原阅读位置已过期，请重新打开链接");
      return true;
    }
    const path = location.workspaceRoot.replace(/[\\/]+$/, "") + "/" + location.path;
    const handled = await openPath(path, null, undefined, { request, location });
    if (handled && pendingNoteAnchor.value?.restore?.request !== request) {
      session.forgetReadingPoint(request.point);
    }
    return handled;
  }

  /** 消费待打开队列。重复触发只会排队，不会并发消费。 */
  async function drain(): Promise<void> {
    if (draining.value) {
      queued.value = true;
      return;
    }
    if (pathOpeningBlocked()) return;
    draining.value = true;
    try {
      do {
        queued.value = false;
        const [osPaths, links] = await Promise.allSettled([
          externalService.takePending(),
          externalService.takeNoteLinks(),
        ]);
        if (osPaths.status === "fulfilled")
          pendingPaths.push(...osPaths.value.map((path) => ({ kind: "os" as const, path })));
        if (links.status === "fulfilled") pendingPaths.push(...links.value);
        if (
          startup.value === "pending" &&
          (pendingPaths.length || osPaths.status === "rejected" || links.status === "rejected")
        )
          startup.value = "explicit";
        for (let request = pendingPaths[0]; request !== undefined; request = pendingPaths[0]) {
          // Wiki 加载、未保存编辑或全局退出会暂缓消费，保留整批剩余路径及其顺序。
          if (queueBlocked() || !(await openRequest(request))) return;
          pendingPaths.shift();
          openedCount.value += 1;
        }
      } while (queued.value);
      if (startup.value === "pending") startup.value = "ordinary";
    } catch {
      // 冷启动时可能还没有可用窗口，稍后由事件再次触发。
    } finally {
      draining.value = false;
    }
  }

  function enqueuePath(path: string) {
    pendingPaths.push({ kind: "os", path });
    void drain();
  }

  function resumeReadingHandoffs() {
    if ((pendingPaths.length || queued.value) && !queueBlocked()) void drain();
  }

  watch(
    () => [pathOpeningBlocked(), readingEditorBlocked.value, pendingNoteAnchor.value] as const,
    resumeReadingHandoffs,
  );
  watch(
    () => {
      const workspace = useWorkspaceStore();
      return [
        useNoteSessionStore().editorDocumentKey,
        workspace.currentWorkspaceId,
        workspace.selectedPath,
      ] as const;
    },
    ([key, workspaceId, selectedPath]) => {
      const target = pendingNoteAnchor.value;
      if (
        target &&
        (target.documentKey !== key ||
          target.workspaceId !== workspaceId ||
          target.relativePath.toLowerCase() !== selectedPath?.toLowerCase())
      ) {
        if (target.restore) useNoteSessionStore().forgetReadingPoint(target.restore.request.point);
        pendingNoteAnchor.value = null;
      }
    },
  );

  function consumeNoteAnchor(target: PendingNoteAnchor): boolean {
    if (pendingNoteAnchor.value !== target) return false;
    pendingNoteAnchor.value = null;
    return true;
  }

  return {
    draining,
    queued,
    openedCount,
    startup,
    claimStartup,
    openedDocuments,
    closeExternalTab,
    pendingNoteAnchor,
    readingEditorBlocked,
    readingHandoffBlocked,
    resumeReadingHandoffs,
    drain,
    openPath,
    enqueuePath,
    consumeNoteAnchor,
  };
});

<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from "vue";
import { useRouter } from "vue-router";
import { invokeCommand, normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { listenForWindowQuit, windowQuitGeneration } from "@/services/window-quit";
import { useAppStore } from "@/stores/app";
import { useOpenFilesStore } from "@/stores/open-files";
import { useNoteSessionStore } from "@/stores/note-session";
import { useToastStore } from "@/stores/toast";
import { useWorkspaceStore } from "@/stores/workspace";
import ToastHost from "@/components/feedback/ToastHost.vue";
import { flushActiveTableEdit } from "@/features/editor/markdown/table-widget";
import { WINDOW_ZOOM_DEFAULT, windowZoomAction } from "@/features/settings/window-zoom";
import { wikiWorkBlockReason } from "@/features/wiki/wiki-editor-guard";
import WorkspacePreviewDialog from "@/features/notes/WorkspacePreviewDialog.vue";

const router = useRouter();
const app = useAppStore();
const openFiles = useOpenFilesStore();
const session = useNoteSessionStore();
const toast = useToastStore();
const workspace = useWorkspaceStore();
const unlisteners: Array<() => void> = [];
let isMainWindow = false;
let fullscreenChanging = false;
let filePickerOpen = false;
let deferredOpenFiles = false;

function drainFileRequests() {
  if (windowQuitGeneration.value !== null) return;
  if (wikiWorkBlockReason()) {
    deferredOpenFiles = true;
    return;
  }
  if (!commitTableInput()) {
    deferredOpenFiles = true;
    return;
  }
  deferredOpenFiles = false;
  void openFiles.drain();
}

function commitTableInput() {
  if (flushActiveTableEdit()) return true;
  toast.error("请完成表格单元格编辑后重试");
  return false;
}

function resumeFileRequests() {
  if (isMainWindow && deferredOpenFiles) queueMicrotask(drainFileRequests);
}

watch(wikiWorkBlockReason, (reason) => {
  if (!reason && isMainWindow && deferredOpenFiles) drainFileRequests();
});

async function toggleFullscreen() {
  fullscreenChanging = true;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const current = getCurrentWindow();
    await current.setFullscreen(!(await current.isFullscreen()));
  } catch (error) {
    toast.error(`无法切换全屏：${normalizeApiError(error).message}`);
  } finally {
    fullscreenChanging = false;
  }
}

async function chooseMarkdownFile() {
  filePickerOpen = true;
  try {
    const path = await invokeCommand<string | null>("plugin:dialog|open", {
      options: {
        title: "打开 Markdown 文件",
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      },
    });
    if (path) openFiles.enqueuePath(path);
  } catch (error) {
    toast.error(`无法选择 Markdown 文件：${normalizeApiError(error).message}`);
  } finally {
    filePickerOpen = false;
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (windowQuitGeneration.value !== null) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (!isMainWindow || event.defaultPrevented || event.isComposing) return;
  if (
    event.target instanceof Element &&
    event.target.closest('[data-format-shortcut-capture="true"]')
  )
    return;

  const zoomAction = windowZoomAction(event);
  if (
    zoomAction &&
    app.initialized &&
    !filePickerOpen &&
    !document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [role="menu"]')
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (zoomAction === "reset") {
      if (!event.repeat) void app.setWindowZoom(WINDOW_ZOOM_DEFAULT);
    } else {
      void app.stepWindowZoom(zoomAction === "in" ? 1 : -1);
    }
    return;
  }

  if (
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    !document.querySelector('[role="dialog"][aria-modal="true"]')
  ) {
    const key = event.key.toLowerCase();
    if (key === "," || key === "o") {
      event.preventDefault();
      if (event.repeat || filePickerOpen) return;
      if (key === ",") {
        if (commitTableInput()) void router.push("/settings");
      } else if (!wikiWorkBlockReason()) {
        if (commitTableInput()) void chooseMarkdownFile();
      }
      return;
    }
  }

  if (event.key === "F11" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    if (!event.repeat && !fullscreenChanging) void toggleFullscreen();
  }
}

watch(
  windowQuitGeneration,
  (generation) => {
    // 对话框和编辑器浮层直接挂在 body，也必须随窗口一起锁定。
    document.body.inert = generation !== null;
    if (generation === null && isMainWindow) drainFileRequests();
  },
  { flush: "sync" },
);

onMounted(async () => {
  window.addEventListener("keydown", onWindowKeydown, true);
  window.addEventListener("focus", app.refreshEditorPreferences);
  window.addEventListener("compositionend", resumeFileRequests);
  const preferences = app.initialize();
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const current = getCurrentWebviewWindow();
    // 只有主窗口消费打开队列：外部窗口与快速记录窗口各有自己的 WebView 上下文，
    // 抢消费会让文件被打开到错误的库。
    if (current.label !== "main") return;
    isMainWindow = true;
    void preferences.then(() => app.restoreWindowZoom());
    // 主窗口在设置页或同步页时也必须参与退出协调。
    unlisteners.push(
      await listenForWindowQuit(async () => {
        if (openFiles.draining) return { ok: false, message: "正在打开文档，请稍后退出" };
        const wikiBlock = wikiWorkBlockReason();
        if (wikiBlock) return { ok: false, message: wikiBlock };
        const result = await session.prepareExit();
        return {
          ok: result.ok,
          message: result.ok ? undefined : (result.failures[0]?.message ?? "存在未能保存的文档"),
        };
      }, flushActiveTableEdit),
    );
    unlisteners.push(
      await current.onCloseRequested(async (event) => {
        event.preventDefault();
        if (session.exitLocked) return;
        const wikiBlock = wikiWorkBlockReason();
        if (wikiBlock) {
          toast.error(wikiBlock);
          return;
        }
        if (!commitTableInput()) return;
        const result = await session.prepareExit();
        if (!result.ok) {
          toast.error(result.failures[0]?.message ?? "存在未保存内容，已取消关闭并保持窗口打开");
          return;
        }
        const pendingWikiWork = wikiWorkBlockReason();
        if (pendingWikiWork) {
          toast.error(pendingWikiWork);
          return;
        }
        try {
          await systemService.hideMainWindow();
          toast.info("QuickNote 已隐藏到系统托盘，可随时从托盘重新打开");
        } catch (error) {
          toast.error(`隐藏到托盘失败：${normalizeApiError(error).message}`);
        }
      }),
    );
    unlisteners.push(
      await current.listen<string>("quicknote-quit-blocked", (event) => {
        toast.error(event.payload || "保存失败，已取消退出");
        void workspace.refreshAll();
      }),
    );
    const { listen } = await import("@tauri-apps/api/event");
    unlisteners.push(
      await listen("quicknote-open-files", drainFileRequests, {
        target: { kind: "WebviewWindow", label: current.label },
      }),
    );
    // 冷启动时文件可能已经在队列里；这里主动消费一次。
    drainFileRequests();
  } catch {
    // 浏览器预览环境没有 Tauri 窗口 API。
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown, true);
  window.removeEventListener("focus", app.refreshEditorPreferences);
  window.removeEventListener("compositionend", resumeFileRequests);
  document.body.inert = false;
  unlisteners.forEach((unlisten) => unlisten());
});
</script>

<template>
  <RouterView />
  <WorkspacePreviewDialog />
  <ToastHost />
</template>

import { readonly, shallowRef } from "vue";
import { normalizeApiError } from "./ipc";
import { systemService } from "./system.service";

interface QuitPreparation {
  ok: boolean;
  message?: string;
}

const pendingGeneration = shallowRef<number | null>(null);
export const windowQuitGeneration = readonly(pendingGeneration);

/** 每个 WebView 保持本次退出的锁，直到窗口销毁或主进程取消该代请求。 */
export async function listenForWindowQuit(
  prepare: () => Promise<QuitPreparation>,
  commitPendingInput?: () => boolean | void,
): Promise<() => void> {
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const current = getCurrentWebviewWindow();
  let latestGeneration = 0;

  const unlistenCancel = await current.listen<number>("quicknote-quit-cancelled", (event) => {
    latestGeneration = Math.max(latestGeneration, event.payload);
    if (pendingGeneration.value === event.payload) pendingGeneration.value = null;
  });

  try {
    const unlistenRequest = await current.listen<number>(
      "quicknote-request-quit",
      async (event) => {
        const generation = event.payload;
        if (generation <= latestGeneration) return;
        latestGeneration = generation;
        let result: QuitPreparation | undefined;
        try {
          // 表格小部件尚未提交的本地输入必须先进入缓冲区，随后锁定。
          if (commitPendingInput?.() === false) {
            result = { ok: false, message: "请完成表格单元格编辑后再退出" };
          }
        } catch (error) {
          result = { ok: false, message: normalizeApiError(error).message };
        }
        if (result) {
          try {
            await systemService.quitReady(generation, false, result.message);
          } catch {
            // 主进程可超时取消本次退出。
          }
          return;
        }
        pendingGeneration.value = generation;
        try {
          result = await prepare();
        } catch (error) {
          result = { ok: false, message: normalizeApiError(error).message };
        }
        if (pendingGeneration.value !== generation) return;
        try {
          await systemService.quitReady(generation, result.ok, result.message);
        } catch {
          // 本地 IPC 失败时仍保持锁，等待主进程取消或超时。
        }
      },
    );
    return () => {
      unlistenRequest();
      unlistenCancel();
    };
  } catch (error) {
    unlistenCancel();
    throw error;
  }
}

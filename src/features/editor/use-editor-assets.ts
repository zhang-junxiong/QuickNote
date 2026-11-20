import type { ComputedRef, Ref } from "vue";
import { onBeforeUnmount, onMounted } from "vue";
import { assetService } from "@/services/asset.service";
import { normalizeApiError } from "@/services/ipc";
import { systemService } from "@/services/system.service";
import { useToastStore } from "@/stores/toast";
import { relativeAssetFromWorkspace } from "./markdown/asset-url";
import { isSafeExternalUrl } from "./markdown/link-utils";

interface InsertTarget {
  insertText(text: string): void;
}

/**
 * 主窗口与快速记录窗口共用的图片粘贴/拖放与链接打开逻辑。
 * 附件仍由 M3 assetService 写入工作区 assets/images/，前端不直接操作文件系统。
 */
export function useEditorAssets(options: {
  editor: { readonly value: InsertTarget | null };
  notePath: ComputedRef<string | null> | Ref<string | null>;
}) {
  const toast = useToastStore();
  let unlistenDrop: (() => void) | null = null;

  async function pasteImageMarkdown(): Promise<string | null> {
    const notePath = options.notePath.value;
    if (!notePath) return null;
    try {
      const asset = await assetService.saveClipboardImage();
      return `\n![](${relativeAssetFromWorkspace(notePath, asset.relativePath)})\n`;
    } catch (error) {
      toast.error(`粘贴图片失败：${normalizeApiError(error).message}`);
      return null;
    }
  }

  async function insertClipboardImage() {
    if (!options.notePath.value) {
      toast.info("请先打开一篇笔记");
      return;
    }
    const markdown = await pasteImageMarkdown();
    if (markdown) options.editor.value?.insertText(markdown);
  }

  async function importDroppedFiles(paths: string[]) {
    const notePath = options.notePath.value;
    if (!notePath || !paths.length) return;
    for (const path of paths) {
      try {
        const asset = await assetService.importFile(path);
        const relative = relativeAssetFromWorkspace(notePath, asset.relativePath);
        options.editor.value?.insertText(`\n![](${relative})\n`);
        toast.success(`已插入图片：${asset.relativePath}`);
      } catch (error) {
        toast.error(`导入图片失败：${normalizeApiError(error).message}`);
      }
    }
  }

  async function openLink(url: string) {
    if (!isSafeExternalUrl(url)) {
      toast.error("不允许打开该链接协议");
      return;
    }
    try {
      await systemService.openUrl(url);
    } catch (error) {
      toast.error(`无法打开链接：${normalizeApiError(error).message}`);
    }
  }

  onMounted(async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenDrop = await listen<string[]>("quicknote-file-drop", (event) => {
        void importDroppedFiles(event.payload);
      });
    } catch {
      // 浏览器预览环境没有 Tauri 事件。
    }
  });

  onBeforeUnmount(() => {
    unlistenDrop?.();
    unlistenDrop = null;
  });

  return { pasteImageMarkdown, insertClipboardImage, importDroppedFiles, openLink };
}
